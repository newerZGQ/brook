import { z } from 'zod';
import { failureReasonSchema, nodeStatusSchema } from './node.js';
import { blueprintRefSchema } from './blueprint.js';
import { workflowRefSchema } from './workflow.js';

export const ownerSchema = z.object({
  id: z.string().min(1),
  display_name: z.string().min(1),
});
export type Owner = z.infer<typeof ownerSchema>;

export const projectSourceSegmentSchema = z.object({
  key: z.string().min(1),
  workflow: workflowRefSchema,
});
export type ProjectSourceSegment = z.infer<typeof projectSourceSegmentSchema>;

export const projectSourceSchema = z.object({
  blueprint: blueprintRefSchema.optional(),
  segments: z.array(projectSourceSegmentSchema).default([]),
});
export type ProjectSource = z.infer<typeof projectSourceSchema>;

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
  /** Application-level skills resolved and copied when the project was created. */
  skill_snapshots: z.array(projectSkillSnapshotSchema).default([]),
});
export type ProjectMeta = z.infer<typeof projectSchema>;

export const projectStatusSchema = z.enum(['not_run', 'running', 'passed', 'failed']);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

export const commentSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  author: z.string(),
  createdAt: z.string(),
  body: z.string(),
  status: z.enum(['open', 'resolved']),
  resolvedAt: z.string().nullable().default(null),
});
export type Comment = z.infer<typeof commentSchema>;

export const reworkNodePlanSchema = z.object({
  nodeId: z.string().min(1),
  nodeTitle: z.string().min(1),
  currentStatus: nodeStatusSchema,
  currentRound: z.number().int().nonnegative(),
  nextRound: z.number().int().positive(),
  willExceedMaxRounds: z.boolean(),
  isOrigin: z.boolean(),
  isTarget: z.boolean(),
});
export type ReworkNodePlan = z.infer<typeof reworkNodePlanSchema>;

export const reworkCandidateSchema = z.object({
  targetNodeId: z.string().min(1),
  targetNodeTitle: z.string().min(1),
  targetStatus: nodeStatusSchema,
  targetRound: z.number().int().nonnegative(),
  affected: z.array(reworkNodePlanSchema),
  impactToken: z.string(),
});
export type ReworkCandidate = z.infer<typeof reworkCandidateSchema>;

export const reworkImpactSchema = z.object({
  originNodeId: z.string().min(1),
  originNodeTitle: z.string().min(1),
  originStatus: nodeStatusSchema,
  originRound: z.number().int().nonnegative(),
  defaultTargetNodeId: z.string().nullable(),
  candidates: z.array(reworkCandidateSchema),
});
export type ReworkImpact = z.infer<typeof reworkImpactSchema>;

export const changeRequestSchema = z.object({
  id: z.string(),
  sourceNode: z.string(),
  targetNode: z.string(),
  sourceRound: z.number().int().nonnegative(),
  comment: z.string(),
  createdAt: z.string(),
  trigger: z.enum(['review_changes', 'manual', 'content_failure']).default('review_changes'),
  sourceFailureReason: failureReasonSchema.nullable().default(null),
  status: z.enum(['open', 'resolved', 'superseded']),
  resolvedAt: z.string().nullable().default(null),
});
export type ChangeRequest = z.infer<typeof changeRequestSchema>;

export const inboxItemKindSchema = z.enum([
  'review_due',
  'agent_question',
  'draft_ready',
  'node_failed',
  'missing_input',
]);
export type InboxItemKind = z.infer<typeof inboxItemKindSchema>;

export const inboxItemSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  nodeId: z.string(),
  nodeTitle: z.string(),
  kind: inboxItemKindSchema,
  round: z.number().int().nonnegative(),
  aiDraft: z.boolean().optional(),
  questionId: z.string().optional(),
  questionPreview: z.string().optional(),
  createdAt: z.string(),
});
export type InboxItem = z.infer<typeof inboxItemSchema>;

export const inboxFileSchema = z.object({
  schema: z.literal('inbox/v1'),
  generated_at: z.string(),
  items: z.array(inboxItemSchema),
});
export type InboxFile = z.infer<typeof inboxFileSchema>;

export const reopenedNodePlanSchema = z.object({
  nodeId: z.string(),
  nodeTitle: z.string(),
  currentRound: z.number().int().nonnegative(),
  nextRound: z.number().int().positive(),
  willExceedMaxRounds: z.boolean(),
});
export type ReopenedNodePlan = z.infer<typeof reopenedNodePlanSchema>;

export const reopenImpactSchema = z.object({
  nodeId: z.string(),
  impactToken: z.string(),
  affected: z.array(reopenedNodePlanSchema),
});
export type ReopenImpact = z.infer<typeof reopenImpactSchema>;
