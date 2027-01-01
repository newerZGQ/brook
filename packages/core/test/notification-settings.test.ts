import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ENV_SECRET_MASK } from '@brook/contracts';
import type {
  NotificationChannelProvider,
  NotificationChannel,
} from '../src/notifications/spi.js';
import { NotificationChannelRegistry } from '../src/notifications/registry.js';
import {
  buildNotificationSettingsView,
  defaultNotificationsConfig,
  parseNotificationsConfig,
  validateAndMergeNotificationsSettings,
} from '../src/notifications/settings.js';

const emailConfigSchema = z.object({
  host: z.string().trim().min(1).default('smtp.qq.com'),
  port: z.number().int().min(1).max(65535).default(465),
  secure: z.boolean().default(true),
  user: z.string().trim().min(3),
});
const emailCredentialsSchema = z.object({ authCode: z.string().trim().min(1) });

function emailProvider(): NotificationChannelProvider {
  return {
    kind: 'qq-email',
    displayName: 'QQ 邮箱',
    capabilities: { supportsUpdate: false, supportsActions: false, maxBodyChars: 1000 },
    configSchema: emailConfigSchema,
    credentialsSchema: emailCredentialsSchema,
    secretFields: ['authCode'],
    configFields: [
      { key: 'host', label: 'host', type: 'text' },
      { key: 'port', label: 'port', type: 'number' },
      { key: 'secure', label: 'secure', type: 'boolean' },
      { key: 'user', label: 'user', type: 'text' },
    ],
    credentialFields: [{ key: 'authCode', label: '授权码', type: 'password', secret: true }],
    validateConfig: ({ config, credentials }) => {
      const problems: string[] = [];
      const parsedConfig = emailConfigSchema.safeParse(config ?? {});
      const parsedCredentials = emailCredentialsSchema.safeParse(credentials ?? {});
      if (!parsedConfig.success) problems.push(...parsedConfig.error.issues.map((i) => i.message));
      if (!parsedCredentials.success) {
        problems.push(...parsedCredentials.error.issues.map((i) => i.message));
      }
      if (parsedConfig.success) {
        const cfg = parsedConfig.data;
        if (cfg.port === 465 && cfg.secure !== true) {
          problems.push('端口 465 需要 secure=true（Implicit TLS）');
        }
        if (cfg.port === 587 && cfg.secure !== false) {
          problems.push('端口 587 需要 secure=false（STARTTLS）');
        }
      }
      return problems;
    },
    createChannel: (): NotificationChannel => ({
      kind: 'qq-email',
      capabilities: { supportsUpdate: false, supportsActions: false, maxBodyChars: 1000 },
      validate: () => [],
      send: async () => ({ ok: true }),
      test: async () => ({ ok: true }),
    }),
  };
}

function registry(): NotificationChannelRegistry {
  const reg = new NotificationChannelRegistry();
  reg.register(emailProvider());
  return reg;
}

function savedConfig() {
  return {
    enabled: true,
    publicBaseUrl: 'https://brook.example.com/',
    channels: [
      {
        id: 'owner-qq-email',
        kind: 'qq-email',
        enabled: true,
        config: { host: 'smtp.qq.com', port: 465, secure: true, user: 'owner@qq.com' },
        credentials: { authCode: 'REAL_AUTH_CODE' },
      },
    ],
    policy: parseNotificationsConfig(undefined).config.policy,
  };
}

describe('parseNotificationsConfig', () => {
  it('AC-10 (config): a missing section yields disabled defaults', () => {
    const parsed = parseNotificationsConfig(undefined);
    expect(parsed.problems).toEqual([]);
    expect(parsed.config.enabled).toBe(false);
    expect(parsed.config.channels).toEqual([]);
    expect(parsed.config.publicBaseUrl).toBe('');
    expect(parsed.config.policy.waitingDebounceSeconds).toBe(60);
    expect(parsed.config.policy.maxRetries).toBe(3);
    expect(parsed.config.policy.summaryMaxChars).toBe(500);
  });

  it('degrades a damaged section to disabled defaults with readable problems', () => {
    const parsed = parseNotificationsConfig({ enabled: 'yes', channels: 'nope' });
    expect(parsed.config.enabled).toBe(false);
    expect(parsed.config.channels).toEqual([]);
    expect(parsed.problems.length).toBeGreaterThan(0);
    expect(parsed.problems[0]).toContain('notifications');
  });

  it('normalizes publicBaseUrl and applies policy defaults', () => {
    const parsed = parseNotificationsConfig({
      enabled: true,
      publicBaseUrl: ' https://brook.example.com/ ',
      channels: [
        {
          id: 'c1',
          kind: 'qq-email',
          enabled: true,
          config: { user: 'owner@qq.com' },
          credentials: { authCode: 'x' },
        },
      ],
    });
    expect(parsed.problems).toEqual([]);
    expect(parsed.config.publicBaseUrl).toBe('https://brook.example.com');
    expect(parsed.config.policy.evaluationIntervalSeconds).toBe(5);
    expect(parsed.config.channels[0]!.config).toEqual({ user: 'owner@qq.com' });
  });
});

