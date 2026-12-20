import { z } from 'zod';

export const nodeStatusSchema = z.enum(['not_run', 'running', 'passed', 'failed']);
export type NodeStatus = z.infer<typeof nodeStatusSchema>;

export const nodePhaseSchema = z.enum([
  'ai_drafting',
  'waiting_for_worker',
  'awaiting_answer',
  'human_work',
  'awaiting_review',
  'changes_requested',
  'waiting_for_human',
]);
export type NodePhase = z.infer<typeof nodePhaseSchema>;

export const waitingReasonSchema = z.enum([
  'missing_inputs',
  'upstream_rework',
  'review_rework',
  'worker_unavailable',
]);
export type WaitingReason = z.infer<typeof waitingReasonSchema>;

export const failureReasonSchema = z.enum([
  'rejected',
  'max_rounds',
  'ai_retries_exhausted',
  'aborted_by_owner',
  'dispatch_cancelled',
]);
export type FailureReason = z.infer<typeof failureReasonSchema>;

export const contentDigestSchema = z.object({
  path: z.string(),
  sha256: z.string(),
  bytes: z.number().int().nonnegative(),
});
export type ContentDigest = z.infer<typeof contentDigestSchema>;

export const lastDecisionSchema = z.object({
  decision: z.enum(['approve', 'request_changes', 'reject']),
  round: z.number().int().nonnegative(),
  at: z.string(),
  by: z.string(),
  comment: z.string().optional(),
  change_request_id: z.string().optional(),
  references: z.array(contentDigestSchema).default([]),
  open_comments: z.array(z.string()).default([]),
});
export type LastDecision = z.infer<typeof lastDecisionSchema>;

export const nodeAiStateSchema = z.object({
  attempt: z.number().int().nonnegative().default(0),
  completed_round: z.number().int().nonnegative().default(0),
  active_attempt_id: z.string().nullable().default(null),
});
export type NodeAiState = z.infer<typeof nodeAiStateSchema>;

export const nodeStateSchema = z.object({
  schema: z.literal('node-state/v1'),
  node_id: z.string(),
  status: nodeStatusSchema,
  round: z.number().int().nonnegative(),
  phase: nodePhaseSchema.nullable().optional(),
  revision: z.number().int().nonnegative().default(0),
  waiting_reason: waitingReasonSchema.nullable().default(null),
  round_pending: z.boolean().default(false),
  failure_reason: failureReasonSchema.nullable().default(null),
  ai: nodeAiStateSchema.default({}),
  last_decision: lastDecisionSchema.nullable().optional(),
  updated_at: z.string(),
});
export type NodeState = z.infer<typeof nodeStateSchema>;

export const nodeStatusLabels: Record<NodeStatus, string> = {
  not_run: 'Not run',
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
};

export const phaseLabels: Record<NodePhase, string> = {
  ai_drafting: 'AI drafting',
  waiting_for_worker: 'Waiting for worker',
  awaiting_answer: 'Awaiting answer',
  human_work: 'Human work',
  awaiting_review: 'Awaiting review',
  changes_requested: 'Changes requested',
  waiting_for_human: 'Waiting for human',
};

export function formatNodeStatus(node: Pick<NodeState, 'status' | 'round' | 'phase'>): string {
  const base = nodeStatusLabels[node.status];
  if (node.status === 'not_run') return base;
  const parts = [base, `Round ${node.round}`];
  if (node.status === 'running' && node.phase) parts.push(phaseLabels[node.phase]);
  return parts.join(' · ');
}
