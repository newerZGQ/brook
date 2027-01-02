import { z } from 'zod';
import { blueprintRefSchema } from './blueprint.js';
import { validationResultSchema, workflowRefSchema } from './workflow.js';
import { projectMcpSnapshotSchema } from './mcp.js';
import { variantBaseStatusSchema, workflowVariantDiffSchema } from './variant.js';

export const ownerSchema = z.object({
  id: z.string().min(1),
  display_name: z.string().min(1),
});
export type Owner = z.infer<typeof ownerSchema>;

/** Frozen record of the temporary workflow variant a project was created from. */
export const projectSourceVariantSchema = z.object({
  id: z.string(),
  conversation_id: z.string(),
  /** Difference summary frozen at project creation (same shape as the variant file). */
  diff: workflowVariantDiffSchema,
  validation: validationResultSchema,
  gate_affected: z.boolean(),
  owner_confirmed: z.boolean(),
  created_at: z.string(),
});
export type ProjectSourceVariant = z.infer<typeof projectSourceVariantSchema>;

export const projectSourceSegmentSchema = z.object({
  key: z.string().min(1),
  workflow: workflowRefSchema,
  variant: projectSourceVariantSchema.optional(),
});
export type ProjectSourceSegment = z.infer<typeof projectSourceSegmentSchema>;

export const projectSourceSchema = z.object({
  blueprint: blueprintRefSchema.optional(),
  segments: z.array(projectSourceSegmentSchema).default([]),
});
export type ProjectSource = z.infer<typeof projectSourceSchema>;

/**
 * Project-response map of variant base drift status, keyed by project id.
 * Shared by GET /api/projects and GET /api/projects/:id (same type, same shape).
 */
export const projectVariantBaseStatusMapSchema = z.record(
  z.string(),
  z.array(variantBaseStatusSchema),
);
export type ProjectVariantBaseStatusMap = z.infer<typeof projectVariantBaseStatusMapSchema>;

export const projectSkillSnapshotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
  sha256: z.string(),
  /** Project-relative path of the freed skill snapshot. */
  path: z.string().min(1),
});
export type ProjectSkillSnapshot = z.infer<typeof projectSkillSnapshotSchema>;

export const projectSchema = z.object({
  schema: z.literal('project/v1'),
  id: z.string().min(1),
  name: z.string().min(1),
  owner: ownerSchema,
  created_at: z.string(),
  started_at: z.string().nullable(),
  source: projectSourceSchema,
  copied_at: z.string(),
  workflow_sha256: z.string(),
  revision: z.number().int().nonnegative().default(0),
  /** Set while the project is paused; persisted so the pause survives restarts. */
  paused_at: z.string().nullable().default(null),
  /** Application-level skills resolved and copied when the project was created. */
  skill_snapshots: z.array(projectSkillSnapshotSchema).default([]),
  /** Application-level MCP server definitions resolved and frozen when the project was created. */
  mcp_snapshots: z.array(projectMcpSnapshotSchema).default([]),
});
export type ProjectMeta = z.infer<typeof projectSchema>;

export const projectStatusSchema = z.enum(['not_run', 'running', 'paused', 'passed', 'failed']);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

export const loopStatusSchema = z.enum(['not_run', 'running', 'passed', 'failed']);
export type LoopStatus = z.infer<typeof loopStatusSchema>;

/**
 * Runtime state of one workflow segment's loop. The configured count and
 * budget live on the frozen ProjectWorkflow; this is the mutable execution
 * state persisted in `progress/loops.yaml`.
 */
export const loopSegmentStateSchema = z.object({
  segment: z.string().min(1),
  iteration: z.number().int().nonnegative().default(0),
  status: loopStatusSchema,
  failure_reason: z.string().nullable().default(null),
  coordinator_calls: z.number().int().nonnegative().default(0),
  coordinator_tokens: z.number().int().nonnegative().default(0),
  /**
   * Coordinator gate: accepted send-backs in the current iteration, keyed by
   * the triggering (requesting) agent id. Every agent that triggers a return
   * has its own quota, so exhausting one agent's returns never blocks another
   * agent's returns.
   */
  gate_returns: z.record(z.string(), z.number().int().nonnegative()).default({}),
  /** Coordinator gate: gate consultations started in the current iteration. */
  gate_consultations: z.number().int().nonnegative().default(0),
  /** Coordinator gate: extra returns granted per triggering agent by owner `reopen-gate`. */
  gate_return_bonus: z.record(z.string(), z.number().int().nonnegative()).default({}),
  updated_at: z.string(),
});
export type LoopSegmentState = z.infer<typeof loopSegmentStateSchema>;

export const loopStateFileSchema = z.object({
  schema: z.literal('loop-state/v1'),
  segments: z.array(loopSegmentStateSchema),
});
export type LoopStateFile = z.infer<typeof loopStateFileSchema>;

export const commentSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  author: z.string(),
  createdAt: z.string(),
  body: z.string(),
  status: z.enum(['open', 'resolved']),
  resolvedAt: z.string().nullable().default(null),
});
export type Comment = z.infer<typeof commentSchema>;

/**
 * Kinds of Inbox items. The Inbox shows every "needs the owner" item
 * (`notificationKindSchema`, `packages/core/src/attention.ts`), so this enum is
 * exactly the same set as the notification kinds.
 */
export const inboxItemKindSchema = z.enum([
  'review_due',
  'agent_question',
  'owner_action_required',
  'draft_ready',
  'owner_work_required',
  'agent_failed',
  'gate_blocked',
  'waiting_for_worker',
]);
export type InboxItemKind = z.infer<typeof inboxItemKindSchema>;

export const inboxItemSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  agentId: z.string(),
  agentTitle: z.string(),
  kind: inboxItemKindSchema,
  round: z.number().int().nonnegative(),
  aiDraft: z.boolean().optional(),
  questionId: z.string().optional(),
  questionPreview: z.string().optional(),
  /** owner_action_required: short action title from the owner request. */
  title: z.string().optional(),
  /** owner_action_required: single-line action message from the owner request. */
  summary: z.string().optional(),
  /** Optional external http/https link the owner should open. */
  url: z.string().optional(),
  createdAt: z.string(),
});
export type InboxItem = z.infer<typeof inboxItemSchema>;

export const inboxFileSchema = z.object({
  schema: z.literal('inbox/v1'),
  generated_at: z.string(),
  items: z.array(inboxItemSchema),
});
export type InboxFile = z.infer<typeof inboxFileSchema>;
