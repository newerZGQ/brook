import { z } from 'zod';
import { workflowRefSchema } from './workflow.js';
import type { WorkflowVariantSummary } from './variant.js';

/**
 * A conversation is an application-level workspace interaction. Its model
 * context lives in the selected agent runtime's native session; Brook stores
 * only the session pointer and a lightweight user/assistant transcript for
 * display.
 */
export const conversationIdSchema = z
  .string()
  .regex(/^conv-[a-z0-9]{8,40}$/, 'conversation id must match ^conv-[a-z0-9]{8,40}$');

// ---- Conversation execution target (FR-3) ----

export const conversationTargetKindSchema = z.enum(['workflow', 'blueprint']);
export type ConversationTargetKind = z.infer<typeof conversationTargetKindSchema>;

export const conversationTargetSchema = z.object({
  kind: conversationTargetKindSchema,
  id: z.string().trim().min(1).max(200),
  name: z.string().min(1),
  revision: z.number().int().positive(),
});
export type ConversationTarget = z.infer<typeof conversationTargetSchema>;

export const conversationTargetSourceSchema = z.enum([
  'recommendation',
  'manual',
  'generated',
  'component',
]);
export type ConversationTargetSource = z.infer<typeof conversationTargetSourceSchema>;

/** Body of POST /api/conversations/:id/target. */
export const setConversationTargetBodySchema = z
  .object({
    kind: conversationTargetKindSchema,
    id: z.string().trim().min(1).max(200),
    recommendationId: z.string().trim().min(1).max(100).optional(),
    /** UI only: 'component' means the request came from a Component detail. Defaults to 'manual'. */
    source: z.enum(['manual', 'component']).optional(),
  })
  .strict();
export type SetConversationTargetInput = z.infer<typeof setConversationTargetBodySchema>;

// ---- Structured recommendations (FR-6) ----

export const recommendationEntryInputSchema = z.object({
  agent_id: z.string(),
  agent_title: z.string(),
  segment: z.string().optional(),
  path: z.string(),
  type: z.enum(['file', 'directory', 'string_param']),
  required: z.boolean(),
  description: z.string(),
  param_name: z.string().optional(),
  param_default_present: z.boolean().optional(),
  source_agent_id: z.string().optional(),
});
export type RecommendationEntryInput = z.infer<typeof recommendationEntryInputSchema>;

export const recommendationCandidateSchema = z.object({
  kind: conversationTargetKindSchema,
  id: z.string().min(1),
  /** Filled by the server from the library; the model never reports these fields. */
  name: z.string().min(1),
  revision: z.number().int().positive(),
  reason: z.string().min(1).max(500),
  entry_inputs: z.array(recommendationEntryInputSchema).default([]),
  entry_inputs_status: z.enum(['ok', 'unavailable_invalid']).default('ok'),
});
export type RecommendationCandidate = z.infer<typeof recommendationCandidateSchema>;

export const conversationRecommendationSchema = z.object({
  id: z.string().min(1),
  at: z.string(),
  status: z.enum(['open', 'accepted', 'dismissed', 'superseded']),
  candidates: z.array(recommendationCandidateSchema).min(1).max(3),
  note: z.string().max(500).nullable().optional(),
  decided_at: z.string().optional(),
});
export type ConversationRecommendation = z.infer<typeof conversationRecommendationSchema>;

export const agentConversationSchema = z.object({
  schema: z.literal('agent-conversation/v1').default('agent-conversation/v1'),
  id: conversationIdSchema,
  /** Runtime id from config.agentRuntimes. Fixed for the lifetime of the conversation. */
  runtime: z.string().min(1).max(100),
  model: z.string().min(1).max(300).optional(),
  provider: z.string().min(1).max(300).optional(),
  reasoning_effort: z.string().min(1).max(100).optional(),
  /** Optional UI context. This is not an authorization scope. */
  project_id: z.string().min(1).max(100).optional(),
  /**
   * Owning workspace of this conversation. Written by the server, never an
   * input. Missing on legacy files: treated as the containing workspace.
   */
  workspaceId: z.string().min(1).max(64).optional(),
  /** Current execution target. Missing means unbound (older files stay readable). */
  target: conversationTargetSchema.optional(),
  /** Projects created or started from this conversation, oldest first (FR-10). */
  projects: z.array(z.string().min(1).max(100)).max(200).optional(),
  /** SDK session id used for resume. Never a credential and never a prompt. */
  session_ref: z.string().min(1).max(500).optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type AgentConversation = z.infer<typeof agentConversationSchema>;

export const conversationMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  at: z.string(),
});
export type ConversationMessage = z.infer<typeof conversationMessageSchema>;

