import { z } from 'zod';

export const nodeStatusSchema = z.enum(['not_run', 'running', 'passed', 'failed']);
export type NodeStatus = z.infer<typeof nodeStatusSchema>;

export const nodePhaseSchema = z.enum([
  'ai_drafting',
  'waiting_for_worker',
  'awaiting_answer',
  'human_work',
  'awaiting_review',
]);
export type NodePhase = z.infer<typeof nodePhaseSchema>;

export const waitingReasonSchema = z.enum([
  'worker_unavailable',
]);
export type WaitingReason = z.infer<typeof waitingReasonSchema>;

export const failureReasonSchema = z.enum([
  'rejected',
  'aborted_by_owner',
  'dispatch_cancelled',
  'missing_inputs',
  'missing_outputs',
  'agent_failed',
  'loop_stopped',
]);
export type FailureReason = z.infer<typeof failureReasonSchema>;

export const contentDigestSchema = z.object({
  path: z.string(),
  sha256: z.string(),
  bytes: z.number().int().nonnegative(),
});
export type ContentDigest = z.infer<typeof contentDigestSchema>;

export const lastDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  round: z.number().int().nonnegative(),
  at: z.string(),
  by: z.string(),
  comment: z.string().optional(),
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

export const coordinatorDecisionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('retry'),
    target_node_id: z.string().min(1),
    reason: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal('noop'),
    target_node_id: z.string().nullable().optional(),
    reason: z.string().trim().min(1),
  }),
]);
export type CoordinatorDecision = z.infer<typeof coordinatorDecisionSchema>;

export const coordinatorDecisionRecordSchema = z.object({
  action: z.enum(['retry', 'noop']),
  target_node_id: z.string().min(1).nullable().default(null),
  reason: z.string(),
  at: z.string(),
  attempt_id: z.string().optional(),
});
export type CoordinatorDecisionRecord = z.infer<typeof coordinatorDecisionRecordSchema>;

export const coordinatorNodeStateSchema = z.object({
  /** Coordinator invocations consumed by the current failure episode of this node. */
  calls: z.number().int().nonnegative().default(0),
  /** Coordinator tokens consumed by that same failure episode, when reported. */
  tokens: z.number().int().nonnegative().default(0),
  active_attempt_id: z.string().nullable().default(null),
  last_decision: coordinatorDecisionRecordSchema.nullable().optional(),
  last_error: z
    .object({
      code: z.string(),
      message: z.string(),
      at: z.string(),
      attempt_id: z.string().optional(),
    })
    .nullable()
    .optional(),
});
export type CoordinatorNodeState = z.infer<typeof coordinatorNodeStateSchema>;

export const nodeStateSchema = z.object({
  schema: z.literal('node-state/v1'),
  node_id: z.string(),
  status: nodeStatusSchema,
  round: z.number().int().nonnegative(),
  phase: nodePhaseSchema.nullable().optional(),
  revision: z.number().int().nonnegative().default(0),
  waiting_reason: waitingReasonSchema.nullable().default(null),
  failure_reason: failureReasonSchema.nullable().default(null),
  ai: nodeAiStateSchema.default({}),
  coordinator: coordinatorNodeStateSchema.default({}),
  /** Optional runtime note for the target of the next retry attempt. */
  retry_note: z.string().nullable().default(null),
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
};

export function formatNodeStatus(node: Pick<NodeState, 'status' | 'round' | 'phase'>): string {
  const base = nodeStatusLabels[node.status];
  if (node.status === 'not_run') return base;
  const parts = [base, `Round ${node.round}`];
  if (node.status === 'running' && node.phase) parts.push(phaseLabels[node.phase]);
  return parts.join(' · ');
}
