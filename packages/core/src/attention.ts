import type {
  AgentState,
  FailureReason,
  GateBlockedReason,
  NotificationKind,
  ProjectWorkflow,
  WaitingReason,
  WorkflowAgent,
} from '@brook/contracts';
import { safeHttpUrl } from '@brook/contracts';
import type { ProjectSnapshot } from './project-actor.js';
import type { WorkflowGraphInfo } from './workflow.js';
import type { LoopSegmentRuntime } from './loops.js';
import { coordinatorCanStartAttempt, coordinatorRetryBlockedBy } from './coordinator.js';
import { hasAutomatedWorker } from './worker.js';

/**
 * The single *owner attention* dimension: every item that currently needs the
 * owner, derived once by `deriveAttentionItems()`. Inbox (`buildInbox`) and
 * external notifications are two presentations of **the same item set** — no
 * presentation filters items the other one keeps:
 * - Inbox projects each item into an `InboxItem` (its own kind order, its own
 *   fields and its own interactive abilities such as answering a question).
 * - Notifications render each item as a text-only, richer message.
 *
 * Whether an item belongs to the dimension is decided here and only here:
 * - `agent_failed` waits while the coordinator may still recover the failure
 *   automatically (it is not yet the owner's turn);
 * - everything else that needs the owner is an item, including failures the
 *   owner caused (the next move — Retry or Stop — is still the owner's), items
 *   of a paused project, and a node waiting for an available worker.
 */
export type AttentionItemKind = NotificationKind;

export type AttentionDetail =
  | { kind: 'agent_question'; questionId: string; questionText: string }
  | {
      kind: 'owner_action_required';
      requestId: string;
      title: string;
      message: string;
      url?: string;
    }
  | { kind: 'review_due'; aiDraft: boolean; automatedWorker: boolean }
  | { kind: 'draft_ready' }
  | { kind: 'owner_work_required' }
  | { kind: 'gate_blocked'; blockedReason: GateBlockedReason }
  | { kind: 'agent_failed'; failureReason: FailureReason | null }
  | { kind: 'waiting_for_worker'; waitingReason: WaitingReason | null };

export interface AttentionItem {
  /** Stable id; reuses the `buildInbox()` id rules (plus `waiting:round`). */
  itemId: string;
  kind: AttentionItemKind;
  projectId: string;
  projectName: string;
  agentId: string;
  agentTitle: string;
  round: number;
  detail: AttentionDetail;
  /**
   * Optional external http/https link the owner should open for this item
   * (generic across kinds; only ever a validated http/https URL).
   */
  url?: string;
  /** Display only; never part of the dedupe key. */
  createdAt: string;
}

export interface AttentionProjectInput {
  snapshot: ProjectSnapshot;
  /**
   * Workflow graph of the project. When omitted only agent-local signals are
   * available, so a coordinator retry that targets another agent cannot be
   * analyzed (`coordinatorAutoRecoveryPending`). Callers that have the graph
   * should always pass it.
   */
  graph?: WorkflowGraphInfo;
  /** True while a coordinator job for this agent is queued or running. */
  isCoordinatorPending?: (agentId: string) => boolean;
}

export interface AttentionInput {
  projects: AttentionProjectInput[];
  now: string;
}

/** Canonical order of the attention dimension (shared by both presentations). */
export const attentionKindOrder: Record<AttentionItemKind, number> = {
  agent_question: 0,
  owner_action_required: 1,
  review_due: 2,
  draft_ready: 3,
  owner_work_required: 4,
  gate_blocked: 5,
  agent_failed: 6,
  waiting_for_worker: 7,
};

export interface CoordinatorRecoveryContext {
  projectId: string;
  workflow: ProjectWorkflow;
  def: WorkflowAgent;
  agent: AgentState;
  agents: Map<string, AgentState>;
  loops: Map<string, LoopSegmentRuntime>;
  graph: WorkflowGraphInfo;
  isCoordinatorPending: (agentId: string) => boolean;
}

