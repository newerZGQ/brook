import {
  DEFAULT_AI_TIMEOUT_SECONDS,
  DEFAULT_COORDINATOR_MAX_CALLS,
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
