import { agentAdapterLabel } from './agent-labels';
import type { RuntimeInfo } from './types';

/**
 * Registered runtimes that can host an Assistant conversation, in selector
 * order: DSH first, then Codex, then any other runtime, with the simulated
 * runtime last. The server picks the same first entry when no Assistant
 * runtime is configured.
 */
export function conversationRuntimeChoices(runtimeList: RuntimeInfo[]): RuntimeInfo[] {
  return runtimeList
    .filter((runtime) => runtime.registered && runtime.capabilities?.conversation === true)
    .sort((a, b) => {
      const rank = (runtime: RuntimeInfo) =>
        runtime.id === 'dsh' ? 0 : runtime.id === 'codex' ? 1 : runtime.adapter === 'builtin:fake' ? 99 : 50;
      return rank(a) - rank(b) || a.id.localeCompare(b.id);
    });
}

export function conversationRuntimeLabel(runtime: RuntimeInfo): string {
  return runtime.displayName ?? agentAdapterLabel(runtime.adapter);
}
