import path from 'node:path';
import {
  type NotificationDeliveryView,
  type NotificationSettingsUpdate,
  type NotificationSettingsView,
  type NotificationTestResult,
  type NotificationsConfig,
} from '@brook/contracts';
import { AppError, notFound } from '../errors.js';
import type { AttentionProjectInput } from '../attention.js';
import { NotificationDispatcher } from './dispatcher.js';
import type { NotificationChannelRegistry } from './registry.js';
import { truncateText } from './render.js';
import {
  buildNotificationSettingsView,
  validateAndMergeNotificationsSettings,
} from './settings.js';
import { NotificationDeliveryStore } from './store.js';

const WAKE_DEBOUNCE_MS = 200;
const STOP_GRACE_MS = 1000;
const DEFAULT_RECENT_LIMIT = 50;

export interface NotificationServiceOptions {
  appDataDir: string;
  registry: NotificationChannelRegistry;
  getConfig: () => { config: NotificationsConfig; problems: string[] };
  listProjects: () => AttentionProjectInput[];
  log?: (message: string, details?: Record<string, unknown>) => void;
  now?: () => string;
  random?: () => number;
  watchdogGraceMs?: number;
}

/**
 * ProductService's notification member: owns the dispatcher, the Settings
 * view/save flow, test sends and the lifecycle timers. It only runs in the
 * coordinator process (worker role never creates a ProductService).
 */
export class NotificationService {
  private readonly store: NotificationDeliveryStore;
  private readonly dispatcher: NotificationDispatcher;
  private timer: ReturnType<typeof setInterval> | undefined;
  private wakeTimer: ReturnType<typeof setTimeout> | undefined;
  private initialized = false;

  constructor(private readonly options: NotificationServiceOptions) {
    this.store = new NotificationDeliveryStore(path.join(options.appDataDir, 'notifications'));
    this.dispatcher = new NotificationDispatcher({
      store: this.store,
      registry: options.registry,
      getConfig: options.getConfig,
      listProjects: options.listProjects,
      ...(options.log ? { log: options.log } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.random ? { random: options.random } : {}),
      ...(options.watchdogGraceMs !== undefined
        ? { watchdogGraceMs: options.watchdogGraceMs }
        : {}),
    });
  }

  /** Load the delivery log, fix interrupted sends, then reconcile if enabled. */
  async initialize(): Promise<void> {
    try {
      await this.dispatcher.initialize();
      this.initialized = true;
      this.applyConfig();
    } catch (err) {
      // A broken notifications dir must never stop the service from starting.
      this.options.log?.('notification layer failed to initialize', {
        error: String((err as Error)?.message ?? err),
      });
    }
  }

  /** (Re)start or stop the evaluation timer according to the current config. */
  applyConfig(): void {
    this.stopTimer();
    const { config } = this.options.getConfig();
    if (!this.initialized || !config.enabled) return;
    const intervalMs = Math.max(50, Math.round(config.policy.evaluationIntervalSeconds * 1000));
    this.timer = setInterval(() => {
      void this.dispatcher.evaluate();
    }, intervalMs);
    this.timer.unref?.();
    void this.dispatcher.evaluate();
  }

