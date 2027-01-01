import type {
  EventType,
  FailureReason,
  GateBlockedReason,
  WorkflowAgent,
  AgentPhase,
  AgentState,
  WaitingReason,
  ProjectWorkflow,
} from '@brook/contracts';
import type { WorkflowGraphInfo } from './workflow.js';
import { segmentOfAgent } from './workflow.js';
import { gateForAgent, gateMaxReturns, gateReturnsForAgent } from './coordinator.js';
import { hasAutomatedWorker } from './worker.js';
import type { LoopSegmentRuntime } from './loops.js';

export interface WorkspaceProbe {
  inputsSatisfied(agent: WorkflowAgent): boolean;
  parametersSatisfied(agent: WorkflowAgent): boolean;
}

export interface EngineContext {
  workflow: ProjectWorkflow;
  graph: WorkflowGraphInfo;
  agents: Map<string, AgentState>;
  loops: Map<string, LoopSegmentRuntime>;
  probe: WorkspaceProbe;
  now: () => string;
  /** Whether a worker can accept an attempt for the named target. */
  workerAvailable?: (worker: string) => boolean;
  emit: (
    type: EventType,
    agentId?: string,
    data?: Record<string, unknown>,
    round?: number,
  ) => void;
}

export type RoundReason = 'start' | 'upstream' | 'retry' | 'coordinator' | 'loop';

export interface NewRoundOptions {
  reason: RoundReason;
}

export function agentDef(ctx: EngineContext, agentId: string): WorkflowAgent {
  const def = ctx.workflow.agents.find((n) => n.id === agentId);
  if (!def) throw new Error(`agent definition not found: ${agentId}`);
  return def;
}

function loopForAgent(ctx: EngineContext, agentId: string): LoopSegmentRuntime | undefined {
  return ctx.loops.get(segmentOfAgent(agentDef(ctx, agentId)));
}

/**
 * Start the workflow loop the first time one of its agents runs. Iteration 1
 * begins lazily so a downstream segment does not look started before its
 * handoff is released.
 */
function ensureLoopStarted(ctx: EngineContext, agentId: string): void {
  const loop = loopForAgent(ctx, agentId);
  if (!loop) return;
  if (loop.status !== 'not_run' && loop.iteration > 0) return;
  loop.status = 'running';
  loop.iteration = 1;
  loop.failure_reason = null;
  loop.updated_at = ctx.now();
  if (loop.count > 1) {
    ctx.emit('loop.iteration.started', undefined, {
      segment: loop.segment,
      iteration: loop.iteration,
      count: loop.count,
    });
  }
}

export function allPredsPassed(ctx: EngineContext, agentId: string): boolean {
  const preds = ctx.graph.preds.get(agentId) ?? [];
  const targetSegment = segmentOfAgent(agentDef(ctx, agentId));
  return preds.every((pred) => {
    const predSegment = segmentOfAgent(agentDef(ctx, pred));
    if (predSegment !== targetSegment) {
      // Cross-workflow handoffs are released only after the source workflow's
      // final iteration has passed.
      return ctx.loops.get(predSegment)?.status === 'passed';
    }
    return ctx.agents.get(pred)?.status === 'passed';
  });
}

export function isHumanLocked(agent: AgentState): boolean {
  return (
    agent.status === 'failed' &&
    (agent.failure_reason === 'rejected' ||
      agent.failure_reason === 'aborted_by_owner' ||
      agent.failure_reason === 'dispatch_cancelled' ||
      agent.failure_reason === 'loop_stopped')
  );
}

export function setAgentPhase(
  ctx: EngineContext,
  agent: AgentState,
  phase: AgentPhase | null,
  waitingReason: WaitingReason | null = null,
): void {
  const from = agent.phase ?? null;
  const fromWaiting = agent.waiting_reason ?? null;
  agent.phase = phase;
  agent.waiting_reason = phase ? waitingReason : null;
  if (from !== phase || fromWaiting !== (phase ? waitingReason : null)) {
    ctx.emit(
      'agent.phase_changed',
      agent.agent_id,
      {
        from,
        to: phase,
        waiting_reason: phase ? waitingReason : null,
      },
      agent.round,
    );
  }
}

export function failAgent(ctx: EngineContext, agent: AgentState, reason: FailureReason): void {
  agent.status = 'failed';
  agent.phase = null;
  agent.waiting_reason = null;
  agent.failure_reason = reason;
  delete agent.gate;
  agent.updated_at = ctx.now();
  ctx.emit('agent.failed', agent.agent_id, { reason }, agent.round);
}

/**
 * Enter the coordinator gate after an automated agent completes. Idempotent:
 * re-entering while already `awaiting_gate` never emits a second request.
 */
