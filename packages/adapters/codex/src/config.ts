export interface CodexAgentRuntimeOptions {
  /** Model used when an agent or conversation leaves its model blank. */
  defaultModel?: string;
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
