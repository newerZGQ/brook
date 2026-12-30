import { z } from 'zod';

/**
 * A conversation is an application-level workspace interaction. Its model
 * context lives in the selected agent runtime's native session; Brook stores
 * only the session pointer and a lightweight user/assistant transcript for
 * display.
 */
export const conversationIdSchema = z
  .string()
  .regex(/^conv-[a-z0-9]{8,40}$/, 'conversation id must match ^conv-[a-z0-9]{8,40}$');

export const agentConversationSchema = z.object({
  schema: z.literal('agent-conversation/v1').default('agent-conversation/v1'),
  id: conversationIdSchema,
  /** Runtime id from config.agentRuntimes. Fixed for the lifetime of the conversation. */
  runtime: z.string().min(1).max(100),
  model: z.string().min(1).max(300).optional(),
  provider: z.string().min(1).max(300).optional(),
  reasoning_effort: z.string().min(1).max(100).optional(),
  /** Optional UI context. This is not an authorization scope. */
  project_id: z.string().min(1).max(100).optional(),
  /** SDK session id used for resume. Never a credential and never a prompt. */
  session_ref: z.string().min(1).max(500).optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type AgentConversation = z.infer<typeof agentConversationSchema>;

export const conversationMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  at: z.string(),
});
export type ConversationMessage = z.infer<typeof conversationMessageSchema>;

export const conversationSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  runtime: z.string(),
  model: z.string().optional(),
  provider: z.string().optional(),
  reasoning_effort: z.string().optional(),
  project_id: z.string().optional(),
  created_at: z.string(),
  updated_at: z.string(),
  message_count: z.number().int().nonnegative(),
  running: z.boolean(),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;

export interface ConversationTurnError {
  code: string;
  message: string;
}

export interface ConversationDetail extends ConversationSummary {
  /**
   * A display mirror only. Resume/model context always comes from the SDK
   * session, never from replaying this array.
   */
  messages: ConversationMessage[];
  /** True while a turn is running in this server process. Never persisted. */
  running: boolean;
  /** Last failed/cancelled/aborted turn in this server process, if any. */
  error?: ConversationTurnError;
  /**
   * True when the last visible message is a user message and no turn is
   * running. This derives the common interrupted-turn hint without persisting
   * turn state.
   */
  unanswered: boolean;
}

export const createConversationBodySchema = z
  .object({
    /**
     * Omit to start with the Assistant defaults configured in Settings
     * (`assistant` in config.yaml). Naming the configured runtime also inherits
     * its configured model/provider/reasoning effort when they are omitted.
     */
    runtime: z.string().trim().min(1).max(100).optional(),
    model: z.string().trim().min(1).max(300).optional(),
    provider: z.string().trim().min(1).max(300).optional(),
    reasoning_effort: z.string().trim().min(1).max(100).optional(),
    project_id: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
export type CreateConversationInput = z.infer<typeof createConversationBodySchema>;

export const sendConversationMessageBodySchema = z
  .object({
    text: z.string().min(1).max(100_000),
  })
  .strict()
  .refine((value) => value.text.trim().length > 0, {
    message: 'message text must not be empty',
  });
export type SendConversationMessageInput = z.infer<typeof sendConversationMessageBodySchema>;
