import type {
  AgentQuestion,
  InboxFile,
  InboxItem,
  WorkflowAgent,
  AgentState,
  ProjectMeta,
  ProjectStatus,
  ProjectWorkflow,
} from '@brook/contracts';
import { hasAutomatedWorker } from './worker.js';
import type { ProjectSnapshot } from './project-actor.js';

export const inboxKindOrder: Record<InboxItem['kind'], number> = {
  agent_question: 0,
  review_due: 1,
  gate_blocked: 2,
  draft_ready: 3,
  agent_failed: 4,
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

export function buildInbox(
  project: ProjectMeta,
  workflow: ProjectWorkflow,
  agents: Map<string, AgentState>,
  now: string,
  questions?: Map<string, AgentQuestion[]>,
): InboxFile {
  const items: InboxItem[] = [];
  for (const def of workflow.agents) {
    const agent = agents.get(def.id);
    if (!agent) continue;
    const base = {
      projectId: project.id,
      projectName: project.name,
      agentId: def.id,
      agentTitle: def.title,
      createdAt: now,
    };
    if (agent.status === 'failed') {
      items.push({
        ...base,
        id: `${project.id}:${def.id}:failed:${agent.round}`,
        kind: 'agent_failed',
        round: agent.round,
      });
      continue;
    }
    if (agent.status !== 'running') continue;
    if (agent.phase === 'awaiting_gate' && agent.gate?.blocked_reason) {
      items.push({
        ...base,
        id: `${project.id}:${def.id}:gate:${agent.round}`,
        kind: 'gate_blocked',
        round: agent.round,
      });
    }
    for (const question of questions?.get(def.id) ?? []) {
      if (question.status !== 'open') continue;
      items.push({
        ...base,
        id: `${project.id}:${def.id}:question:${question.id}`,
        kind: 'agent_question',
        round: question.round,
        questionId: question.id,
        questionPreview: question.question,
        createdAt: question.asked_at,
      });
    }
    if (def.pass_method === 'review' && agent.phase === 'awaiting_review') {
      items.push({
        ...base,
        id: `${project.id}:${def.id}:review:${agent.round}`,
        kind: 'review_due',
        round: agent.round,
        aiDraft: hasAutomatedWorker(def) && agent.ai.completed_round === agent.round,
      });
    }
    if (
      def.pass_method === 'owner_submit' &&
      agent.phase === 'human_work' &&
      hasAutomatedWorker(def) &&
      agent.ai.completed_round === agent.round
    ) {
      items.push({
        ...base,
        id: `${project.id}:${def.id}:draft:${agent.round}`,
        kind: 'draft_ready',
        round: agent.round,
        aiDraft: true,
      });
    }
  }
  items.sort(
    (a, b) =>
      inboxKindOrder[a.kind] - inboxKindOrder[b.kind] || a.agentTitle.localeCompare(b.agentTitle),
  );
  return { schema: 'inbox/v1', generated_at: now, items };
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
