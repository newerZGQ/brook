export interface CodexAgentRuntimeOptions {
  /** Path to the Codex CLI. Defaults to the @openai/codex binary resolved by the SDK. */
  codexPath?: string;
  /** Extra deployment-layer environment variables. */
  env?: Record<string, string>;
  /** Codex CLI config overrides (structured). */
  config?: Record<string, unknown>;
  /** Raw --config overrides. */
  configOverrides?: string[];
  baseUrl?: string;
  apiKey?: string;
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  approvalPolicy?: 'never' | 'on-request' | 'on-failure' | 'untrusted';
  networkAccessEnabled?: boolean;
  webSearchMode?: 'disabled' | 'cached' | 'indexed' | 'live';
  skipGitRepoCheck?: boolean;
}
