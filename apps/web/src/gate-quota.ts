import {
  DEFAULT_GATE_MAX_RETURNS,
  type LoopSegmentState,
  type ProjectCoordinator,
  type WorkflowAgent,
} from '@brook/contracts';

/** The automated worker shape needed by the gate display helpers. */
type GateWorkerShape = Pick<WorkflowAgent, 'ai' | 'script' | 'push' | 'pull'>;

/**
 * True when an agent has automated work to run before the gate. Mirrors
 * `hasAutomatedWorker()` in `packages/core/src/worker.ts` so the gate card
 * never lists an agent that can never enter the gate.
 */
export function hasAutomatedWorker(def: GateWorkerShape): boolean {
  return Boolean(def.ai || def.script || def.push || def.pull);
}

/**
 * Agents that can actually enter the coordinator gate in one segment. Keeps
 * the same condition as `packages/core/src/state-machine.ts` (`ai_ready` with
 * an automated worker); the gate itself is known to be enabled by the caller.
 */
export function gateAgentsForSegment(
  agents: ReadonlyArray<WorkflowAgent>,
  segment: string,
): WorkflowAgent[] {
  return agents.filter(
    (def) =>
      (def.source_segment ?? 'main') === segment &&
      def.pass_method === 'ai_ready' &&
      hasAutomatedWorker(def),
  );
}

/**
 * Effective return limit for one triggering agent: the configured
 * `gate.max_returns` plus that agent's own `gate_return_bonus`.
 * Keep in sync with `gateMaxReturns()` in `packages/core/src/coordinator.ts`.
 */
export function gateAgentMaxReturns(
  coordinator: Pick<ProjectCoordinator, 'gate'> | undefined,
  loop: Pick<LoopSegmentState, 'gate_return_bonus'> | undefined,
  agentId: string,
): number {
  return (
    (coordinator?.gate?.max_returns ?? DEFAULT_GATE_MAX_RETURNS) +
    (loop?.gate_return_bonus?.[agentId] ?? 0)
  );
}

/**
 * Card text listing the per-agent return quota of a segment, e.g.
 * `Code Reviewer 1 / 1 · Code Implementer 0 / 1`. Each agent that triggers a
 * return has its own `gate_returns` counter and its own limit.
 */
export function gateQuotaSummary(
  loop: Pick<LoopSegmentState, 'gate_returns' | 'gate_return_bonus'> | undefined,
  coordinator: Pick<ProjectCoordinator, 'gate'> | undefined,
  agents: ReadonlyArray<Pick<WorkflowAgent, 'id' | 'title'>>,
): string {
  return agents
    .map((def) => {
      const used = loop?.gate_returns?.[def.id] ?? 0;
      const max = gateAgentMaxReturns(coordinator, loop, def.id);
      return `${def.title} ${used} / ${max}`;
    })
    .join(' · ');
}
