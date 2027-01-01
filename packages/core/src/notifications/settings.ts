import {
  ENV_SECRET_MASK,
  notificationPolicySchema,
  notificationsConfigSchema,
  type NotificationChannelView,
  type NotificationSettingsUpdate,
  type NotificationSettingsView,
  type NotificationsConfig,
} from '@brook/contracts';
import { badRequest } from '../errors.js';
import type { NotificationChannelRegistry } from './registry.js';
import type { ChannelFieldSpec } from './spi.js';

function viewFields(fields: readonly ChannelFieldSpec[]) {
  return fields.map((field) => ({ ...field, secret: field.secret ?? false }));
}

export const NOTIFICATION_DEFAULTS = notificationPolicySchema.parse({});

const MASK = ENV_SECRET_MASK;

export function defaultNotificationsConfig(): NotificationsConfig {
  return notificationsConfigSchema.parse({});
}

export function normalizePublicBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function describeIssues(prefix: string, issues: Array<{ path: Array<string | number>; message: string }>): string[] {
  return issues.map((issue) => {
    const path = issue.path.length > 0 ? `${prefix}.${issue.path.join('.')}` : prefix;
    return `${path}：${issue.message}`;
  });
}

/**
 * Parse the `notifications` section of config.yaml. A missing section yields
 * defaults (disabled); a damaged section degrades to defaults plus a readable
 * problem list instead of throwing, so it never blocks service startup.
 */
export function parseNotificationsConfig(raw: unknown): {
  config: NotificationsConfig;
  problems: string[];
} {
  if (raw === undefined || raw === null) {
    return { config: defaultNotificationsConfig(), problems: [] };
  }
  const parsed = notificationsConfigSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      config: defaultNotificationsConfig(),
      problems: describeIssues('notifications', parsed.error.issues),
    };
  }
  const config = parsed.data;
  config.publicBaseUrl = normalizePublicBaseUrl(config.publicBaseUrl);
  return { config, problems: [] };
}