export function enterGate(
  ctx: EngineContext,
  agent: AgentState,
  maxReturns: number,
  extra?: Record<string, unknown>,
): void {
  if (agent.phase === 'awaiting_gate') return;
  const loop = loopForAgent(ctx, agent.agent_id);
  agent.gate = {
    role: null,
    peer_agent_id: null,
    returns: gateReturnsForAgent(loop, agent.agent_id),
    max_returns: maxReturns,
    blocked_reason: null,
  };
  agent.updated_at = ctx.now();
  setAgentPhase(ctx, agent, 'awaiting_gate', null);
  ctx.emit(
    'agent.gate.requested',
    agent.agent_id,
    {
      returns: agent.gate.returns,
      max_returns: maxReturns,
      ...extra,
    },
    agent.round,
  );
}

/**
 * Stop the gate and wait for the owner. The agent stays `running` with
 * `phase: awaiting_gate`; it must never be failed here (a failure would trigger
 * the failure-path coordinator and bypass the owner's decision).
 */
export function blockGate(
  ctx: EngineContext,
  agent: AgentState,
  reason: GateBlockedReason,
  extra?: Record<string, unknown>,
): void {
  if (agent.status !== 'running' || agent.phase !== 'awaiting_gate') return;
  const loop = loopForAgent(ctx, agent.agent_id);
  const current = agent.gate;
  const returns = current?.returns ?? gateReturnsForAgent(loop, agent.agent_id);
  const maxReturns = current?.max_returns ?? null;
  agent.gate = {
    role: current?.role ?? null,
    peer_agent_id: current?.peer_agent_id ?? null,
    returns: current?.returns ?? returns,
    max_returns: maxReturns,
    blocked_reason: reason,
  };
  agent.updated_at = ctx.now();
  ctx.emit(
    'agent.gate.blocked',
    agent.agent_id,
    {
      blocked_reason: reason,
      returns,
      max_returns: maxReturns,
      ...extra,
    },
    agent.round,
  );
}

/**
 * Start a new round for an agent. Rounds are an execution counter only; there is
 * no round limit and no automatic attempt retry.
 */
export function beginNewRound(
  ctx: EngineContext,
  agent: AgentState,
  options: NewRoundOptions,
): boolean {
  ensureLoopStarted(ctx, agent.agent_id);
  const fromStatus = agent.status;
  agent.status = 'running';
  agent.round = agent.round + 1;
  agent.phase = null;
  agent.waiting_reason = null;
  agent.failure_reason = null;
  agent.ai = { attempt: 0, completed_round: 0, active_attempt_id: null };
  agent.paused = null;
  agent.resume_session_ref = null;
  agent.updated_at = ctx.now();
  ctx.emit(
    'agent.started',
    agent.agent_id,
    { round: agent.round, reason: options.reason, fromStatus },
    agent.round,
  );
  return true;
}

/**
 * Pick the phase for an active (ungated, running) agent and start AI work by
 * leaving it in `ai_drafting` for the scheduler.
 */
export function activateAgent(ctx: EngineContext, agent: AgentState): void {
  if (agent.status !== 'running') return;
  const def = agentDef(ctx, agent.agent_id);
  const targetWorker = def.worker ?? 'local';
  if (!ctx.probe.parametersSatisfied(def)) {
    failAgent(ctx, agent, 'missing_inputs');
    return;
  }
  if (
    (targetWorker === 'local' || !hasAutomatedWorker(def)) &&
    !ctx.probe.inputsSatisfied(def)
  ) {
    failAgent(ctx, agent, 'missing_inputs');
    return;
  }
  const workerDone = hasAutomatedWorker(def) && agent.ai.completed_round === agent.round;
  if (hasAutomatedWorker(def) && !workerDone) {
    if (targetWorker !== 'local' && ctx.workerAvailable && !ctx.workerAvailable(targetWorker)) {
      setAgentPhase(ctx, agent, 'waiting_for_worker', 'worker_unavailable');
      return;
    }
    setAgentPhase(ctx, agent, 'ai_drafting', null);
    return;
  }
  if (def.pass_method === 'ai_ready') {
    const gate = gateForAgent(ctx.workflow, def);
    if (gate?.enabled && hasAutomatedWorker(def)) {
      enterGate(
        ctx,
        agent,
        gateMaxReturns(
          gate.coordinator,
          agent.agent_id,
          loopForAgent(ctx, agent.agent_id),
        ),
      );
    } else {
      passAgent(ctx, agent, 'ai_ready');
    }
    return;
  }
  if (def.pass_method === 'owner_submit') {
    setAgentPhase(ctx, agent, 'human_work', null);
    return;
  }
  setAgentPhase(ctx, agent, 'awaiting_review', null);
}