  async shutdown(): Promise<void> {
    this.stopTimer();
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = undefined;
    }
    this.dispatcher.stop();
    await this.dispatcher.waitForIdle(STOP_GRACE_MS);
  }

  /** Coalesced wake-up hint fired after a project command commits. Never throws. */
  wake(): void {
    try {
      if (!this.options.getConfig().config.enabled) return;
      if (this.wakeTimer) clearTimeout(this.wakeTimer);
      this.wakeTimer = setTimeout(() => {
        this.wakeTimer = undefined;
        void this.dispatcher.evaluate();
      }, WAKE_DEBOUNCE_MS);
      this.wakeTimer.unref?.();
    } catch (err) {
      this.options.log?.('notification wake failed', {
        error: String((err as Error)?.message ?? err),
      });
    }
  }

  /** Test hook / deterministic entry: evaluate and wait for started sends. */
  async evaluateNow(): Promise<void> {
    await this.dispatcher.evaluateNow();
  }

  getSettingsView(): NotificationSettingsView {
    const { config, problems } = this.options.getConfig();
    return buildNotificationSettingsView(
      config,
      problems,
      this.options.registry,
      this.dispatcher.lastReconciledAt,
    );
  }

  validate(input: NotificationSettingsUpdate): NotificationsConfig {
    const { config } = this.options.getConfig();
    return validateAndMergeNotificationsSettings(input, {
      registry: this.options.registry,
      current: config,
      ...(this.options.log ? { log: this.options.log } : {}),
    });
  }

  listDeliveries(limit = DEFAULT_RECENT_LIMIT): NotificationDeliveryView[] {
    const bounded = Math.min(Math.max(Math.trunc(limit), 1), 200);
    return this.store.recent(bounded);
  }

  async onProjectDeleted(projectId: string): Promise<void> {
    try {
      if (this.store.entries().length === 0) return;
      await this.dispatcher.onProjectDeleted(projectId);
    } catch (err) {
      this.options.log?.('notification cleanup failed for deleted project', {
        projectId,
        error: String((err as Error)?.message ?? err),
      });
    }
  }

  /** Settings "send test notification": uses `channel.test()`, never the delivery log. */
  async sendTest(channelId: string): Promise<NotificationTestResult> {
    const { config } = this.options.getConfig();
    const channelConfig = config.channels.find((channel) => channel.id === channelId);
    if (!channelConfig) {
      throw notFound(`notification channel not found: ${channelId}`);
    }
    const at = this.now();
    const provider = this.options.registry.get(channelConfig.kind);
    if (!provider) {
      return {
        ok: false,
        errorClass: 'fatal_config',
        message: `不支持的通道类型：${channelConfig.kind}`,
        at,
      };
    }
    const configParsed = provider.configSchema.safeParse(channelConfig.config ?? {});
    const credentialsParsed = provider.credentialsSchema.safeParse(channelConfig.credentials ?? {});
    const problems: string[] = [];
    if (!configParsed.success) {
      problems.push(...configParsed.error.issues.map((issue) => issue.message));
    }
    if (!credentialsParsed.success) {
      problems.push(...credentialsParsed.error.issues.map((issue) => issue.message));
    }
    if (configParsed.success && credentialsParsed.success) {
      problems.push(
        ...provider.validateConfig({
          config: configParsed.data,
          credentials: credentialsParsed.data,
        }),
      );
    }
    if (problems.length > 0) {
      return {
        ok: false,
        errorClass: 'fatal_config',
        message: problems.join('；'),
        at,
      };
    }
    let channel;
    try {
      channel = provider.createChannel({
        channelId: channelConfig.id,
        config: configParsed.data,
        credentials: credentialsParsed.data,
        timeoutMs: config.policy.sendTimeoutSeconds * 1000,
        ...(this.options.log ? { log: this.options.log } : {}),
      });
    } catch (err) {
      return {
        ok: false,
        errorClass: 'fatal_config',
        message: String((err as Error)?.message ?? err),
        at,
      };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let result;
    try {
      const timeoutMs = config.policy.sendTimeoutSeconds * 1000 + 5000;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new AppError(
                'internal_error',
                '发送超时：无法确认对方是否已接收',
                undefined,
                504,
              ),
            ),
          timeoutMs,
        );
      });
      result = await Promise.race([channel.test(), timeout]);
    } catch (err) {
      result = {
        ok: false,
        errorClass: 'unknown' as const,
        error: String((err as Error)?.message ?? err),
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
    const message = result.ok
      ? undefined
      : truncateText(String(result.error ?? 'send failed'), config.policy.errorMessageMaxChars);
    this.options.log?.('notification test', {
      channelId,
      ok: result.ok,
      ...(result.errorClass ? { errorClass: result.errorClass } : {}),
    });
    return {
      ok: result.ok,
      ...(result.errorClass ? { errorClass: result.errorClass } : {}),
      ...(message !== undefined ? { message } : {}),
      ...(result.externalId ? { externalId: result.externalId } : {}),
      at: this.now(),
    };
  }

  private now(): string {
    return (this.options.now ?? (() => new Date().toISOString()))();
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
