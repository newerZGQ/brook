import { z } from 'zod';

export const actorSchema = z.object({
  kind: z.enum(['owner', 'system', 'ai']),
  id: z.string(),
});
export type EventActor = z.infer<typeof actorSchema>;

export const eventTypeSchema = z.enum([
  'project.created',
  'project.started',
  'node.started',
  'node.phase_changed',
  'node.ai.attempt_started',
  'node.ai.attempt_finished',
  'node.ai.attempt_aborted_by_owner',
  'node.ai.question_asked',
  'node.ai.question_answered',
  'node.ai.question_closed',
  'node.passed',
  'node.failed',
  'node.retried',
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
  nodeId: z.string().optional(),
  round: z.number().int().nonnegative().optional(),
  data: z.record(z.unknown()).optional(),
});
export type ProjectEvent = z.infer<typeof projectEventSchema>;