/**
 * True = the coordinator may still recover this failure automatically, so the
 * failure is not yet an owner-attention item (no Inbox item, no notification).
 *
 * This is the shared budget check (`coordinatorCanStartAttempt`) plus the
 * "已停" signals: an active or queued coordinator job, a `noop` decision, a
 * recorded coordinator error (which never enqueues another coordinator), a
 * blocked retry target, and a retry whose downstream is still progressing.
 */
export function coordinatorAutoRecoveryPending(ctx: CoordinatorRecoveryContext): boolean {
  const { workflow, def, agent, agents, loops, graph, isCoordinatorPending } = ctx;
  if (agent.coordinator.active_attempt_id != null) return true;
  if (isCoordinatorPending(agent.agent_id)) return true;
  const decision = agent.coordinator.last_decision ?? null;
  if (decision?.action === 'noop') return false;
  if (agent.coordinator.last_error != null) return false;
  if (coordinatorRetryBlockedBy(graph, agents, agent.agent_id) !== null) return false;
  if (!coordinatorCanStartAttempt({ workflow, def, agent, loops })) return false;
  if (decision?.action === 'retry') {
    return retryStillInProgress(graph, agents, decision.target_agent_id ?? '');
  }
  return true;
}

function retryStillInProgress(
  graph: WorkflowGraphInfo,
  agents: Map<string, AgentState>,
  targetAgentId: string,
): boolean {
  if (!targetAgentId) return false;
  for (const id of graph.downstream.get(targetAgentId) ?? [targetAgentId]) {
    const agent = agents.get(id);
    if (agent && (agent.status === 'running' || agent.status === 'not_run')) return true;
  }
  return false;
}

/**
 * Graph used when a caller has no analyzed graph at hand: every agent is only
 * connected to itself, so recovery analysis degrades to agent-local signals.
 */
export function selfOnlyGraph(agentIds: string[]): WorkflowGraphInfo {
  return {
    agentIds: [...agentIds],
    entryIds: [],
    terminalIds: [],
    preds: new Map(agentIds.map((id) => [id, []])),
    succs: new Map(agentIds.map((id) => [id, []])),
    downstream: new Map(agentIds.map((id) => [id, [id]])),
    ancestors: new Map(agentIds.map((id) => [id, [id]])),
    topo: [...agentIds],
  };
}

/**
 * The single derivation of the owner-attention dimension: every item that
 * currently needs the owner, across all kinds. Both presentations (Inbox and
 * external notifications) consume exactly this list — there is no
 * presentation-specific filtering. Pure: it only reads the passed snapshot
 * copies and callbacks — no disk I/O, no state changes, no project events.
 */
