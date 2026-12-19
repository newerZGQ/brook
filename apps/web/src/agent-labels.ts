/** Human-facing names for built-in agent adapters. */
export function agentAdapterLabel(adapter: string): string {
  switch (adapter) {
    case 'builtin:codex':
      return 'Codex';
    case 'builtin:dsh':
      return 'DeepSeek Harness';
    case 'builtin:fake':
      return 'Simulated agent';
    default:
      return adapter.replace(/^builtin:/, '');
  }
}

/** Human-facing name for a built-in runtime id when no runtime descriptor is loaded. */
export function agentRuntimeIdLabel(id: string): string {
  switch (id) {
    case 'codex':
      return 'Codex';
    case 'dsh':
      return 'DeepSeek Harness';
    case 'fake':
      return 'Simulated agent';
    default:
      return id;
  }
}
