import { z } from 'zod';

export const askUserLevelSchema = z.enum(['off', 'low', 'medium', 'high']);
export type AskUserLevel = z.infer<typeof askUserLevelSchema>;

/** Hard cap on agent questions per agent round for each level. */
export const ASK_USER_LEVEL_LIMITS: Record<AskUserLevel, number> = {
  off: 0,
  low: 1,
  medium: 3,
  high: 6,
};

export const askUserLevelLabels: Record<AskUserLevel, string> = {
  off: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

export const askUserLevelHints: Record<AskUserLevel, string> = {
  off: 'Do not ask the owner questions.',
  low: 'Ask only when blocked by missing critical information; at most 1 question per round.',
  medium: 'Ask about important ambiguities; at most 3 questions per round.',
  high: 'Ask proactively about material ambiguities; at most 6 questions per round.',
};

export function askUserLevelLimit(level: AskUserLevel | null | undefined): number {
  return ASK_USER_LEVEL_LIMITS[level ?? 'off'];
}

export const QUESTION_TEXT_MAX = 4000;
export const ANSWER_TEXT_MAX = 20000;

export const agentQuestionStatusSchema = z.enum(['open', 'answered', 'closed']);
export type AgentQuestionStatus = z.infer<typeof agentQuestionStatusSchema>;

export const agentQuestionCloseReasonSchema = z.enum([
  'stopped_by_owner',
  'paused_by_owner',
  'attempt_failed',
  'attempt_timeout',
  'attempt_aborted',
  'attempt_ended',
  'service_restart',
]);
export type AgentQuestionCloseReason = z.infer<typeof agentQuestionCloseReasonSchema>;

export const agentQuestionSchema = z.object({
  schema: z.literal('agent-question/v1'),
  id: z.string().min(1),
  agent_id: z.string().min(1),
  round: z.number().int().nonnegative(),
  attempt_id: z.string().min(1),
  attempt: z.number().int().positive(),
  seq: z.number().int().positive(),
  question: z.string().min(1).max(QUESTION_TEXT_MAX),
  status: agentQuestionStatusSchema,
  asked_at: z.string(),
  answer: z.string().max(ANSWER_TEXT_MAX).nullable().default(null),
  answered_at: z.string().nullable().default(null),
  answered_by: z.string().nullable().default(null),
  closed_at: z.string().nullable().default(null),
  close_reason: agentQuestionCloseReasonSchema.nullable().default(null),
});
export type AgentQuestion = z.infer<typeof agentQuestionSchema>;
