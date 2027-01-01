import type {
  NotificationDeliveryView,
  NotificationPolicy,
  NotificationsConfig,
  SendErrorClass,
} from '@brook/contracts';
import type { AttentionItem, AttentionProjectInput } from '../attention.js';
import { deriveAttention } from '../attention.js';
import { buildOutboundNotification, truncateText } from './render.js';
import type { NotificationChannel, SendResult } from './spi.js';
import type { NotificationChannelRegistry } from './registry.js';
import { NotificationDeliveryStore, type NotificationRuntimeState } from './store.js';

export const MAX_CONCURRENT_SENDS = 4;
const DEFAULT_WATCHDOG_GRACE_MS = 5000;

export interface NotificationDispatcherOptions {
  store: NotificationDeliveryStore;
  registry: NotificationChannelRegistry;
  getConfig: () => { config: NotificationsConfig; problems: string[] };
  listProjects: () => AttentionProjectInput[];
  log?: (message: string, details?: Record<string, unknown>) => void;
  now?: () => string;
  random?: () => number;
  /** Extra time beyond `sendTimeoutSeconds` before the watchdog marks a send unknown. */
  watchdogGraceMs?: number;
}

interface ResolvedChannel {
  id: string;
  kind: string;
  channel: NotificationChannel;
}

type DeliveryMeta = Pick<
  NotificationDeliveryView,
  | 'deliveryKey'
  | 'itemId'
  | 'channelId'
  | 'kind'
  | 'projectId'
  | 'projectName'
  | 'agentId'
  | 'agentTitle'
  | 'round'
>;

/**
 * Evaluates attention against the delivery log and runs the delivery state
 * machine: dedupe, bounded retry with backoff, startup reconciliation, resolve
 * and skip marking. It never touches project state; channel failures only land
 * in its own `notifications/` files.
 */
export class NotificationDispatcher {
  private readonly store: NotificationDeliveryStore;
  private readonly registry: NotificationChannelRegistry;
  private readonly now: () => string;
  private readonly random: () => number;
  private state: NotificationRuntimeState = {
    schema: 'notification-state/v1',
    observedAt: {},
    lastReconciledAt: null,
  };
  private storeLoaded = false;
  private reconciled = false;
  private evaluating = false;
  private pendingReeval = false;
  private evaluationWaiters: Array<() => void> = [];
  private stopped = false;
  private stateDirty = false;
  private readonly inFlight = new Set<string>();
  private readonly activeSends = new Set<Promise<void>>();

  constructor(private readonly options: NotificationDispatcherOptions) {
    this.store = options.store;
    this.registry = options.registry;
    this.now = options.now ?? (() => new Date().toISOString());
    this.random = options.random ?? Math.random;
  }

  get lastReconciledAt(): string | null {
    return this.state.lastReconciledAt;
  }

  /** Load the delivery log and fix entries interrupted mid-send on the last run. */
  async initialize(): Promise<void> {
    const { skippedLines } = await this.store.load();
    if (skippedLines > 0) {
      this.options.log?.('notifications delivered lines skipped', { count: skippedLines });
    }
    const interrupted = await this.store.finalizeInterrupted(this.now());
    this.state = await this.store.loadState();
    this.storeLoaded = true;
    this.reconciled = false;
    this.options.log?.('notifications store loaded', { interruptedSending: interrupted });
  }

  stop(): void {
    this.stopped = true;
  }

  /** Run one evaluation (serialized; a concurrent call requests a re-run). */
  async evaluate(): Promise<void> {
    if (this.stopped) return;
    if (this.evaluating) {
      this.pendingReeval = true;
      await this.waitUntilEvaluatingFalse();
      return;
    }
    this.evaluating = true;
    try {
      do {
        this.pendingReeval = false;
        await this.evaluateOnce();
      } while (this.pendingReeval && !this.stopped);
    } catch (err) {
      this.options.log?.('notification evaluation failed', {
        error: String((err as Error)?.message ?? err),
      });
    } finally {
      this.evaluating = false;
      for (const resolve of this.evaluationWaiters.splice(0)) resolve();
    }
  }

  /** Evaluate and wait until every send started by this and following rounds has settled. */
  async evaluateNow(): Promise<void> {
    await this.evaluate();
    while (this.evaluating || this.activeSends.size > 0) {
      if (this.evaluating) await this.waitUntilEvaluatingFalse();
      if (this.activeSends.size > 0) await Promise.allSettled([...this.activeSends]);
      await this.evaluate();
    }
  }

  private waitUntilEvaluatingFalse(): Promise<void> {
    if (!this.evaluating) return Promise.resolve();
    return new Promise((resolve) => this.evaluationWaiters.push(resolve));
  }

