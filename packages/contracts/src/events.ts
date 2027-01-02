import { z } from 'zod';

export const actorSchema = z.object({
  kind: z.enum(['owner', 'system', 'ai']),
  id: z.string(),
});
export type EventActor = z.infer<typeof actorSchema>;

export const eventTypeSchema = z.enum([
  'project.created',
  'project.started',
  'project.paused',
  'project.resumed',
  'agent.started',
  'agent.phase_changed',
  'agent.paused',
  'agent.resumed',
  'agent.ai.attempt_started',
  'agent.ai.attempt_finished',
  'agent.ai.attempt_aborted_by_owner',
  'agent.ai.question_asked',
  'agent.ai.question_answered',
  'agent.ai.question_closed',
  'agent.owner_request.created',
  'agent.owner_request.resolved',
  'agent.owner_request.closed',
  'agent.passed',
  'agent.failed',
  'agent.retried',
  'agent.gate.requested',
  'agent.gate.returned',
  'agent.gate.proceeded',
  'agent.gate.blocked',
  'coordinator.started',
  'coordinator.decided',
  'coordinator.failed',
  'loop.iteration.started',
  'loop.iteration.completed',
  'loop.passed',
  'loop.stopped',
  'review.approved',
  'review.rejected',
  'comment.added',
  'comment.resolved',
]);
export type EventType = z.infer<typeof eventTypeSchema>;

export const projectEventSchema = z.object({
  seq: z.number().int().positive(),
  commandId: z.string(),
  at: z.string(),
  actor: actorSchema,
  type: eventTypeSchema,
  agentId: z.string().optional(),
  round: z.number().int().nonnegative().optional(),
  data: z.record(z.unknown()).optional(),
});
export type ProjectEvent = z.infer<typeof projectEventSchema>;
