import type { AgentAdapter } from '@brook/agent-runtime';
import type { CodexAgentRuntimeOptions } from './config.js';
import { CodexAgentRuntime } from './runtime.js';

export type { CodexAgentRuntimeOptions } from './config.js';
export { CodexAgentRuntime } from './runtime.js';

export const adapter: AgentAdapter = {
  kind: 'builtin:codex',
  createRuntime(options) {
    return new CodexAgentRuntime(options as CodexAgentRuntimeOptions);
  },
};
