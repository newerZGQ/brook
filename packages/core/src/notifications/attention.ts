import type {
  AgentState,
  FailureReason,
  NotificationKind,
  ProjectWorkflow,
  WaitingReason,
  WorkflowAgent,
} from '@brook/contracts';
import type { ProjectSnapshot } from '../project-actor.js';
import type { WorkflowGraphInfo } from '../workflow.js';
import type { LoopSegmentRuntime } from '../loops.js';
import { coordinatorCanStartAttempt, coordinatorRetryBlockedBy } from '../coordinator.js';
import { isHumanLocked } from '../state-machine.js';
import { hasAutomatedWorker } from '../worker.js';

export type AttentionDetail =
  | { kind: 'agent_question'; questionId: string; questionText: string }
  | { kind: 'review_due'; aiDraft: boolean }
  | { kind: 'draft_ready' }
  | { kind: 'agent_failed'; failureReason: FailureReason | null }
  | { kind: 'waiting_for_worker'; waitingReason: WaitingReason | null };

export interface AttentionItem {
  /** Stable id; reuses the `buildInbox()` id rules (plus `waiting:round`). */
  itemId: string;
  kind: NotificationKind;
  projectId: string;
  projectName: string;
  agentId: string;
  agentTitle: string;
  round: number;
  detail: AttentionDetail;
  /** Display only; never part of the dedupe key. */
  createdAt: string;
}

export interface AttentionProjectInput {
  snapshot: ProjectSnapshot;
  graph: WorkflowGraphInfo;
  /** True while a coordinator job for this agent is queued or running. */
  isCoordinatorPending: (agentId: string) => boolean;
}

export interface AttentionInput {
  projects: AttentionProjectInput[];
  now: string;
}

const attentionKindOrder: Record<NotificationKind, number> = {
  agent_question: 0,
  review_due: 1,
  draft_ready: 2,
  agent_failed: 3,
  waiting_for_worker: 4,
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
 * Pure derivation of the items that currently need the owner. It only reads the
 * passed snapshot copies and callbacks: no disk I/O, no state changes, no
 * project events. `buildInbox()` is not touched; its id rules are reused so
 * the two views agree.
 */
export function deriveAttention(input: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const project of input.projects) {
    const { snapshot, graph, isCoordinatorPending } = project;
    if (snapshot.corrupt) continue;
    // A paused project produces no new notifications.
    if (snapshot.project.paused_at) continue;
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
      if (agent.status === 'failed') {
        if (
          !isHumanLocked(agent) &&
          !coordinatorAutoRecoveryPending({
            projectId,
            workflow,
            def,
            agent,
            agents,
            loops,
            graph,
            isCoordinatorPending,
          })
        ) {
          items.push({
            ...base,
            itemId: `${projectId}:${def.id}:failed:${agent.round}`,
            kind: 'agent_failed',
            round: agent.round,
            detail: { kind: 'agent_failed', failureReason: agent.failure_reason ?? null },
            createdAt: agent.updated_at,
          });
        }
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
        });
      }
    }
  }
  items.sort(
    (a, b) =>
      attentionKindOrder[a.kind] - attentionKindOrder[b.kind] ||
      a.projectName.localeCompare(b.projectName) ||
      a.agentTitle.localeCompare(b.agentTitle) ||
      a.itemId.localeCompare(b.itemId),
  );
  return items;
}