export function passAgent(
  ctx: EngineContext,
  agent: AgentState,
  by: 'owner' | 'ai_ready' | 'owner_submit' | 'gate',
  extra?: Record<string, unknown>,
): void {
  agent.status = 'passed';
  agent.phase = null;
  agent.waiting_reason = null;
  agent.failure_reason = null;
  agent.retry_note = null;
  delete agent.gate;
  agent.coordinator.calls = 0;
  agent.coordinator.tokens = 0;
  agent.coordinator.last_error = null;
  agent.updated_at = ctx.now();
  ctx.emit('agent.passed', agent.agent_id, { by, ...extra }, agent.round);
  onAgentPassed(ctx, agent.agent_id);
}

/** Propagate after an agent becomes passed: activate newly eligible agents. */
export function onAgentPassed(ctx: EngineContext, _passedAgentId: string): void {
  propagateReadyAgents(ctx);
}

function loopAllowsActivation(ctx: EngineContext, agentId: string): boolean {
  const loop = loopForAgent(ctx, agentId);
  return !loop || (loop.status !== 'failed' && loop.status !== 'passed');
}

/** Activate every not_run agent whose predecessors are satisfied. */
export function propagateReadyAgents(ctx: EngineContext): void {
  for (const id of ctx.graph.topo) {
    const agent = ctx.agents.get(id);
    if (!agent) continue;
    const preds = ctx.graph.preds.get(id) ?? [];
    if (preds.length === 0) continue; // entry agents only start via Start or Retry
    if (!allPredsPassed(ctx, id)) continue;
    if (agent.status === 'not_run' && loopAllowsActivation(ctx, id)) {
      beginNewRound(ctx, agent, { reason: 'upstream' });
      activateAgent(ctx, agent);
    }
  }
}

export function startProjectAgents(ctx: EngineContext): void {
  for (const id of ctx.graph.entryIds) {
    const agent = ctx.agents.get(id);
    if (!agent || agent.status !== 'not_run') continue;
    if (!loopAllowsActivation(ctx, id)) continue;
    beginNewRound(ctx, agent, { reason: 'start' });
    activateAgent(ctx, agent);
  }
}

export interface RetryOptions {
  by: 'owner' | 'coordinator';
  /** Optional note passed only to the target agent's next attempt. */
  note?: string;
  /** Owner retries reset the per-agent coordinator budgets of affected agents. */
  resetCoordinatorBudget: boolean;
  /** Gate send-back: marks the requester and target with their gate roles. */
  gateReturn?: { requesterId: string; returns: number; maxReturns: number };
}

/**
 * The single retry operation: reset the target and every already-run reachable
 * descendant to not_run and let normal dependency gating re-execute them.
 */
export function applyRetry(
  ctx: EngineContext,
  targetId: string,
  options: RetryOptions,
): string[] {
  const target = ctx.agents.get(targetId);
  if (!target) throw new Error(`agent not found: ${targetId}`);
  const reachable = ctx.graph.downstream.get(targetId) ?? [targetId];
  const affected: string[] = [];
  for (const id of reachable) {
    const agent = ctx.agents.get(id);
    if (!agent) continue;
    if (agent.status === 'not_run') {
      agent.retry_note = null;
      agent.coordinator.active_attempt_id = null;
      delete agent.gate;
      if (options.resetCoordinatorBudget) {
        agent.coordinator.calls = 0;
        agent.coordinator.tokens = 0;
        agent.coordinator.last_error = null;
      }
      continue;
    }
    const fromStatus = agent.status;
    const fromRound = agent.round;
    agent.status = 'not_run';
    agent.phase = null;
    agent.waiting_reason = null;
    agent.failure_reason = null;
    agent.retry_note = null;
    agent.ai = { attempt: 0, completed_round: 0, active_attempt_id: null };
    agent.paused = null;
    agent.resume_session_ref = null;
    agent.coordinator.active_attempt_id = null;
    if (options.gateReturn) {
      if (id === targetId) {
        agent.gate = {
          role: 'target',
          peer_agent_id: options.gateReturn.requesterId,
          returns: options.gateReturn.returns,
          max_returns: options.gateReturn.maxReturns,
          blocked_reason: null,
        };
      } else if (id === options.gateReturn.requesterId) {
        agent.gate = {
          role: 'requester',
          peer_agent_id: targetId,
          returns: options.gateReturn.returns,
          max_returns: options.gateReturn.maxReturns,
          blocked_reason: null,
        };
      } else {
        delete agent.gate;
      }
    } else {
      delete agent.gate;
    }
    if (options.resetCoordinatorBudget) {
      agent.coordinator.calls = 0;
      agent.coordinator.tokens = 0;
      agent.coordinator.last_error = null;
    }
    agent.updated_at = ctx.now();
    ctx.emit(
      'agent.retried',
      agent.agent_id,
      {
        by: options.by,
        targetAgentId: targetId,
        role: agent.agent_id === targetId ? 'target' : 'downstream',
        fromStatus,
        fromRound,
      },
      agent.round,
    );
    affected.push(agent.agent_id);
  }
  if (options.by === 'owner' && options.resetCoordinatorBudget) {
    const segments = new Set([segmentOfAgent(agentDef(ctx, targetId))]);
    for (const id of affected) segments.add(segmentOfAgent(agentDef(ctx, id)));
    for (const segment of segments) {
      const loop = ctx.loops.get(segment);
      if (!loop) continue;
      if (loop.status === 'passed' || loop.status === 'failed') {
        loop.status = 'running';
        loop.failure_reason = null;
        loop.updated_at = ctx.now();
      }
      loop.coordinator_calls = 0;
      loop.coordinator_tokens = 0;
    }
  }
  if (options.note && options.note.trim()) {
    target.retry_note = options.note.trim();
  }
  if (allPredsPassed(ctx, targetId)) {
    beginNewRound(ctx, target, {
      reason: options.by === 'owner' ? 'retry' : 'coordinator',
    });
    activateAgent(ctx, target);
  }
  return affected;
}