export function deriveAttentionItems(input: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const project of input.projects) {
    const { snapshot } = project;
    if (snapshot.corrupt) continue;
    const graph = project.graph ?? selfOnlyGraph(snapshot.workflow.agents.map((def) => def.id));
    const isCoordinatorPending = project.isCoordinatorPending ?? (() => false);
    const projectId = snapshot.project.id;
    const projectName = snapshot.project.name;
    const workflow = snapshot.workflow;
    const agents = new Map<string, AgentState>(Object.entries(snapshot.agents));
    const loops = new Map<string, LoopSegmentRuntime>(
      snapshot.loops.map((loop) => [loop.segment, loop]),
    );
    for (const def of workflow.agents) {
      const agent = agents.get(def.id);
      if (!agent) continue;
      const base = {
        projectId,
        projectName,
        agentId: def.id,
        agentTitle: def.title,
      };
      // Open owner action requests are owner attention regardless of the
      // requesting agent's status: the agent may have already passed (for
      // example "MR created, please review and merge") while the owner still
      // has to act outside the workflow.
      for (const request of snapshot.ownerRequests?.[def.id] ?? []) {
        if (request.status !== 'open') continue;
        const url = safeHttpUrl(request.url) ?? undefined;
        items.push({
          ...base,
          itemId: `${projectId}:${def.id}:action:${request.id}`,
          kind: 'owner_action_required',
          round: request.round,
          detail: {
            kind: 'owner_action_required',
            requestId: request.id,
            title: request.title,
            message: request.message,
            ...(url ? { url } : {}),
          },
          ...(url ? { url } : {}),
          createdAt: request.created_at,
        });
      }
      if (agent.status === 'failed') {
        // A failure the coordinator can still recover on its own is not yet
        // the owner's turn: no Inbox item and no notification until the
        // coordinator stops trying (budget, noop, error, blocked target).
        const autoRecoveryPending = coordinatorAutoRecoveryPending({
          projectId,
          workflow,
          def,
          agent,
          agents,
          loops,
          graph,
          isCoordinatorPending,
        });
        if (autoRecoveryPending) continue;
        items.push({
          ...base,
          itemId: `${projectId}:${def.id}:failed:${agent.round}`,
          kind: 'agent_failed',
          round: agent.round,
          detail: { kind: 'agent_failed', failureReason: agent.failure_reason ?? null },
          createdAt: agent.updated_at,
        });
        continue;
      }
      if (agent.status !== 'running') continue;
      for (const question of snapshot.questions[def.id] ?? []) {
        if (question.status !== 'open') continue;
        items.push({
          ...base,
          itemId: `${projectId}:${def.id}:question:${question.id}`,
          kind: 'agent_question',
          round: question.round,
          detail: {
            kind: 'agent_question',
            questionId: question.id,
            questionText: question.question,
          },
          createdAt: question.asked_at,
        });
      }
      if (agent.phase === 'awaiting_gate' && agent.gate?.blocked_reason) {
        items.push({
          ...base,
          itemId: `${projectId}:${def.id}:gate:${agent.round}`,
          kind: 'gate_blocked',
          round: agent.round,
          detail: { kind: 'gate_blocked', blockedReason: agent.gate.blocked_reason },
          createdAt: agent.updated_at,
        });
      }
      if (def.pass_method === 'review' && agent.phase === 'awaiting_review') {
        const automatedWorker = hasAutomatedWorker(def);
        items.push({
          ...base,
          itemId: `${projectId}:${def.id}:review:${agent.round}`,
          kind: 'review_due',
          round: agent.round,
          detail: {
            kind: 'review_due',
            aiDraft: automatedWorker && agent.ai.completed_round === agent.round,
            automatedWorker,
          },
          createdAt: agent.updated_at,
        });
      }
      // `human_work` is the "the owner must produce this round" phase. When an
      // automated worker already produced it the owner only has to check and
      // submit (`draft_ready`); without one the owner has to do the work itself
      // (`owner_work_required`). Both cases need the owner, so `human_work`
      // always yields exactly one item.
      if (def.pass_method === 'owner_submit' && agent.phase === 'human_work') {
        const draftReady =
          hasAutomatedWorker(def) && agent.ai.completed_round === agent.round;
        items.push(
          draftReady
            ? {
                ...base,
                itemId: `${projectId}:${def.id}:draft:${agent.round}`,
                kind: 'draft_ready',
                round: agent.round,
                detail: { kind: 'draft_ready' },
                createdAt: agent.updated_at,
              }
            : {
                ...base,
                itemId: `${projectId}:${def.id}:work:${agent.round}`,
                kind: 'owner_work_required',
                round: agent.round,
                detail: { kind: 'owner_work_required' },
                createdAt: agent.updated_at,
              },
        );
      }
      if (
        agent.phase === 'waiting_for_worker' &&
        agent.waiting_reason === 'worker_unavailable'
      ) {
        items.push({
          ...base,
          itemId: `${projectId}:${def.id}:waiting:${agent.round}`,
          kind: 'waiting_for_worker',
          round: agent.round,
          detail: { kind: 'waiting_for_worker', waitingReason: agent.waiting_reason },
          createdAt: agent.updated_at,
        });
      }
    }
  }
  // Insertion order is kept for ties, so a projection that re-sorts with its
  // own kind order reproduces the pre-existing Inbox ordering.
  items.sort(
    (a, b) =>
      attentionKindOrder[a.kind] - attentionKindOrder[b.kind] ||
      a.projectName.localeCompare(b.projectName) ||
      a.agentTitle.localeCompare(b.agentTitle),
  );
  return items;
}
