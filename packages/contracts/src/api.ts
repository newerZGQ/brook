import { z } from 'zod';
import { ANSWER_TEXT_MAX } from './question.js';

export const apiErrorCodeSchema = z.enum([
  'bad_request',
  'not_found',
  'state_conflict',
  'revision_conflict',
  'business_precondition',
  'runtime_unavailable',
  'internal_error',
]);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

export const apiErrorSchema = z.object({
  error: z.object({
    code: apiErrorCodeSchema,
    message: z.string(),
    details: z.record(z.unknown()).optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const createProjectSchema = z.object({
  name: z.string().min(1).max(200),
  workflowId: z.string().min(1).optional(),
  blueprintId: z.string().min(1).optional(),
}).refine((value) => Boolean(value.workflowId) !== Boolean(value.blueprintId), {
  message: 'provide exactly one of workflowId or blueprintId',
});
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const actionBodySchema = z.object({}).strict();

export const approveBodySchema = z.object({ comment: z.string().optional() }).default({});
export const rejectBodySchema = z.object({ comment: z.string().optional() }).default({});
export const requestChangesBodySchema = z.object({ comment: z.string().min(1) });
export const reopenBodySchema = z.object({ impactToken: z.string().min(1) });
export const reworkBodySchema = z.object({
  targetNodeId: z.string().min(1),
  impactToken: z.string().min(1),
  comment: z.string().optional(),
});
export const commentBodySchema = z.object({ body: z.string().min(1) });
export const answerQuestionBodySchema = z.object({
  answer: z.string().trim().min(1).max(ANSWER_TEXT_MAX),
});
export const updateCommentBodySchema = z.object({ status: z.enum(['open', 'resolved']) });
export const writeFileBodySchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});
export const createFileBodySchema = z.object({
  path: z.string().min(1),
  content: z.string().optional(),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
});

export const sseEventSchema = z.object({
  type: z.enum([
    'project.changed',
    'project.node.changed',
    'node.changed',
    'inbox.changed',
    'workspace.changed',
    'attempt.changed',
    'workflow.changed',
    'blueprint.changed',
    'skill.changed',
    'worker.changed',
    'conversation.changed',
  ]),
  projectId: z.string().optional(),
  nodeId: z.string().optional(),
  conversationId: z.string().optional(),
  at: z.string(),
});
export type SseEvent = z.infer<typeof sseEventSchema>;
