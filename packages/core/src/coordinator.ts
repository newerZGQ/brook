import {
  DEFAULT_AI_TIMEOUT_SECONDS,
  DEFAULT_COORDINATOR_MAX_CALLS,
  type NodeState,
  type ProjectCoordinator,
  type ProjectWorkflow,
  type WorkflowNode,
} from '@brook/contracts';
import type { WorkflowGraphInfo } from './workflow.js';
import { segmentOfNode } from './workflow.js';
import { isHumanLocked } from './state-machine.js';

export { segmentOfNode };

export function coordinatorForNode(
  workflow: ProjectWorkflow,
  def: Pick<WorkflowNode, 'source_segment'>,
): ProjectCoordinator | undefined {
  const segment = segmentOfNode(def);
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
 * A retry started by the coordinator must not re-execute a node that a human
 * explicitly rejected, stopped, or cancelled. Rerunning any ancestor would also
 * rerun that node, so the whole target subtree is checked.
 */
export function coordinatorRetryBlockedBy(
  graph: WorkflowGraphInfo,
  nodes: Map<string, NodeState>,
  targetNodeId: string,
): string | null {
  for (const id of graph.downstream.get(targetNodeId) ?? [targetNodeId]) {
    const node = nodes.get(id);
    if (node && isHumanLocked(node)) return id;
  }
  return null;
}
