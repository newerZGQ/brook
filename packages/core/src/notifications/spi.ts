import type { ZodTypeAny } from 'zod';
import type {
  NotificationChannelCapabilities,
  NotificationKind,
  SendErrorClass,
} from '@brook/contracts';

/**
 * One extra whitelisted fact of a notification (label + already-truncated
 * value). Channels lay these out however they like (text lines, card fields).
 */
export interface NotificationDetailFact {
  label: string;
  value: string;
  /**
   * Optional cap the notification builder applies to `value` before the
   * channel's body limit (for example the owner-request title uses the subject
   * cap instead of the summary cap).
   */
  maxChars?: number;
}

/**
 * The already-minimized notification handed to a channel. It only carries the
 * whitelisted fields (project name, agent title, kind, round, truncated
 * summary, whitelisted detail facts, optional deep link, time) and never the
 * project snapshot, `environment`, credentials, or project files.
 */
export interface OutboundNotification {
  /** `${itemId}:${channelId}` — stable across retries (idempotency key). */
  deliveryKey: string;
  itemId: string;
  kind: NotificationKind;
  projectName: string;
  agentTitle: string;
  round: number;
  /** Already truncated to min(policy.summaryMaxChars, capabilities.maxBodyChars). */
  summary: string;
  /**
   * Richer per-kind text: what the state means and what the owner can do
   * about it. Every value is already truncated like `summary`; a channel that
   * only wants one line can ignore it.
   */
  details: NotificationDetailFact[];
  /** Only present when `publicBaseUrl` is configured. */
  link?: string;
  /**
   * Optional external http/https link the owner should open (for example the
   * pull request to review). Already validated as http/https without userinfo.
   */
  actionUrl?: string;
  createdAt: string;
}

export interface SendResult {
  ok: boolean;
  /** Provider-side message id on success. */
  externalId?: string;
  errorClass?: SendErrorClass;
  /** Human-readable reason; must never contain credential values. */
  error?: string;
}

/** One notification channel instance (SPI). */
export interface NotificationChannel {
  readonly kind: string;
  readonly capabilities: NotificationChannelCapabilities;
  /** Pure local config check (no network). Empty list means valid. */
  validate(): string[];
  /** Send one minimized notification. Should not throw; the dispatcher catches anyway. */
  send(notification: OutboundNotification): Promise<SendResult>;
  /** Send a test notification (Settings button). */
  test(): Promise<SendResult>;
}

/** Field description for the generic Settings form (no values). */
export interface ChannelFieldSpec {
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'password';
  secret?: boolean;
  placeholder?: string;
  help?: string;
}

export interface CreateChannelInput {
  channelId: string;
  config: unknown;
  credentials: unknown;
  timeoutMs: number;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

/**
 * A channel provider descriptor registered by `kind`. The core dispatcher only
 * depends on the SPI above + `channelId` / `kind` / `capabilities`; it never
 * contains provider-specific concepts (SMTP, card JSON, tokens, ...).
 */
export interface NotificationChannelProvider {
  readonly kind: string;
  readonly displayName: string;
  readonly capabilities: NotificationChannelCapabilities;
  /** Non-secret provider settings. */
  readonly configSchema: ZodTypeAny;
  /** Provider credentials. */
  readonly credentialsSchema: ZodTypeAny;
  /** Explicit list of credential keys that must be masked; never regex-based. */
  readonly secretFields: readonly string[];
  readonly configFields: readonly ChannelFieldSpec[];
  readonly credentialFields: readonly ChannelFieldSpec[];
  /** Pure local semantic validation (port/encryption match, required values). */
  validateConfig(input: { config: unknown; credentials: unknown }): string[];
  /** Build a channel instance; throws on invalid config (validate first). */
  createChannel(input: CreateChannelInput): NotificationChannel;
}