function resetAgentForLoopIteration(ctx: EngineContext, agent: AgentState): void {
  agent.status = 'not_run';
  agent.phase = null;
  agent.waiting_reason = null;
  agent.failure_reason = null;
  agent.retry_note = null;
  agent.ai = { attempt: 0, completed_round: 0, active_attempt_id: null };
  agent.paused = null;
  agent.resume_session_ref = null;
  agent.coordinator.calls = 0;
  agent.coordinator.tokens = 0;
  agent.coordinator.active_attempt_id = null;
  agent.coordinator.last_error = null;
  delete agent.gate;
  agent.updated_at = ctx.now();
}

function startSegmentEntries(ctx: EngineContext, segment: string): void {
  const loop = ctx.loops.get(segment);
  if (!loop || loop.status !== 'running') return;
  for (const id of ctx.graph.topo) {
    const def = agentDef(ctx, id);
    if (segmentOfAgent(def) !== segment) continue;
    const agent = ctx.agents.get(id);
    if (!agent || agent.status !== 'not_run') continue;
    if (!allPredsPassed(ctx, id)) continue;
    beginNewRound(ctx, agent, { reason: 'loop' });
    activateAgent(ctx, agent);
  }
}

/**
 * Advance completed workflow loops. This runs after a command's state changes
 * have been applied, so a loop iteration that completes synchronously (for
 * example an owner_submit or ai_ready-only workflow) can settle without
 * re-entering passAgent.
 */
export function advanceLoops(ctx: EngineContext): void {
  let guard = 0;
  for (;;) {
    let progressed = false;
    guard += 1;
    if (guard > 1_000_000) {
      throw new Error('workflow loop advancement exceeded its safety limit');
    }
    for (const loop of ctx.loops.values()) {
      if (loop.status !== 'running') continue;
      const defs = ctx.workflow.agents.filter(
        (def) => segmentOfAgent(def) === loop.segment,
      );
      if (defs.length === 0) continue;
      if (!defs.every((def) => ctx.agents.get(def.id)?.status === 'passed')) continue;

      const emitLoopEvents = loop.count > 1;
      if (emitLoopEvents) {
        ctx.emit('loop.iteration.completed', undefined, {
          segment: loop.segment,
          iteration: loop.iteration,
          count: loop.count,
        });
      }

      if (loop.iteration < loop.count) {
        for (const def of defs) {
          const agent = ctx.agents.get(def.id);
          if (agent) resetAgentForLoopIteration(ctx, agent);
        }
        loop.iteration += 1;
        loop.gate_returns = {};
        loop.gate_consultations = 0;
        loop.gate_return_bonus = {};
        loop.updated_at = ctx.now();
        if (emitLoopEvents) {
          ctx.emit('loop.iteration.started', undefined, {
            segment: loop.segment,
            iteration: loop.iteration,
            count: loop.count,
          });
        }
        startSegmentEntries(ctx, loop.segment);
      } else {
        loop.status = 'passed';
        loop.failure_reason = null;
        loop.updated_at = ctx.now();
        if (emitLoopEvents) {
          ctx.emit('loop.passed', undefined, {
            segment: loop.segment,
            iteration: loop.iteration,
            count: loop.count,
          });
        }
        // Release this segment's cross-workflow handoffs.
        propagateReadyAgents(ctx);
      }
      progressed = true;
    }
    if (!progressed) break;
  }
}
