import { z } from 'zod';

/**
 * Kinds of things that need the owner's attention. The same enum drives the
 * Inbox projection and external notifications: an item of one of these kinds
 * appears in both presentations.
 */
export const notificationKindSchema = z.enum([
  'agent_question',
  'owner_action_required',
  'review_due',
  'draft_ready',
  'owner_work_required',
  'gate_blocked',
  'agent_failed',
  'waiting_for_worker',
]);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

/** Classified failure of one notification send; drives the retry policy. */
export const sendErrorClassSchema = z.enum([
  'retryable',
  'fatal_config',
  'fatal_recipient',
  'unknown',
]);
export type SendErrorClass = z.infer<typeof sendErrorClassSchema>;

export const notificationDeliveryStatusSchema = z.enum([
  'pending',
  'sending',
  'sent',
  'failed',
  'skipped',
  'resolved',
]);
export type NotificationDeliveryStatus = z.infer<typeof notificationDeliveryStatusSchema>;

export const notificationChannelCapabilitiesSchema = z.object({
  supportsUpdate: z.boolean(),
  supportsActions: z.boolean(),
  maxBodyChars: z.number().int().positive(),
});
export type NotificationChannelCapabilities = z.infer<typeof notificationChannelCapabilitiesSchema>;

/** Self-describing field description for the generic Settings form (no values). */
export const notificationChannelFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(['text', 'number', 'boolean', 'password']),
  secret: z.boolean().default(false),
  placeholder: z.string().optional(),
  help: z.string().optional(),
});
export type NotificationChannelField = z.infer<typeof notificationChannelFieldSchema>;

/** Delivery policy kept in config.yaml under `notifications.policy`. */
export const notificationPolicySchema = z.object({
  evaluationIntervalSeconds: z.number().positive().max(3600).default(5),
  maxRetries: z.number().int().min(0).max(10).default(3),
  retryBaseDelaySeconds: z.number().positive().max(3600).default(30),
  retryMaxDelaySeconds: z.number().positive().max(86_400).default(600),
  sendTimeoutSeconds: z.number().positive().max(300).default(30),
  summaryMaxChars: z.number().int().min(50).max(2000).default(500),
  subjectMaxChars: z.number().int().min(20).max(500).default(200),
  errorMessageMaxChars: z.number().int().min(20).max(1000).default(200),
});
export type NotificationPolicy = z.infer<typeof notificationPolicySchema>;

export const notificationChannelConfigSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'invalid channel id'),
  kind: z.string().min(1).max(100),
  enabled: z.boolean().default(false),
  /** Provider-owned non-secret settings (validated by the provider's schema). */
  config: z.record(z.unknown()).default({}),
  /** Provider-owned credentials (validated by the provider's schema; masked in APIs). */
  credentials: z.record(z.string()).default({}),
});
export type NotificationChannelConfig = z.infer<typeof notificationChannelConfigSchema>;

export const notificationsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** Empty = notifications carry no deep link. When set it must be an http/https URL. */
  publicBaseUrl: z.string().default(''),
  channels: z.array(notificationChannelConfigSchema).max(32).default([]),
  policy: notificationPolicySchema.default({}),
});
export type NotificationsConfig = z.infer<typeof notificationsConfigSchema>;

// ---- Views (GET/PUT responses) ----

export const notificationChannelViewSchema = z.object({
  id: z.string(),
  kind: z.string(),
  displayName: z.string(),
  enabled: z.boolean(),
  config: z.record(z.unknown()),
  credentials: z.record(z.string()),
  capabilities: notificationChannelCapabilitiesSchema.nullable(),
  fields: z.array(notificationChannelFieldSchema),
  problems: z.array(z.string()),
});
export type NotificationChannelView = z.infer<typeof notificationChannelViewSchema>;

export const notificationProviderViewSchema = z.object({
  kind: z.string(),
  displayName: z.string(),
  capabilities: notificationChannelCapabilitiesSchema,
  configFields: z.array(notificationChannelFieldSchema),
  credentialFields: z.array(notificationChannelFieldSchema),
});
export type NotificationProviderView = z.infer<typeof notificationProviderViewSchema>;

export const notificationSettingsViewSchema = z.object({
  enabled: z.boolean(),
  publicBaseUrl: z.string(),
  /** = enabled && at least one enabled channel without config problems. */
  active: z.boolean(),
  channels: z.array(notificationChannelViewSchema),
  providers: z.array(notificationProviderViewSchema),
  policy: notificationPolicySchema,
  lastReconciledAt: z.string().nullable(),
  problems: z.array(z.string()),
});
export type NotificationSettingsView = z.infer<typeof notificationSettingsViewSchema>;

// ---- Save input ----

export const notificationSettingsUpdateSchema = z.object({
  enabled: z.boolean(),
  publicBaseUrl: z.string().trim().max(2000).default(''),
  channels: z.array(notificationChannelConfigSchema).max(32).default([]),
});
export type NotificationSettingsUpdate = z.infer<typeof notificationSettingsUpdateSchema>;

// ---- Delivery records (metadata only; never contains the notification body) ----

export const notificationDeliveryViewSchema = z.object({
  at: z.string(),
  deliveryKey: z.string(),
  itemId: z.string(),
  channelId: z.string(),
  kind: notificationKindSchema,
  projectId: z.string(),
  projectName: z.string(),
  agentId: z.string(),
  agentTitle: z.string(),
  round: z.number().int().nonnegative(),
  status: notificationDeliveryStatusSchema,
  attempt: z.number().int().nonnegative(),
  errorClass: sendErrorClassSchema.optional(),
  errorMessage: z.string().optional(),
  externalId: z.string().optional(),
  duplicateRisk: z.boolean().optional(),
  final: z.boolean().optional(),
  nextAttemptAt: z.string().optional(),
  resolvedAt: z.string().optional(),
});
export type NotificationDeliveryView = z.infer<typeof notificationDeliveryViewSchema>;

export const notificationDeliveriesResponseSchema = z.object({
  deliveries: z.array(notificationDeliveryViewSchema),
});

export const notificationTestResultSchema = z.object({
  ok: z.boolean(),
  errorClass: sendErrorClassSchema.optional(),
  message: z.string().optional(),
  externalId: z.string().optional(),
  at: z.string(),
});
export type NotificationTestResult = z.infer<typeof notificationTestResultSchema>;
