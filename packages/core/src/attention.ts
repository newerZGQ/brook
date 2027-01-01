import type {
  AgentState,
  FailureReason,
  GateBlockedReason,
  NotificationKind,
  ProjectWorkflow,
  WaitingReason,
  WorkflowAgent,
} from '@brook/contracts';
import type { ProjectSnapshot } from './project-actor.js';
import type { WorkflowGraphInfo } from './workflow.js';
import type { LoopSegmentRuntime } from './loops.js';
import { coordinatorCanStartAttempt, coordinatorRetryBlockedBy } from './coordinator.js';
import { isHumanLocked } from './state-machine.js';
import { hasAutomatedWorker } from './worker.js';

/**
 * `agent_question`, `review_due`, `draft_ready`, `agent_failed`,
 * `waiting_for_worker` and `gate_blocked` all come from one derivation
 * (`deriveAttentionItems`) — the *owner attention* dimension. Inbox
 * (`buildInbox`) and external notifications are two presentations of it:
 * - Inbox projects the same items into `InboxItem`s (its own kind order, its
 *   own fields and its own interactive abilities such as answering a question).
 * - Notifications apply the delivery policy (`deriveAttention`) and render a
 *   text-only, richer message.
 * `waiting_for_worker` has no Inbox projection (Inbox shows the existing kinds
 * only); `gate_blocked` has no interactive Inbox ability but is an attention
 * item in both presentations.
 */
export type AttentionItemKind = NotificationKind;

export type AttentionDetail =
  | { kind: 'agent_question'; questionId: string; questionText: string }
  | { kind: 'review_due'; aiDraft: boolean }
  | { kind: 'draft_ready' }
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
  /** Display only; never part of the dedupe key. */
  createdAt: string;
  /**
   * Delivery-policy facts. They describe the same item for every
   * presentation; only the notification policy reads them (Inbox ignores
   * them, so its abilities and content are unaffected).
   */
  paused: boolean;
  /** `agent_failed` only: the owner caused this failure (reject/stop/...). */
  humanLocked: boolean;
  /** `agent_failed` only: the coordinator may still recover automatically. */
  coordinatorAutoRecoveryPending: boolean;
}

export interface AttentionProjectInput {
  snapshot: ProjectSnapshot;
  /**
   * Workflow graph of the project. When omitted only agent-local signals are
   * available (used by the Inbox projection, which never reads the flags).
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
  review_due: 1,
  draft_ready: 2,
  gate_blocked: 3,
  agent_failed: 4,
  waiting_for_worker: 5,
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
 * True = the coordinator may still recover this failure automatically, so an
 * `agent_failed` notification must wait.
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
 * currently needs the owner, across all kinds, with the delivery-policy facts
 * attached. Pure: it only reads the passed snapshot copies and callbacks — no
 * disk I/O, no state changes, no project events.
 */
export function deriveAttentionItems(input: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const project of input.projects) {
    const { snapshot } = project;
    if (snapshot.corrupt) continue;
    const graph = project.graph ?? selfOnlyGraph(snapshot.workflow.agents.map((def) => def.id));
    const isCoordinatorPending = project.isCoordinatorPending ?? (() => false);
    const paused = Boolean(snapshot.project.paused_at);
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
        paused,
      };
      if (agent.status === 'failed') {
        items.push({
          ...base,
          itemId: `${projectId}:${def.id}:failed:${agent.round}`,
          kind: 'agent_failed',
          round: agent.round,
          detail: { kind: 'agent_failed', failureReason: agent.failure_reason ?? null },
          createdAt: agent.updated_at,
          humanLocked: isHumanLocked(agent),
          coordinatorAutoRecoveryPending: coordinatorAutoRecoveryPending({
            projectId,
            workflow,
            def,
            agent,
            agents,
            loops,
            graph,
            isCoordinatorPending,
          }),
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
          humanLocked: false,
          coordinatorAutoRecoveryPending: false,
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
          humanLocked: false,
          coordinatorAutoRecoveryPending: false,
        });
      }
      if (def.pass_method === 'review' && agent.phase === 'awaiting_review') {
        items.push({
          ...base,
          itemId: `${projectId}:${def.id}:review:${agent.round}`,
          kind: 'review_due',
          round: agent.round,
          detail: {
            kind: 'review_due',
            aiDraft: hasAutomatedWorker(def) && agent.ai.completed_round === agent.round,
          },
          createdAt: agent.updated_at,
          humanLocked: false,
          coordinatorAutoRecoveryPending: false,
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
          itemId: `${projectId}:${def.id}:draft:${agent.round}`,
          kind: 'draft_ready',
          round: agent.round,
          detail: { kind: 'draft_ready' },
          createdAt: agent.updated_at,
          humanLocked: false,
          coordinatorAutoRecoveryPending: false,
        });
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
          humanLocked: false,
          coordinatorAutoRecoveryPending: false,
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

/**
 * The notification presentation of the same dimension: `deriveAttentionItems`
 * minus the delivery policy.
 *
 * Policy (no presentation-specific facts leak into the derivation):
 * - a paused project produces no new notifications;
 * - `agent_failed` waits while the coordinator may still recover, and never
 *   fires for owner-caused failures (`humanLocked`);
 * - every other kind is deliverable as-is (`gate_blocked` included).
 */
export function deriveAttention(input: AttentionInput): AttentionItem[] {
  return deriveAttentionItems(input).filter((item) => {
    if (item.paused) return false;
    if (item.kind !== 'agent_failed') return true;
    return !item.humanLocked && !item.coordinatorAutoRecoveryPending;
  });
}
