import type { AttemptContextPath, ResolvedAgentProfile } from './protocol.js';

/**
 * Environment variables forwarded from the conversation host to the shared
 * Brook MCP tool process. They are scoped to one turn and never written into
 * conversation files.
 */
export const CONVERSATION_TOOL_ENV_KEYS = [
  'BROOK_TOOL_API_BASE',
  'BROOK_CONVERSATION_ID',
  'BROOK_TURN_ID',
  'BROOK_CONVERSATION_TOKEN',
  'BROOK_PROTOCOL_VERSION',
] as const;

export interface ConversationToolServer {
  /** Executable plus arguments for the shared stdio MCP bridge. */
  command: string;
  args: string[];
  /** Turn-scoped environment; the bridge forwards calls to the local HTTP API. */
  env: Record<string, string>;
}

export interface ConversationTurnRequest {
  conversationId: string;
  turnId: string;
  /** Runtime options plus the conversation's fixed model route. */
  profile: ResolvedAgentProfile;
  /** The user's message, exactly as displayed in the conversation transcript. */
  prompt: string;
  /** Operator instructions (brook-core plus the available skill index). */
  systemPrompt: string;
  /** Existing SDK session to resume; omitted for the first turn. */
  sessionRef?: string;
  /**
   * Shared Context paths visible to this turn. Read/write entries become the
   * conversation runtime's writable roots when native file and shell tools are
   * enabled; read-only entries are prompt references.
   */
  contextPaths?: AttemptContextPath[];
  /** Empty scratch directory for the SDK process; never app-data or a repo. */
  workspaceDir: string;
  /** Conversation-owned directory for runtime session logs and launch patches. */
  runtimeDir: string;
  tools: ConversationToolServer;
}

export interface ConversationTurnHost {
  signal: AbortSignal;
  /**
   * Called as soon as a new SDK session gets an id, so the host can persist
   * the pointer before the turn finishes.
   */
  setSessionRef(sessionRef: string): void;
}

export type ConversationTurnResult =
  | { status: 'succeeded'; text: string; sessionRef?: string }
  | { status: 'failed'; code: string; message: string; sessionRef?: string }
  | { status: 'aborted'; message?: string; sessionRef?: string };