  async waitForIdle(timeoutMs: number): Promise<void> {
    if (this.activeSends.size === 0) return;
    await Promise.race([
      Promise.allSettled([...this.activeSends]),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  /**
   * Converge records of a deleted project: unsent items become `skipped`, sent
   * history stays. In-flight sends are left to record their own outcome.
   */
  async onProjectDeleted(projectId: string): Promise<void> {
    const matching = this.store.entries().filter((entry) => entry.projectId === projectId);
    if (matching.length === 0) return;
    const now = this.now();
    for (const entry of matching) {
      if (this.inFlight.has(entry.deliveryKey)) continue;
      if (
        entry.status === 'pending' ||
        entry.status === 'sending' ||
        (entry.status === 'failed' && entry.final !== true)
      ) {
        await this.store.append({
          ...this.metaFromEntry(entry),
          at: now,
          status: 'skipped',
          attempt: entry.attempt,
        });
      }
    }
    let changed = false;
    for (const key of Object.keys(this.state.observedAt)) {
      if (key.startsWith(`${projectId}:`)) {
        delete this.state.observedAt[key];
        changed = true;
      }
    }
    if (changed) await this.store.saveState(this.state);
  }

  // ---------------------------------------------------------------------------

  private async ensureLoaded(): Promise<void> {
    if (this.storeLoaded) return;
    await this.initialize();
  }

  private resolveChannels(config: NotificationsConfig): ResolvedChannel[] {
    const resolved: ResolvedChannel[] = [];
    for (const channelConfig of config.channels) {
      if (!channelConfig.enabled) continue;
      const provider = this.registry.get(channelConfig.kind);
      if (!provider) continue;
      const configParsed = provider.configSchema.safeParse(channelConfig.config ?? {});
      const credentialsParsed = provider.credentialsSchema.safeParse(channelConfig.credentials ?? {});
      if (!configParsed.success || !credentialsParsed.success) continue;
      const problems = provider.validateConfig({
        config: configParsed.data,
        credentials: credentialsParsed.data,
      });
      if (problems.length > 0) continue;
      try {
        const channel = provider.createChannel({
          channelId: channelConfig.id,
          config: configParsed.data,
          credentials: credentialsParsed.data,
          timeoutMs: config.policy.sendTimeoutSeconds * 1000,
          ...(this.options.log ? { log: this.options.log } : {}),
        });
        resolved.push({ id: channelConfig.id, kind: channelConfig.kind, channel });
      } catch (err) {
        this.options.log?.('notification channel unavailable', {
          channelId: channelConfig.id,
          error: String((err as Error)?.message ?? err),
        });
      }
    }
    return resolved;
  }

  private async evaluateOnce(): Promise<void> {
    if (this.stopped) return;
    const { config } = this.options.getConfig();
    if (!config.enabled) return;
    await this.ensureLoaded();
    const channels = this.resolveChannels(config);
    if (channels.length === 0) return;

    const now = this.now();
    const firstEvaluation = !this.reconciled;
    const items = deriveAttention({ projects: this.options.listProjects(), now });
    const itemsById = new Map(items.map((item) => [item.itemId, item]));

    // 1) Reconcile / resolve records whose item is no longer present.
    for (const entry of this.store.entries()) {
      if (itemsById.has(entry.itemId)) continue;
      await this.reconcileMissing(entry, now);
    }

    // 2) Per item × enabled channel.
    for (const item of items) {
      for (const channel of channels) {
        const deliveryKey = `${item.itemId}:${channel.id}`;
        if (this.inFlight.has(deliveryKey)) continue;
        const entry = this.store.entry(deliveryKey);
        if (
          entry &&
          (entry.status === 'sent' || entry.status === 'resolved' || entry.final === true)
        ) {
          continue;
        }
        if (item.kind === 'waiting_for_worker') {
          if (!this.state.observedAt[item.itemId]) {
            this.state.observedAt[item.itemId] = now;
            this.stateDirty = true;
          }
          const observedMs = Date.parse(this.state.observedAt[item.itemId]!);
          const elapsedMs = Date.parse(now) - observedMs;
          if (!(elapsedMs >= config.policy.waitingDebounceSeconds * 1000)) {
            if (!entry) await this.appendPending(item, channel.id, now);
            continue;
          }
        }
        if (entry) {
          if (entry.status === 'pending') {
            // Due now.
          } else if (entry.status === 'failed' && !entry.final) {
            if (entry.nextAttemptAt && Date.parse(entry.nextAttemptAt) > Date.parse(now)) continue;
          } else if (entry.status === 'skipped') {
            // `skipped` is not terminal: a reappearing item starts a new round.
            await this.appendPending(item, channel.id, now);
          } else if (entry.status === 'sending') {
            // No in-flight send owns this record: the result write failed or
            // the process was interrupted. The peer may already have the
            // message, so it becomes a final unknown failure (never retried).
            await this.store.append({
              ...this.metaFromItem(item, channel.id),
              at: now,
              status: 'failed',
              attempt: entry.attempt,
              errorClass: 'unknown',
              errorMessage: '发送中断，结果未知（可能已送达）',
              duplicateRisk: true,
              final: true,
            });
            this.options.log?.('notification send interrupted', {
              deliveryKey,
              attempt: entry.attempt,
            });
            continue;
          } else {
            continue;
          }
        } else {
          await this.appendPending(item, channel.id, now);
        }
        if (this.inFlight.size >= MAX_CONCURRENT_SENDS) continue;
        const latest = this.store.entry(deliveryKey);
        const attempt = (latest?.attempt ?? 0) + 1;
        this.startSend(item, channel, attempt);
      }
    }

    // 3) Prune debounce timestamps for items that are gone.
    for (const key of Object.keys(this.state.observedAt)) {
      if (!itemsById.has(key)) {
        delete this.state.observedAt[key];
        this.stateDirty = true;
      }
    }
    if (firstEvaluation) {
      this.state.lastReconciledAt = now;
      this.stateDirty = true;
      this.reconciled = true;
    }
    if (this.stateDirty) {
      this.stateDirty = false;
      await this.store.saveState(this.state);
    }
    if (firstEvaluation) {
      const counts: Record<string, number> = {
        pending: 0,
        sending: 0,
        sent: 0,
        failed: 0,
        skipped: 0,
        resolved: 0,
      };
      for (const entry of this.store.entries()) counts[entry.status] = (counts[entry.status] ?? 0) + 1;
      this.options.log?.('notifications reconciled', {
        ...counts,
        items: items.length,
        channels: channels.length,
      });
    }
  }

  private async reconcileMissing(entry: NotificationDeliveryView, now: string): Promise<void> {
    if (this.inFlight.has(entry.deliveryKey)) return;
    if (entry.status === 'pending' || (entry.status === 'failed' && entry.final !== true)) {
      await this.store.append({
        ...this.metaFromEntry(entry),
        at: now,
        status: 'skipped',
        attempt: entry.attempt,
      });
      this.options.log?.('notification skipped', {
        deliveryKey: entry.deliveryKey,
        previous: entry.status,
      });
      return;
    }
    if (entry.status === 'sent') {
      await this.store.append({
        ...this.metaFromEntry(entry),
        at: now,
        status: 'resolved',
        attempt: entry.attempt,
        resolvedAt: now,
      });
      this.options.log?.('notification resolved', { deliveryKey: entry.deliveryKey });
      return;
    }
    if (entry.status === 'sending') {
      await this.store.append({
        ...this.metaFromEntry(entry),
        at: now,
        status: 'failed',
        attempt: entry.attempt,
        errorClass: 'unknown',
        errorMessage: '发送中断，结果未知（可能已送达）',
        duplicateRisk: true,
        final: true,
      });
    }
  }

  private async appendPending(item: AttentionItem, channelId: string, now: string): Promise<void> {
    await this.store.append({
      ...this.metaFromItem(item, channelId),
      at: now,
      status: 'pending',
      attempt: 0,
    });
  }

  private startSend(item: AttentionItem, channel: ResolvedChannel, attempt: number): void {
    const deliveryKey = `${item.itemId}:${channel.id}`;
    this.inFlight.add(deliveryKey);
    const promise = this.runSend(item, channel, attempt, deliveryKey).finally(() => {
      this.inFlight.delete(deliveryKey);
    });
    this.activeSends.add(promise);
    void promise.finally(() => {
      this.activeSends.delete(promise);
    });
  }

  private async runSend(
    item: AttentionItem,
    channel: ResolvedChannel,
    attempt: number,
    deliveryKey: string,
  ): Promise<void> {
    try {
      const meta = this.metaFromItem(item, channel.id);
      await this.store.append({
        ...meta,
        at: this.now(),
        status: 'sending',
        attempt,
      });
      const { config } = this.options.getConfig();
      const notification = buildOutboundNotification({
        item,
        channelId: channel.id,
        capabilities: channel.channel.capabilities,
        publicBaseUrl: config.publicBaseUrl,
        summaryMaxChars: config.policy.summaryMaxChars,
      });
      const timeoutMs = config.policy.sendTimeoutSeconds * 1000 + this.watchdogGraceMs();
      const result = await this.raceSend(channel.channel, notification, timeoutMs);
      await this.recordResult(meta, attempt, result, config.policy);
    } catch (err) {
      this.options.log?.('notification send crashed', {
        deliveryKey,
        attempt,
        error: String((err as Error)?.message ?? err),
      });
    }
  }

  private watchdogGraceMs(): number {
    return this.options.watchdogGraceMs ?? DEFAULT_WATCHDOG_GRACE_MS;
  }

  private async raceSend(
    channel: NotificationChannel,
    notification: ReturnType<typeof buildOutboundNotification>,
    timeoutMs: number,
  ): Promise<SendResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<SendResult>((resolve) => {
        timer = setTimeout(
          () =>
            resolve({
              ok: false,
              errorClass: 'unknown',
              error: '发送超时：无法确认对方是否已接收',
            }),
          timeoutMs,
        );
      });
      const send = Promise.resolve()
        .then(() => channel.send(notification))
        .catch(
          (err): SendResult => ({
            ok: false,
            errorClass: 'unknown',
            error: String((err as Error)?.message ?? err),
          }),
        );
      return await Promise.race([send, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async recordResult(
    meta: DeliveryMeta,
    attempt: number,
    result: SendResult,
    policy: NotificationPolicy,
  ): Promise<void> {
    const now = this.now();
    if (result.ok) {
      await this.store.append({
        ...meta,
        at: now,
        status: 'sent',
        attempt,
        ...(result.externalId ? { externalId: result.externalId } : {}),
      });
      this.options.log?.('notification sent', {
        deliveryKey: meta.deliveryKey,
        attempt,
        ...(result.externalId ? { externalId: result.externalId } : {}),
      });
      return;
    }
    const errorClass: SendErrorClass = result.errorClass ?? 'unknown';
    const errorMessage = truncateText(
      String(result.error ?? result.errorClass ?? 'send failed'),
      policy.errorMessageMaxChars,
    );
    if (errorClass === 'retryable') {
      const final = attempt >= 1 + policy.maxRetries;
      if (final) {
        await this.store.append({
          ...meta,
          at: now,
          status: 'failed',
          attempt,
          errorClass,
          errorMessage,
          final: true,
        });
        this.options.log?.('notification failed', {
          deliveryKey: meta.deliveryKey,
          attempt,
          errorClass,
          final: true,
        });
        return;
      }
      const delayMs = this.backoffMs(attempt, policy);
      const nextAttemptAt = new Date(Date.parse(now) + delayMs).toISOString();
      await this.store.append({
        ...meta,
        at: now,
        status: 'failed',
        attempt,
        errorClass,
        errorMessage,
        final: false,
        nextAttemptAt,
      });
      this.options.log?.('notification failed', {
        deliveryKey: meta.deliveryKey,
        attempt,
        errorClass,
        final: false,
        nextAttemptAt,
      });
      return;
    }
    if (errorClass === 'fatal_config' || errorClass === 'fatal_recipient') {
      await this.store.append({
        ...meta,
        at: now,
        status: 'failed',
        attempt,
        errorClass,
        errorMessage,
        final: true,
      });
      this.options.log?.('notification failed', {
        deliveryKey: meta.deliveryKey,
        attempt,
        errorClass,
        final: true,
      });
      return;
    }
    // unknown: the peer may already have accepted it — never auto-retry.
    await this.store.append({
      ...meta,
      at: now,
      status: 'failed',
      attempt,
      errorClass: 'unknown',
      errorMessage,
      duplicateRisk: true,
      final: true,
    });
    this.options.log?.('notification failed', {
      deliveryKey: meta.deliveryKey,
      attempt,
      errorClass: 'unknown',
      final: true,
      duplicateRisk: true,
    });
  }

  private backoffMs(attempt: number, policy: NotificationPolicy): number {
    const base = policy.retryBaseDelaySeconds * 1000;
    const max = policy.retryMaxDelaySeconds * 1000;
    const raw = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
    const jitter = 0.5 + 0.5 * this.random();
    return Math.round(raw * jitter);
  }

  private metaFromItem(item: AttentionItem, channelId: string): DeliveryMeta {
    return {
      deliveryKey: `${item.itemId}:${channelId}`,
      itemId: item.itemId,
      channelId,
      kind: item.kind,
      projectId: item.projectId,
      projectName: item.projectName,
      agentId: item.agentId,
      agentTitle: item.agentTitle,
      round: item.round,
    };
  }

  private metaFromEntry(entry: NotificationDeliveryView): DeliveryMeta {
    return {
      deliveryKey: entry.deliveryKey,
      itemId: entry.itemId,
      channelId: entry.channelId,
      kind: entry.kind,
      projectId: entry.projectId,
      projectName: entry.projectName,
      agentId: entry.agentId,
      agentTitle: entry.agentTitle,
      round: entry.round,
    };
  }
}
