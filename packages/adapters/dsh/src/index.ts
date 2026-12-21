import type { AgentAdapter } from '@brook/agent-runtime';
import type { DshAgentRuntimeOptions } from './config.js';
import { DshAgentRuntime } from './runtime.js';

export type { DshAgentRuntimeOptions } from './config.js';
export {
  ensureChatProfile,
  ensureWorkerProfile,
  chatProfilePatch,
  resolveChatProfileDir,
  resolveChatProfileName,
  resolveConversationWritableRoots,
  resolveWorkerPluginDir,
  resolveWorkerProfileDir,
  resolveWorkerProfileName,
  workerProfilePatch,
  workerProfileStatus,
  WORKER_PROFILE_BUNDLES,
  WORKER_PROFILE_MARKER,
  WORKER_PROFILE_PLUGIN,
  WORKER_PROFILE_PERSONA,
} from './profile.js';
export { DshAgentRuntime };

export const adapter: AgentAdapter = {
  kind: 'builtin:dsh',
  createRuntime(options) {
    return new DshAgentRuntime(options as DshAgentRuntimeOptions);
  },
};