/** Lightweight variant badge for the conversation list (enough to render "based on X rN"). */
export const conversationVariantBadgeSchema = z.object({
  id: z.string(),
  base: workflowRefSchema,
  status: z.enum(['draft', 'saved']),
});
export type ConversationVariantBadge = z.infer<typeof conversationVariantBadgeSchema>;

export const conversationSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  runtime: z.string(),
  model: z.string().optional(),
  provider: z.string().optional(),
  reasoning_effort: z.string().optional(),
  project_id: z.string().optional(),
  /** Always present in responses; null when the conversation is unbound. */
  target: conversationTargetSchema.nullable(),
  projects: z.array(z.string()).default([]),
  created_at: z.string(),
  updated_at: z.string(),
  message_count: z.number().int().nonnegative(),
  running: z.boolean(),
  /** Omitted when the conversation has no variants (responses stay unchanged). */
  variants: z.array(conversationVariantBadgeSchema).optional(),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;

export interface ConversationTurnError {
  code: string;
  message: string;
}

export interface ConversationDetail extends ConversationSummary {
  /**
   * A display mirror only. Resume/model context always comes from the SDK
   * session, never from replaying this array.
   */
  messages: ConversationMessage[];
  /** Full variant summaries; omitted when the conversation has no variants. */
  variants?: WorkflowVariantSummary[];
  /** The single open recommendation, if any. History stays on disk. */
  open_recommendation: ConversationRecommendation | null;
  /**
   * Destructive tool calls waiting for the owner's decision in this
   * conversation; omitted when there is nothing to confirm.
   */
  pending_confirmations?: OwnerConfirmation[];
  /** True while a turn is running in this server process. Never persisted. */
  running: boolean;
  /** Last failed/cancelled/aborted turn in this server process, if any. */
  error?: ConversationTurnError;
  /**
   * True when the last visible message is a user message and no turn is
   * running. This derives the common interrupted-turn hint without persisting
   * turn state.
   */
  unanswered: boolean;
}

