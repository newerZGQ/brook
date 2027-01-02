import type {
  AgentQuestion,
  InboxFile,
  InboxItem,
  OwnerRequest,
  WorkflowAgent,
  AgentState,
  ProjectMeta,
  ProjectStatus,
  ProjectWorkflow,
} from '@brook/contracts';
import { deriveAttentionItems, selfOnlyGraph, type AttentionItem } from './attention.js';
import type { ProjectSnapshot } from './project-actor.js';
import type { WorkflowGraphInfo } from './workflow.js';

/**
 * Inbox ordering. Every attention kind is shown (the Inbox is the same item set
 * as external notifications); only the order is the Inbox's own.
 */
export const inboxKindOrder: Record<InboxItem['kind'], number> = {
  agent_question: 0,
  owner_action_required: 1,
  review_due: 2,
  gate_blocked: 3,
  draft_ready: 4,
  owner_work_required: 5,
  agent_failed: 6,
  waiting_for_worker: 7,
};

export function deriveProjectStatus(
  agents: Iterable<AgentState>,
  options: { paused?: boolean } = {},
): ProjectStatus {
  const list = [...agents];
  if (list.length === 0) return 'not_run';
  if (list.some((n) => n.status === 'failed')) return 'failed';
  if (list.every((n) => n.status === 'passed')) return 'passed';
  // A paused project reports paused even before its first agent has run.
  if (options.paused) return 'paused';
  if (list.every((n) => n.status === 'not_run')) return 'not_run';
  return 'running';
}

export type OwnerPendingKind =
  | 'submit_required'
  | 'review_due'
  | 'question_open'
  | 'waiting_for_worker'
  | 'agent_failed'
  | 'gate_blocked';

export interface OwnerPendingItem {
  kind: OwnerPendingKind;
  agent_id: string;
  agent_title: string;
  /** The agent revision required by brook_project_action for this agent. */
  agent_revision: number;
  question_id?: string;
  question_preview?: string;
  failure_reason?: string;
  waiting_reason?: string;
  blocked_reason?: string;
}

const ownerPendingOrder: Record<OwnerPendingKind, number> = {
  submit_required: 0,
  review_due: 1,
  question_open: 2,
  waiting_for_worker: 3,
  agent_failed: 4,
  gate_blocked: 5,
};

/**
 * Derive the items waiting for the owner from a project snapshot. Pure read:
 * it never changes state and does not replace the stored inbox.
 */
export function deriveOwnerPending(snapshot: ProjectSnapshot): OwnerPendingItem[] {
  const items: OwnerPendingItem[] = [];
  for (const def of snapshot.workflow.agents) {
    const agent = snapshot.agents[def.id];
    if (!agent) continue;
    const base = {
      agent_id: def.id,
      agent_title: def.title,
      agent_revision: agent.revision,
    };
    if (def.pass_method === 'owner_submit' && agent.phase === 'human_work') {
      items.push({ kind: 'submit_required', ...base });
    }
    if (def.pass_method === 'review' && agent.phase === 'awaiting_review') {
      items.push({ kind: 'review_due', ...base });
    }
    if (agent.phase === 'waiting_for_worker') {
      items.push({
        kind: 'waiting_for_worker',
        ...base,
        ...(agent.waiting_reason ? { waiting_reason: agent.waiting_reason } : {}),
      });
    }
    if (
      agent.status === 'running' &&
      agent.phase === 'awaiting_gate' &&
      agent.gate?.blocked_reason
    ) {
      items.push({
        kind: 'gate_blocked',
        ...base,
        blocked_reason: agent.gate.blocked_reason,
      });
    }
    if (agent.status === 'failed') {
      items.push({
        kind: 'agent_failed',
        ...base,
        ...(agent.failure_reason ? { failure_reason: agent.failure_reason } : {}),
      });
    }
    for (const question of snapshot.questions[def.id] ?? []) {
      if (question.status !== 'open') continue;
      items.push({
        kind: 'question_open',
        ...base,
        question_id: question.id,
        question_preview:
          question.question.length > 200
            ? `${question.question.slice(0, 199)}…`
            : question.question,
      });
    }
  }
  items.sort(
    (a, b) =>
      ownerPendingOrder[a.kind] - ownerPendingOrder[b.kind] ||
      a.agent_title.localeCompare(b.agent_title) ||
      (a.question_id ?? '').localeCompare(b.question_id ?? ''),
  );
  return items;
}

/**
 * Optional inputs that make the Inbox derivation as precise as the notification
 * one. Both derive from `deriveAttentionItems()`; supplying the project graph
 * and the pending-coordinator check keeps the two item sets identical when a
 * coordinator retry targets another agent.
 */
export interface InboxDerivationOptions {
  graph?: WorkflowGraphInfo;
  /** True while a coordinator job for this agent is queued or running. */
  isCoordinatorPending?: (agentId: string) => boolean;
  /** Open/closed owner action requests per agent (same source as notifications). */
  ownerRequests?: Map<string, OwnerRequest[]>;
}

