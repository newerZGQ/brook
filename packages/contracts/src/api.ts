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

/** Body of POST /api/conversations/:id/variants/:variantId/save-as-workflow. */
export const saveVariantAsWorkflowBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();
export type SaveVariantAsWorkflowInput = z.infer<typeof saveVariantAsWorkflowBodySchema>;

export const actionBodySchema = z.object({}).strict();

/**
 * Body of DELETE /api/projects/:id. Deleting a project is irreversible, so the
 * request must carry an explicit confirmation: `confirm: true` or the project id.
 */
export const deleteProjectBodySchema = z
  .object({
    confirm: z.union([z.literal(true), z.string().min(1)]),
  })
  .strict();
export type DeleteProjectInput = z.infer<typeof deleteProjectBodySchema>;

export const approveBodySchema = z.object({ comment: z.string().optional() }).default({});
export const rejectBodySchema = z.object({ comment: z.string().optional() }).default({});
export const retryBodySchema = z.object({ note: z.string().optional() }).default({});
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
    'project.agent.changed',
    'agent.changed',
    'context.changed',
    'environment.changed',
    'assistant.changed',
    'inbox.changed',
    'workspace.changed',
    'attempt.changed',
    'workflow.changed',
    'blueprint.changed',
    'skill.changed',
    'mcp.changed',
    'worker.changed',
    'conversation.changed',
    'notifications.changed',
    'trigger.changed',
  ]),
  projectId: z.string().optional(),
  agentId: z.string().optional(),
  conversationId: z.string().optional(),
  triggerId: z.string().optional(),
  at: z.string(),
});
export type SseEvent = z.infer<typeof sseEventSchema>;