export interface NotificationsSettingsContext {
  registry: NotificationChannelRegistry;
  /** Currently saved config (server-side truth, includes real credentials). */
  current: NotificationsConfig;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

function assertPublicBaseUrl(value: string): void {
  const trimmed = value.trim();
  if (!trimmed) return;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw badRequest('publicBaseUrl 必须是 http:// 或 https:// 开头的 URL', {
      issues: ['publicBaseUrl 必须是 http:// 或 https:// 开头的 URL'],
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw badRequest('publicBaseUrl 必须是 http:// 或 https:// 开头的 URL', {
      issues: ['publicBaseUrl 必须是 http:// 或 https:// 开头的 URL'],
    });
  }
}

/**
 * Validate a settings update and merge credentials: a secret field submitted as
 * the mask placeholder keeps the previously saved value. Any invalid input
 * throws `bad_request` and nothing is persisted.
 */
export function validateAndMergeNotificationsSettings(
  input: NotificationSettingsUpdate,
  ctx: NotificationsSettingsContext,
): NotificationsConfig {
  assertPublicBaseUrl(input.publicBaseUrl);

  const seen = new Set<string>();
  for (const channel of input.channels) {
    if (seen.has(channel.id)) {
      throw badRequest(`通道 id 重复：${channel.id}`, {
        channelId: channel.id,
        issues: [`通道 id 重复：${channel.id}`],
      });
    }
    seen.add(channel.id);
  }

  const channels: NotificationsConfig['channels'] = [];
  for (const channel of input.channels) {
    const provider = ctx.registry.get(channel.kind);
    if (!provider) {
      const issue = `不支持的通道类型：${channel.kind}`;
      throw badRequest(`通道 ${channel.id}：${issue}`, {
        channelId: channel.id,
        issues: [issue],
      });
    }
    const currentChannel = ctx.current.channels.find((candidate) => candidate.id === channel.id);
    const merged: Record<string, string> = {};
    for (const [key, value] of Object.entries(channel.credentials ?? {})) {
      if (provider.secretFields.includes(key) && value === MASK) {
        const previous = currentChannel?.credentials?.[key];
        if (typeof previous !== 'string' || previous.length === 0) {
          const issue = `${key} 处于掩码状态，请输入真实值`;
          throw badRequest(`通道 ${channel.id} 的 ${issue}`, {
            channelId: channel.id,
            issues: [issue],
          });
        }
        merged[key] = previous;
      } else {
        merged[key] = value;
      }
    }

    const issues: string[] = [];
    const configParsed = provider.configSchema.safeParse(channel.config ?? {});
    if (!configParsed.success) {
      issues.push(...describeIssues('config', configParsed.error.issues));
    }
    const credentialsParsed = provider.credentialsSchema.safeParse(merged);
    if (!credentialsParsed.success) {
      issues.push(...describeIssues('credentials', credentialsParsed.error.issues));
    }
    if (issues.length === 0) {
      issues.push(
        ...provider.validateConfig({
          config: configParsed.data,
          credentials: credentialsParsed.data,
        }),
      );
    }
    if (issues.length > 0) {
      throw badRequest(`通道 ${channel.id}：${issues.join('；')}`, {
        channelId: channel.id,
        issues,
      });
    }

    channels.push({
      id: channel.id,
      kind: channel.kind,
      enabled: channel.enabled,
      config: (configParsed.data ?? {}) as Record<string, unknown>,
      credentials: (credentialsParsed.data ?? {}) as Record<string, string>,
    });
  }

  return {
    enabled: input.enabled,
    publicBaseUrl: normalizePublicBaseUrl(input.publicBaseUrl),
    channels,
    policy: ctx.current.policy,
  };
}

/**
 * Build the API/Settings view. Credentials are masked explicitly from the
 * provider's `secretFields` (never from a key-name regex, so `authCode` is
 * covered); only saved keys are returned.
 */
export function buildNotificationSettingsView(
  config: NotificationsConfig,
  problems: string[],
  registry: NotificationChannelRegistry,
  lastReconciledAt: string | null,
): NotificationSettingsView {
  const channels: NotificationChannelView[] = config.channels.map((channel) => {
    const provider = registry.get(channel.kind);
    if (!provider) {
      return {
        id: channel.id,
        kind: channel.kind,
        displayName: channel.kind,
        enabled: channel.enabled,
        config: channel.config,
        // Unknown provider: mask every credential value rather than echo it.
        credentials: Object.fromEntries(
          Object.entries(channel.credentials).map(([key, value]) => [key, value ? MASK : '']),
        ),
        capabilities: null,
        fields: [],
        problems: [`不支持的通道类型：${channel.kind}`],
      };
    }
    const channelProblems: string[] = [];
    const configParsed = provider.configSchema.safeParse(channel.config ?? {});
    const credentialsParsed = provider.credentialsSchema.safeParse(channel.credentials ?? {});
    if (!configParsed.success) {
      channelProblems.push(...describeIssues('config', configParsed.error.issues));
    }
    if (!credentialsParsed.success) {
      channelProblems.push(...describeIssues('credentials', credentialsParsed.error.issues));
    }
    if (configParsed.success && credentialsParsed.success) {
      channelProblems.push(
        ...provider.validateConfig({
          config: configParsed.data,
          credentials: credentialsParsed.data,
        }),
      );
    }
    const credentials: Record<string, string> = {};
    for (const [key, value] of Object.entries(channel.credentials)) {
      credentials[key] = provider.secretFields.includes(key) ? (value ? MASK : '') : value;
    }
    return {
      id: channel.id,
      kind: channel.kind,
      displayName: provider.displayName,
      enabled: channel.enabled,
      config: channel.config,
      credentials,
      capabilities: provider.capabilities,
      fields: viewFields([...provider.configFields, ...provider.credentialFields]),
      problems: channelProblems,
    };
  });

  const active = config.enabled && channels.some((c) => c.enabled && c.problems.length === 0);
  return {
    enabled: config.enabled,
    publicBaseUrl: config.publicBaseUrl,
    active,
    channels,
    providers: registry.list().map((provider) => ({
      kind: provider.kind,
      displayName: provider.displayName,
      capabilities: provider.capabilities,
      configFields: viewFields(provider.configFields),
      credentialFields: viewFields(provider.credentialFields),
    })),
    policy: config.policy,
    lastReconciledAt,
    problems,
  };
}