describe('buildNotificationSettingsView', () => {
  it('AC-17: masks secret credentials and keeps the configured keys', () => {
    const view = buildNotificationSettingsView(savedConfig(), [], registry(), null);
    expect(view.enabled).toBe(true);
    expect(view.active).toBe(true);
    expect(view.channels).toHaveLength(1);
    const channel = view.channels[0]!;
    expect(channel.kind).toBe('qq-email');
    expect(channel.displayName).toBe('QQ 邮箱');
    expect(channel.enabled).toBe(true);
    expect(channel.credentials).toEqual({ authCode: ENV_SECRET_MASK });
    expect(JSON.stringify(view)).not.toContain('REAL_AUTH_CODE');
    expect(channel.capabilities).toEqual({
      supportsUpdate: false,
      supportsActions: false,
      maxBodyChars: 1000,
    });
    expect(view.providers.map((p) => p.kind)).toEqual(['qq-email']);
  });

  it('AC-20: reports problems for unknown kinds and invalid channel configs', () => {
    const config = savedConfig();
    config.channels.push({
      id: 'mystery',
      kind: 'mystery',
      enabled: true,
      config: {},
      credentials: { token: 'SECRET_TOKEN' },
    });
    config.channels.push({
      id: 'bad-port',
      kind: 'qq-email',
      enabled: true,
      config: { host: 'smtp.qq.com', port: 465, secure: false, user: 'owner@qq.com' },
      credentials: { authCode: 'x' },
    });
    const view = buildNotificationSettingsView(config, [], registry(), null);
    const mystery = view.channels.find((c) => c.id === 'mystery')!;
    expect(mystery.capabilities).toBeNull();
    expect(mystery.problems[0]).toContain('不支持的通道类型');
    expect(mystery.credentials).toEqual({ token: ENV_SECRET_MASK });
    const badPort = view.channels.find((c) => c.id === 'bad-port')!;
    expect(badPort.problems).toContain('端口 465 需要 secure=true（Implicit TLS）');
    expect(view.active).toBe(true);
  });

  it('is inactive when disabled or when no usable channel is enabled', () => {
    const config = savedConfig();
    config.enabled = false;
    expect(buildNotificationSettingsView(config, [], registry(), null).active).toBe(false);
    const enabledNoChannel = savedConfig();
    enabledNoChannel.enabled = true;
    enabledNoChannel.channels[0]!.enabled = false;
    expect(buildNotificationSettingsView(enabledNoChannel, [], registry(), null).active).toBe(
      false,
    );
  });

  it('AC-18: credentials come only from channel.credentials, never from environment', () => {
    const view = buildNotificationSettingsView(savedConfig(), [], registry(), null);
    expect(JSON.stringify(view)).not.toContain('SENTINEL_ENV_VALUE');
    expect(view.channels[0]!.credentials).toEqual({ authCode: ENV_SECRET_MASK });
  });
});

