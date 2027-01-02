import type { InboxItem } from '@brook/contracts';

/** Human-facing labels for every inbox item kind (shared by Inbox and Board). */
export const kindLabels: Record<InboxItem['kind'], string> = {
  review_due: 'Review due',
  agent_question: 'Agent question',
  owner_action_required: 'Action needed',
  draft_ready: 'AI draft ready',
  owner_work_required: 'Your work needed',
  agent_failed: 'Agent failed',
  gate_blocked: 'Gate waiting for owner',
  waiting_for_worker: 'Waiting for worker',
};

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
