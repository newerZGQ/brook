import { z } from 'zod';

export const agentStatusSchema = z.enum(['not_run', 'running', 'paused', 'passed', 'failed']);
export type AgentStatus = z.infer<typeof agentStatusSchema>;

export const agentPhaseSchema = z.enum([
  'ai_drafting',
  'waiting_for_worker',
  'awaiting_answer',
  'human_work',
  'awaiting_review',
  'awaiting_gate',
]);
export type AgentPhase = z.infer<typeof agentPhaseSchema>;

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

export const agentAiStateSchema = z.object({
  attempt: z.number().int().nonnegative().default(0),
  completed_round: z.number().int().nonnegative().default(0),
  active_attempt_id: z.string().nullable().default(null),
});
export type AgentAiState = z.infer<typeof agentAiStateSchema>;

/**
 * Information kept while an agent is paused because its project was paused.
 * A paused agent is not failed: resuming the project restores the agent to
 * `running` in the same round and continues from the interrupted attempt.
 */
export const agentPausedInfoSchema = z.object({
  /** When the pause interrupted this agent. */
  at: z.string(),
  /** Phase the agent had before the pause. */
  phase: agentPhaseSchema.nullable().default(null),
  /** True when a running AI attempt was interrupted instead of only waiting. */
  interrupted_attempt: z.boolean().default(false),
  /** Runtime session id reported by the interrupted attempt, when known. */
  session_ref: z.string().nullable().default(null),
});
export type AgentPausedInfo = z.infer<typeof agentPausedInfoSchema>;

export const coordinatorDecisionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('retry'),
    target_agent_id: z.string().min(1),
    reason: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal('noop'),
    target_agent_id: z.string().nullable().optional(),
    reason: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal('proceed'),
    reason: z.string().trim().min(1),
  }),
]);
export type CoordinatorDecision = z.infer<typeof coordinatorDecisionSchema>;

export const coordinatorDecisionRecordSchema = z.object({
  action: z.enum(['retry', 'noop', 'proceed']),
  target_agent_id: z.string().min(1).nullable().default(null),
  reason: z.string(),
  at: z.string(),
  attempt_id: z.string().optional(),
  /** False when a gate retry was refused (for example because the return limit was reached). */
  applied: z.boolean().optional(),
});
export type CoordinatorDecisionRecord = z.infer<typeof coordinatorDecisionRecordSchema>;

export const coordinatorAgentStateSchema = z.object({
  /** Coordinator invocations consumed by the current failure episode of this agent. */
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
export type CoordinatorAgentState = z.infer<typeof coordinatorAgentStateSchema>;

export const gateBlockedReasonSchema = z.enum([
  'max_returns_reached',
  'coordinator_unavailable',
  'coordinator_no_decision',
  'coordinator_noop',
  'invalid_target',
  'owner_stopped',
]);
export type GateBlockedReason = z.infer<typeof gateBlockedReasonSchema>;

export const gateRoleSchema = z.enum(['requester', 'target']);
export type GateRole = z.infer<typeof gateRoleSchema>;

/**
 * Coordinator gate state for one agent. Only agents that took part in a gate
 * carry this block; legacy and gate-off agents keep no `gate` field at all.
 */
export const agentGateStateSchema = z.object({
  role: gateRoleSchema.nullable().default(null),
  peer_agent_id: z.string().nullable().default(null),
  /**
   * Snapshot of accepted returns for the triggering (requesting) agent
   * (authoritative value is loops.yaml `gate_returns`).
   */
  returns: z.number().int().nonnegative().default(0),
  /**
   * Effective limit for the triggering (requesting) agent
   * (`gate.max_returns` + that agent's reopen bonus).
   */
  max_returns: z.number().int().positive().nullable().default(null),
  blocked_reason: gateBlockedReasonSchema.nullable().default(null),
});
export type AgentGateState = z.infer<typeof agentGateStateSchema>;

export const agentStateSchema = z.object({
  schema: z.literal('agent-state/v1'),
  agent_id: z.string(),
  status: agentStatusSchema,
  round: z.number().int().nonnegative(),
  phase: agentPhaseSchema.nullable().optional(),
  revision: z.number().int().nonnegative().default(0),
  waiting_reason: waitingReasonSchema.nullable().default(null),
  failure_reason: failureReasonSchema.nullable().default(null),
  ai: agentAiStateSchema.default({}),
  coordinator: coordinatorAgentStateSchema.default({}),
  /** Optional runtime note for the target of the next retry attempt. */
  retry_note: z.string().nullable().default(null),
  /** Present while the agent is paused by a paused project. */
  paused: agentPausedInfoSchema.nullable().default(null),
  /**
   * Runtime session to resume for the next attempt of the current round. Set
   * when a pause interrupts an attempt so resume continues instead of restarting.
   */
  resume_session_ref: z.string().nullable().default(null),
  last_decision: lastDecisionSchema.nullable().optional(),
  /** Coordinator gate state; optional with no default so legacy files do not gain the field. */
  gate: agentGateStateSchema.optional(),
  updated_at: z.string(),
});
export type AgentState = z.infer<typeof agentStateSchema>;

export const agentStatusLabels: Record<AgentStatus, string> = {
  not_run: 'Not run',
  running: 'Running',
  paused: 'Paused',
  passed: 'Passed',
  failed: 'Failed',
};

export const phaseLabels: Record<AgentPhase, string> = {
  ai_drafting: 'AI drafting',
  waiting_for_worker: 'Waiting for worker',
  awaiting_answer: 'Awaiting answer',
  human_work: 'Human work',
  awaiting_review: 'Awaiting review',
  awaiting_gate: 'Awaiting coordinator',
};

export function formatAgentStatus(agent: Pick<AgentState, 'status' | 'round' | 'phase'>): string {
  const base = agentStatusLabels[agent.status];
  if (agent.status === 'not_run') return base;
  const parts = [base, `Round ${agent.round}`];
  if (agent.status === 'running' && agent.phase) parts.push(phaseLabels[agent.phase]);
  return parts.join(' · ');
}