describe('validateAndMergeNotificationsSettings', () => {
  it('AC-17: keeps the stored authCode when the mask placeholder is submitted', () => {
    const current = savedConfig();
    const merged = validateAndMergeNotificationsSettings(
      {
        enabled: true,
        publicBaseUrl: 'https://brook.example.com',
        channels: [
          {
            id: 'owner-qq-email',
            kind: 'qq-email',
            enabled: true,
            config: { host: 'smtp.qq.com', port: 465, secure: true, user: 'new@qq.com' },
            credentials: { authCode: ENV_SECRET_MASK },
          },
        ],
      },
      { registry: registry(), current },
    );
    expect(merged.channels[0]!.credentials).toEqual({ authCode: 'REAL_AUTH_CODE' });
    expect(merged.channels[0]!.config.user).toBe('new@qq.com');
  });

  it('rejects a mask placeholder when no stored value exists', () => {
    expect(() =>
      validateAndMergeNotificationsSettings(
        {
          enabled: true,
          publicBaseUrl: '',
          channels: [
            {
              id: 'new-channel',
              kind: 'qq-email',
              enabled: true,
              config: { host: 'smtp.qq.com', port: 465, secure: true, user: 'owner@qq.com' },
              credentials: { authCode: ENV_SECRET_MASK },
            },
          ],
        },
        { registry: registry(), current: defaultNotificationsConfig() },
      ),
    ).toThrow(/authCode|掩码/);
  });

  it('AC-20: rejects an unsupported kind without touching saved channels', () => {
    const current = savedConfig();
    const before = JSON.stringify(current);
    try {
      validateAndMergeNotificationsSettings(
        {
          enabled: true,
          publicBaseUrl: '',
          channels: [
            {
              id: 'owner-qq-email',
              kind: 'qq-email',
              enabled: true,
              config: { host: 'smtp.qq.com', port: 465, secure: true, user: 'owner@qq.com' },
              credentials: { authCode: ENV_SECRET_MASK },
            },
            {
              id: 'bad',
              kind: 'telegram',
              enabled: true,
              config: {},
              credentials: {},
            },
          ],
        },
        { registry: registry(), current },
      );
      throw new Error('should have thrown');
    } catch (err) {
      const error = err as { code?: string; message: string; details?: { channelId?: string; issues?: string[] } };
      expect(error.code).toBe('bad_request');
      expect(error.message).toContain('不支持的通道类型：telegram');
      expect(error.details?.channelId).toBe('bad');
      expect(error.details?.issues).toContain('不支持的通道类型：telegram');
    }
    expect(JSON.stringify(current)).toBe(before);
  });

  it('AC-20: rejects missing required fields with readable issues', () => {
    expect(() =>
      validateAndMergeNotificationsSettings(
        {
          enabled: true,
          publicBaseUrl: '',
          channels: [
            {
              id: 'owner-qq-email',
              kind: 'qq-email',
              enabled: true,
              config: { host: 'smtp.qq.com', port: 465, secure: true },
              credentials: {},
            },
          ],
        },
        { registry: registry(), current: defaultNotificationsConfig() },
      ),
    ).toThrow(/user|authCode/);
  });

  it('AC-22 (core): rejects port 465 with secure=false', () => {
    try {
      validateAndMergeNotificationsSettings(
        {
          enabled: true,
          publicBaseUrl: '',
          channels: [
            {
              id: 'owner-qq-email',
              kind: 'qq-email',
              enabled: true,
              config: { host: 'smtp.qq.com', port: 465, secure: false, user: 'owner@qq.com' },
              credentials: { authCode: 'x' },
            },
          ],
        },
        { registry: registry(), current: defaultNotificationsConfig() },
      );
      throw new Error('should have thrown');
    } catch (err) {
      const error = err as { code?: string; message: string; details?: { issues?: string[] } };
      expect(error.code).toBe('bad_request');
      expect(error.message).toContain('端口 465 需要 secure=true（Implicit TLS）');
      expect(error.details?.issues).toContain('端口 465 需要 secure=true（Implicit TLS）');
    }
  });

  it('rejects invalid publicBaseUrl values and duplicate channel ids', () => {
    expect(() =>
      validateAndMergeNotificationsSettings(
        { enabled: true, publicBaseUrl: 'ftp://brook.example.com', channels: [] },
        { registry: registry(), current: defaultNotificationsConfig() },
      ),
    ).toThrow(/publicBaseUrl/);
    expect(() =>
      validateAndMergeNotificationsSettings(
        {
          enabled: true,
          publicBaseUrl: '',
          channels: [
            {
              id: 'dup',
              kind: 'qq-email',
              enabled: true,
              config: { user: 'owner@qq.com' },
              credentials: { authCode: 'x' },
            },
            {
              id: 'dup',
              kind: 'qq-email',
              enabled: true,
              config: { user: 'owner@qq.com' },
              credentials: { authCode: 'y' },
            },
          ],
        },
        { registry: registry(), current: defaultNotificationsConfig() },
      ),
    ).toThrow(/重复/);
  });

  it('applies defaults and keeps the stored policy on save', () => {
    const current = savedConfig();
    current.policy = { ...current.policy, waitingDebounceSeconds: 90, maxRetries: 1 };
    const merged = validateAndMergeNotificationsSettings(
      {
        enabled: true,
        publicBaseUrl: 'https://brook.example.com/',
        channels: [
          {
            id: 'owner-qq-email',
            kind: 'qq-email',
            enabled: true,
            config: { user: 'owner@qq.com' },
            credentials: { authCode: ENV_SECRET_MASK },
          },
        ],
      },
      { registry: registry(), current },
    );
    expect(merged.publicBaseUrl).toBe('https://brook.example.com');
    expect(merged.policy.waitingDebounceSeconds).toBe(90);
    expect(merged.policy.maxRetries).toBe(1);
    expect(merged.channels[0]!.config).toEqual({
      host: 'smtp.qq.com',
      port: 465,
      secure: true,
      user: 'owner@qq.com',
    });
  });
});
