import { z } from 'zod';
import { templateRefSchema } from './template.js';

export const ownerSchema = z.object({
  id: z.string().min(1),
  display_name: z.string().min(1),
});
export type Owner = z.infer<typeof ownerSchema>;

export const projectSchema = z.object({
  schema: z.literal('project/v1'),
  id: z.string().min(1),
  name: z.string().min(1),
  owner: ownerSchema,
  created_at: z.string(),
  started_at: z.string().nullable(),
  template: templateRefSchema,
  copied_at: z.string(),
  workflow_sha256: z.string(),
  revision: z.number().int().nonnegative().default(0),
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

export const changeRequestSchema = z.object({
  id: z.string(),
  sourceNode: z.string(),
  targetNode: z.string(),
  sourceRound: z.number().int().nonnegative(),
  comment: z.string(),
  createdAt: z.string(),
  status: z.enum(['open', 'resolved']),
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
