import type { AgentRuntime } from './runtime.js';

/**
 * One agent SDK integration. Brook core only knows this contract and the
 * deployment configuration; SDK packages provide the concrete implementation.
 */
export interface AgentAdapter {
  /** Adapter id used in `agentRuntimes[*].adapter`, for example `builtin:dsh`. */
  readonly kind: string;
  /** Create one runtime instance bound to the deployment configuration. */
  createRuntime(options: Record<string, unknown>): AgentRuntime;
}

/** Standard export shape of an adapter package. */
export interface AgentAdapterModule {
  readonly adapter: AgentAdapter;
}