export const createConversationBodySchema = z
  .object({
    /**
     * Omit to start with the Assistant defaults configured in Settings
     * (`assistant` in config.yaml). Naming the configured runtime also inherits
     * its configured model/provider/reasoning effort when they are omitted.
     */
    runtime: z.string().trim().min(1).max(100).optional(),
    model: z.string().trim().min(1).max(300).optional(),
    provider: z.string().trim().min(1).max(300).optional(),
    reasoning_effort: z.string().trim().min(1).max(100).optional(),
    project_id: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
export type CreateConversationInput = z.infer<typeof createConversationBodySchema>;

export const sendConversationMessageBodySchema = z
  .object({
    text: z.string().min(1).max(100_000),
  })
  .strict()
  .refine((value) => value.text.trim().length > 0, {
    message: 'message text must not be empty',
  });
export type SendConversationMessageInput = z.infer<typeof sendConversationMessageBodySchema>;

// ---- Session action audit log (D-2 F-1) ----

/**
 * Decision recorded for one conversation tool call:
 * - `allowed`: the call ran (destructive tools only after the owner approved);
 * - `needs_confirmation`: a destructive call that did not run because the owner
 *   has not approved this exact tool + arguments yet;
 * - `denied`: the owner explicitly rejected this destructive call;
 * - `error`: the call failed (bad arguments, service error, rejected revision).
 */
export const conversationActionDecisionSchema = z.enum([
  'allowed',
  'needs_confirmation',
  'denied',
  'error',
]);
export type ConversationActionDecision = z.infer<typeof conversationActionDecisionSchema>;

export const conversationActionResultStatusSchema = z.enum(['ok', 'error']);
export type ConversationActionResultStatus = z.infer<typeof conversationActionResultStatusSchema>;

/**
 * One line of `conversations/<conversationId>/actions.jsonl`: normally one line
 * per tool call, success, error or refusal alike. The raw arguments are never
 * stored — only `args_digest`, the sha256 of their canonical JSON.
 *
 * The exception is an approved destructive call: because it must be on disk
 * before the side effect, it first appends an intent line (`decision: 'allowed'`,
 * `result_status: 'ok'`, with its `confirmation_id`) and, if the action then
 * fails, appends a correction line (`decision: 'error'`, `result_status: 'error'`,
 * same `confirmation_id`, e.g. `error_code: 'revision_conflict'`). Readers must
 * take the last line for a given `confirmation_id` as the outcome of that call.
 */
export const conversationActionLogEntrySchema = z.object({
  at: z.string(),
  tool: z.string().min(1).max(100),
  args_digest: z.string().regex(/^[0-9a-f]{64}$/),
  decision: conversationActionDecisionSchema,
  result_status: conversationActionResultStatusSchema,
  /** Turn that issued the call, when the caller knows it. */
  turn_id: z.string().min(1).max(200).optional(),
  /** Owner confirmation bound to this call (destructive tools only). */
  confirmation_id: z.string().min(1).max(200).optional(),
  error_code: z.string().min(1).max(100).optional(),
});
export type ConversationActionLogEntry = z.infer<typeof conversationActionLogEntrySchema>;

// ---- Owner confirmation for destructive conversation tools (D-2 F-2) ----

export const ownerConfirmationStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'consumed',
]);
export type OwnerConfirmationStatus = z.infer<typeof ownerConfirmationStatusSchema>;

/**
 * An owner-side confirmation for one destructive tool call, stored in
 * `conversations/<conversationId>/confirmations.json`. It is bound to one
 * `tool` + `args_digest` pair, single-use (`consumed`) and expires
 * (`expires_at`). The model can neither create nor approve one: only the
 * owner-facing API (`POST /api/conversations/:id/confirmations/:confirmationId/decision`)
 * changes the status.
 */
export const ownerConfirmationSchema = z.object({
  schema: z.literal('owner-confirmation/v1').default('owner-confirmation/v1'),
  id: z.string().min(1).max(100),
  conversation_id: conversationIdSchema,
  tool: z.string().min(1).max(100),
  args_digest: z.string().regex(/^[0-9a-f]{64}$/),
  /** Server-written single line shown to the owner; never raw arguments. */
  summary: z.string().min(1).max(500),
  status: ownerConfirmationStatusSchema,
  created_at: z.string().datetime(),
  expires_at: z.string().datetime(),
  decided_at: z.string().datetime().nullable().default(null),
  consumed_at: z.string().datetime().nullable().default(null),
});
export type OwnerConfirmation = z.infer<typeof ownerConfirmationSchema>;

/**
 * Structured tool result for a destructive call that still needs the owner.
 * It intentionally carries no `confirmation_id`: the approval id stays on the
 * owner side (`GET /api/conversations/:id` → `pending_confirmations`), and the
 * model simply repeats the same tool call with the same arguments after the
 * owner approves it.
 */
export const toolNeedsConfirmationSchema = z.object({
  needs_confirmation: z.literal(true),
  tool: z.string().min(1),
  summary: z.string().min(1),
  expires_at: z.string(),
  note: z.string(),
});
export type ToolNeedsConfirmation = z.infer<typeof toolNeedsConfirmationSchema>;

export const ownerConfirmationDecisionSchema = z.enum(['approve', 'reject']);
export type OwnerConfirmationDecision = z.infer<typeof ownerConfirmationDecisionSchema>;

/** Body of POST /api/conversations/:id/confirmations/:confirmationId/decision. */
export const decideOwnerConfirmationBodySchema = z
  .object({ decision: ownerConfirmationDecisionSchema })
  .strict();
export type DecideOwnerConfirmationInput = z.infer<typeof decideOwnerConfirmationBodySchema>;
