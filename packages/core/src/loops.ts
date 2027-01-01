import type {
  LoopBudget,
  LoopSegmentState,
  LoopStateFile,
  AgentState,
  ProjectLoop,
  ProjectWorkflow,
} from '@brook/contracts';
import { segmentOfAgent } from './workflow.js';

/** Runtime loop state for one workflow segment, including its frozen config. */
export interface LoopSegmentRuntime extends LoopSegmentState {
  count: number;
  budget?: LoopBudget;
}

/** Segment keys in the order used by the frozen workflow. */
export function loopSegments(workflow: ProjectWorkflow): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const loop of workflow.loops ?? []) {
    if (seen.has(loop.segment)) continue;
    seen.add(loop.segment);
    ordered.push(loop.segment);
  }
  for (const agent of workflow.agents) {
    const segment = segmentOfAgent(agent);
    if (seen.has(segment)) continue;
    seen.add(segment);
    ordered.push(segment);
  }
  return ordered;
}

export function loopConfigForSegment(
  workflow: ProjectWorkflow,
  segment: string,
): ProjectLoop | undefined {
  return workflow.loops?.find((loop) => loop.segment === segment);
}

export function loopRuntimeForSegment(
  segment: string,
  config: ProjectLoop | undefined,
  now: string,
): LoopSegmentRuntime {
  return {
    segment,
    iteration: 0,
    status: 'not_run',
    failure_reason: null,
    coordinator_calls: 0,
    coordinator_tokens: 0,
    gate_returns: {},
    gate_consultations: 0,
    gate_return_bonus: {},
    updated_at: now,
    count: config?.count ?? 1,
    ...(config?.budget ? { budget: config.budget } : {}),
  };
}

/**
 * Derive sane loop state for projects created before loop state files existed.
 * Completed segments are already passed; a partially run segment is in its
 * first iteration.
 */
export function deriveLoopRuntime(
  workflow: ProjectWorkflow,
  agents: Map<string, AgentState>,
  segment: string,
  config: ProjectLoop | undefined,
  now: string,
): LoopSegmentRuntime {
  const runtime = loopRuntimeForSegment(segment, config, now);
  const states = workflow.agents
    .filter((def) => segmentOfAgent(def) === segment)
    .map((def) => agents.get(def.id))
    .filter((state): state is AgentState => Boolean(state));
  if (states.length === 0 || states.every((state) => state.status === 'not_run')) {
    return runtime;
  }
  if (states.every((state) => state.status === 'passed')) {
    runtime.status = 'passed';
    runtime.iteration = runtime.count;
    return runtime;
  }
  runtime.status = 'running';
  runtime.iteration = 1;
  return runtime;
}

/**
 * Fill missing loop config for legacy project workflows in memory. The frozen
 * workflow file itself is not rewritten, so its digest stays intact.
 */
export function normalizeProjectLoops(workflow: ProjectWorkflow): ProjectWorkflow {
  const segments = loopSegments(workflow);
  const loops: ProjectLoop[] = segments.map((segment) => {
    const existing = loopConfigForSegment(workflow, segment);
    return existing ?? { segment, count: 1 };
  });
  return { ...workflow, loops };
}

export function loopStateFile(
  workflow: ProjectWorkflow,
  loops: Map<string, LoopSegmentRuntime>,
  now: string,
): LoopStateFile {
  return {
    schema: 'loop-state/v1',
    segments: loopSegments(workflow).map((segment) => {
      const loop = loops.get(segment) ?? loopRuntimeForSegment(segment, undefined, now);
      return {
        segment: loop.segment,
        iteration: loop.iteration,
        status: loop.status,
        failure_reason: loop.failure_reason,
        coordinator_calls: loop.coordinator_calls,
        coordinator_tokens: loop.coordinator_tokens,
        gate_returns: loop.gate_returns,
        gate_consultations: loop.gate_consultations,
        gate_return_bonus: loop.gate_return_bonus,
        updated_at: loop.updated_at,
      };
    }),
  };
}
