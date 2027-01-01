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

/** Effective return limit: the configured limit plus owner-granted reopen bonus. */
export function gateMaxReturns(
  coordinator: ProjectCoordinator,
  loop?: { return_bonus?: number },
): number {
  return (
    (coordinator.gate?.max_returns ?? DEFAULT_GATE_MAX_RETURNS) + (loop?.return_bonus ?? 0)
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