export function buildInbox(
  project: ProjectMeta,
  workflow: ProjectWorkflow,
  agents: Map<string, AgentState>,
  now: string,
  questions?: Map<string, AgentQuestion[]>,
  options: InboxDerivationOptions = {},
): InboxFile {
  // The Inbox is a projection of the shared owner-attention derivation
  // (`packages/core/src/attention.ts`): an item that needs the owner is the
  // same item in the Inbox and in external notifications, in every kind. Only
  // the Inbox presentation is built here: its own fields (`questionId` /
  // `questionPreview` / `aiDraft`), its own `createdAt` (generation time except
  // questions) and its own ordering, and `inbox/v1` is unchanged.
  const snapshot = {
    project,
    workflow,
    agents: Object.fromEntries(agents),
    loops: [],
    comments: {},
    questions: Object.fromEntries(questions ?? new Map<string, AgentQuestion[]>()),
    ownerRequests: Object.fromEntries(options.ownerRequests ?? new Map<string, OwnerRequest[]>()),
    inbox: { schema: 'inbox/v1', generated_at: now, items: [] },
    status: 'running',
    corrupt: false,
  } as unknown as ProjectSnapshot;
  const items: InboxItem[] = [];
  const derived = deriveAttentionItems({
    projects: [
      {
        snapshot,
        graph: options.graph ?? selfOnlyGraph(workflow.agents.map((def) => def.id)),
        ...(options.isCoordinatorPending
          ? { isCoordinatorPending: options.isCoordinatorPending }
          : {}),
      },
    ],
    now,
  });
  for (const item of derived) {
    const projected = projectInboxItem(item, now);
    if (projected) items.push(projected);
  }
  items.sort(
    (a, b) =>
      inboxKindOrder[a.kind] - inboxKindOrder[b.kind] || a.agentTitle.localeCompare(b.agentTitle),
  );
  return { schema: 'inbox/v1', generated_at: now, items };
}

/**
 * One presentation step: an attention item as an `InboxItem`. Every attention
 * kind has an Inbox projection; the interactive fields the Inbox needs (a
 * question to answer, an AI draft flag) come from the same derived detail.
 */
function projectInboxItem(item: AttentionItem, now: string): InboxItem | null {
  const base = {
    projectId: item.projectId,
    projectName: item.projectName,
    agentId: item.agentId,
    agentTitle: item.agentTitle,
    // Inbox items are stamped with the generation time, except questions
    // and owner action requests which keep the time they were created.
    createdAt:
      item.kind === 'agent_question' || item.kind === 'owner_action_required'
        ? item.createdAt
        : now,
  };
  switch (item.detail.kind) {
    case 'agent_question':
      return {
        ...base,
        id: item.itemId,
        kind: 'agent_question',
        round: item.round,
        questionId: item.detail.questionId,
        questionPreview: item.detail.questionText,
      };
    case 'owner_action_required':
      return {
        ...base,
        id: item.itemId,
        kind: 'owner_action_required',
        round: item.round,
        title: item.detail.title,
        summary: item.detail.message,
        ...(item.detail.url ? { url: item.detail.url } : {}),
      };
    case 'review_due':
      return {
        ...base,
        id: item.itemId,
        kind: 'review_due',
        round: item.round,
        aiDraft: item.detail.aiDraft,
      };
    case 'draft_ready':
      return {
        ...base,
        id: item.itemId,
        kind: 'draft_ready',
        round: item.round,
        aiDraft: true,
      };
    case 'owner_work_required':
      return {
        ...base,
        id: item.itemId,
        kind: 'owner_work_required',
        round: item.round,
      };
    case 'gate_blocked':
      return { ...base, id: item.itemId, kind: 'gate_blocked', round: item.round };
    case 'agent_failed':
      return { ...base, id: item.itemId, kind: 'agent_failed', round: item.round };
    case 'waiting_for_worker':
      return { ...base, id: item.itemId, kind: 'waiting_for_worker', round: item.round };
    default:
      return null;
  }
}

const decisionLabels: Record<string, string> = {
  approve: 'Approved',
  reject: 'Rejected',
};

export function buildRecord(
  project: ProjectMeta,
  def: WorkflowAgent,
  agent: AgentState,
): string {
  const decision = agent.last_decision;
  const lines: string[] = [];
  lines.push(`# Review record — ${def.title}`);
  lines.push('');
  if (!decision) {
    lines.push('No review decision has been recorded for this agent yet.');
    return `${lines.join('\n')}\n`;
  }
  lines.push(`- Project: ${project.name} (\`${project.id}\`)`);
  lines.push(`- Agent: ${def.title} (\`${def.id}\`)`);
  lines.push(`- Round: ${decision.round}`);
  lines.push(`- Decision: ${decisionLabels[decision.decision] ?? decision.decision}`);
  lines.push(`- At: ${decision.at}`);
  lines.push(`- By: ${decision.by}`);
  lines.push('');
  if (decision.comment?.trim()) {
    lines.push('## Comment');
    lines.push('');
    lines.push(decision.comment.trim());
    lines.push('');
  }
  if (decision.references.length > 0) {
    lines.push('## Content at decision time');
    lines.push('');
    lines.push('| Path | Bytes | SHA-256 |');
    lines.push('|---|---:|---|');
    for (const ref of decision.references) {
      lines.push(`| \`${ref.path}\` | ${ref.bytes} | \`${ref.sha256}\` |`);
    }
    lines.push('');
  }
  if (decision.open_comments.length > 0) {
    lines.push('## Open comments at decision time');
    lines.push('');
    for (const comment of decision.open_comments) {
      lines.push(`- ${comment}`);
    }
    lines.push('');
  }
  lines.push('---');
  lines.push('');
  lines.push(
    'This file is generated by the system and is overwritten on the next review decision. It does not keep version history.',
  );
  return `${lines.join('\n')}\n`;
}

export function agentStatusSummary(agents: Map<string, AgentState>): {
  running: string[];
  failed: string[];
} {
  const running: string[] = [];
  const failed: string[] = [];
  for (const [id, agent] of agents) {
    if (agent.status === 'running') running.push(id);
    if (agent.status === 'failed') failed.push(id);
  }
  return { running, failed };
}
