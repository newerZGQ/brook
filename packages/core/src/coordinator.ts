import {
  DEFAULT_AI_TIMEOUT_SECONDS,
  DEFAULT_COORDINATOR_MAX_CALLS,
  DEFAULT_GATE_MAX_RETURNS,
  type AgentState,
  type ProjectCoordinator,
  type ProjectWorkflow,
  type WorkflowAgent,
} from '@brook/contracts';
import type { WorkflowGraphInfo } from './workflow.js';
import { segmentOfAgent } from './workflow.js';
import { isHumanLocked } from './state-machine.js';
import type { LoopSegmentRuntime } from './loops.js';

export { segmentOfAgent };

export function coordinatorForAgent(
  workflow: ProjectWorkflow,
  def: Pick<WorkflowAgent, 'source_segment'>,
): ProjectCoordinator | undefined {
  const segment = segmentOfAgent(def);
  return workflow.coordinators.find((coordinator) => coordinator.segment === segment);
}

export function coordinatorMaxCalls(coordinator: ProjectCoordinator): number {
  return coordinator.budget?.max_calls ?? DEFAULT_COORDINATOR_MAX_CALLS;
}

export function coordinatorTokenLimit(coordinator: ProjectCoordinator): number | undefined {
  return coordinator.budget?.max_tokens;
}

/** The segment coordinator together with its gate settings, when one exists. */
export function gateForAgent(
  workflow: ProjectWorkflow,
  def: Pick<WorkflowAgent, 'source_segment'>,
): { enabled: boolean; coordinator: ProjectCoordinator } | undefined {
  const coordinator = coordinatorForAgent(workflow, def);
  if (!coordinator) return undefined;
  return { enabled: coordinator.gate?.enabled === true, coordinator };
}

/** Single source of truth for "is the coordinator gate active for this agent". */
export function gateEnabledForAgent(
  workflow: ProjectWorkflow,
  def: Pick<WorkflowAgent, 'source_segment'>,
): boolean {
  return gateForAgent(workflow, def)?.enabled === true;
}

/**
 * Per-triggering-agent coordinator gate return quota, sourced from the segment
 * loop state (`loops.yaml`). Keys are the ids of the agents that triggered a
 * return by asking the coordinator to send an upstream agent back.
 */
export interface GateReturnQuota {
  gate_returns?: Record<string, number>;
  gate_return_bonus?: Record<string, number>;
}

/** Accepted returns already used by one triggering agent in the current iteration. */
export function gateReturnsForAgent(
  loop: GateReturnQuota | undefined,
  agentId: string,
): number {
  return loop?.gate_returns?.[agentId] ?? 0;
}

/** Extra returns the owner granted to one triggering agent via `reopen-gate`. */
export function gateReturnBonusForAgent(
  loop: GateReturnQuota | undefined,
  agentId: string,
): number {
  return loop?.gate_return_bonus?.[agentId] ?? 0;
}

/**
 * Effective return limit for one triggering agent: the configured
 * `gate.max_returns` plus the reopen bonus granted to that same agent. Each
 * agent that triggers a return has its own independent quota.
 */
export function gateMaxReturns(
  coordinator: ProjectCoordinator,
  agentId: string,
  loop?: GateReturnQuota,
): number {
  return (
    (coordinator.gate?.max_returns ?? DEFAULT_GATE_MAX_RETURNS) +
    gateReturnBonusForAgent(loop, agentId)
  );
}

export function coordinatorTimeoutMs(coordinator: ProjectCoordinator): number {
  return (coordinator.timeout_seconds ?? DEFAULT_AI_TIMEOUT_SECONDS) * 1000;
}

/**
 * A retry started by the coordinator must not re-execute an agent that a human
 * explicitly rejected, stopped, or cancelled. Rerunning any ancestor would also
 * rerun that agent, so the whole target subtree is checked.
 */
export function coordinatorRetryBlockedBy(
  graph: WorkflowGraphInfo,
  agents: Map<string, AgentState>,
  targetAgentId: string,
): string | null {
  for (const id of graph.downstream.get(targetAgentId) ?? [targetAgentId]) {
    const agent = agents.get(id);
    if (agent && isHumanLocked(agent)) return id;
  }
  return null;
}

export interface CoordinatorStartInput {
  workflow: ProjectWorkflow;
  def: WorkflowAgent;
  agent: AgentState;
  loops: Map<string, LoopSegmentRuntime>;
}

/**
 * Budget check shared by `ProjectActor.enqueueCoordinatorIfEligible` and
 * `ProjectActor.prepareCoordinatorAttempt`: can one more coordinator attempt be
 * started for this failed agent? It does not look at active/queued attempts;
 * those stay in the actor / scheduler.
 */
export function coordinatorCanStartAttempt(input: CoordinatorStartInput): boolean {
  const { workflow, def, agent, loops } = input;
  if (agent.status !== 'failed') return false;
  const coordinator = coordinatorForAgent(workflow, def);
  if (!coordinator) return false;
  const loop = loops.get(segmentOfAgent(def));
  if (loop?.status === 'failed') return false;
  if (
    loop?.budget?.max_calls !== undefined &&
    loop.coordinator_calls >= loop.budget.max_calls
  ) {
    return false;
  }
  if (
    loop?.budget?.max_tokens !== undefined &&
    loop.coordinator_tokens >= loop.budget.max_tokens
  ) {
    return false;
  }
  if (agent.coordinator.calls >= coordinatorMaxCalls(coordinator)) return false;
  const tokenLimit = coordinatorTokenLimit(coordinator);
  if (tokenLimit !== undefined && agent.coordinator.tokens >= tokenLimit) return false;
  return true;
}
