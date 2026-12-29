import type {
  EventType,
  FailureReason,
  WorkflowNode,
  NodePhase,
  NodeState,
  WaitingReason,
  ProjectWorkflow,
} from '@brook/contracts';
import type { WorkflowGraphInfo } from './workflow.js';
import { segmentOfNode } from './workflow.js';
import { hasAutomatedWorker } from './worker.js';
import type { LoopSegmentRuntime } from './loops.js';

export interface WorkspaceProbe {
  inputsSatisfied(node: WorkflowNode): boolean;
  parametersSatisfied(node: WorkflowNode): boolean;
}

export interface EngineContext {
  workflow: ProjectWorkflow;
  graph: WorkflowGraphInfo;
  nodes: Map<string, NodeState>;
  loops: Map<string, LoopSegmentRuntime>;
  probe: WorkspaceProbe;
  now: () => string;
  /** Whether a worker can accept an attempt for the named target. */
  workerAvailable?: (worker: string) => boolean;
  emit: (
    type: EventType,
    nodeId?: string,
    data?: Record<string, unknown>,
    round?: number,
  ) => void;
}

export type RoundReason = 'start' | 'upstream' | 'retry' | 'coordinator' | 'loop';

export interface NewRoundOptions {
  reason: RoundReason;
}

export function nodeDef(ctx: EngineContext, nodeId: string): WorkflowNode {
  const def = ctx.workflow.nodes.find((n) => n.id === nodeId);
  if (!def) throw new Error(`node definition not found: ${nodeId}`);
  return def;
}

function loopForNode(ctx: EngineContext, nodeId: string): LoopSegmentRuntime | undefined {
  return ctx.loops.get(segmentOfNode(nodeDef(ctx, nodeId)));
}

/**
 * Start the workflow loop the first time one of its nodes runs. Iteration 1
 * begins lazily so a downstream segment does not look started before its
 * handoff is released.
 */
function ensureLoopStarted(ctx: EngineContext, nodeId: string): void {
  const loop = loopForNode(ctx, nodeId);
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

export function allPredsPassed(ctx: EngineContext, nodeId: string): boolean {
  const preds = ctx.graph.preds.get(nodeId) ?? [];
  const targetSegment = segmentOfNode(nodeDef(ctx, nodeId));
  return preds.every((pred) => {
    const predSegment = segmentOfNode(nodeDef(ctx, pred));
    if (predSegment !== targetSegment) {
      // Cross-workflow handoffs are released only after the source workflow's
      // final iteration has passed.
      return ctx.loops.get(predSegment)?.status === 'passed';
    }
    return ctx.nodes.get(pred)?.status === 'passed';
  });
}

export function isHumanLocked(node: NodeState): boolean {
  return (
    node.status === 'failed' &&
    (node.failure_reason === 'rejected' ||
      node.failure_reason === 'aborted_by_owner' ||
      node.failure_reason === 'dispatch_cancelled' ||
      node.failure_reason === 'loop_stopped')
  );
}

export function setNodePhase(
  ctx: EngineContext,
  node: NodeState,
  phase: NodePhase | null,
  waitingReason: WaitingReason | null = null,
): void {
  const from = node.phase ?? null;
  const fromWaiting = node.waiting_reason ?? null;
  node.phase = phase;
  node.waiting_reason = phase ? waitingReason : null;
  if (from !== phase || fromWaiting !== (phase ? waitingReason : null)) {
    ctx.emit(
      'node.phase_changed',
      node.node_id,
      {
        from,
        to: phase,
        waiting_reason: phase ? waitingReason : null,
      },
      node.round,
    );
  }
}

export function failNode(ctx: EngineContext, node: NodeState, reason: FailureReason): void {
  node.status = 'failed';
  node.phase = null;
  node.waiting_reason = null;
  node.failure_reason = reason;
  node.updated_at = ctx.now();
  ctx.emit('node.failed', node.node_id, { reason }, node.round);
}

/**
 * Start a new round for a node. Rounds are an execution counter only; there is
 * no round limit and no automatic attempt retry.
 */
export function beginNewRound(
  ctx: EngineContext,
  node: NodeState,
  options: NewRoundOptions,
): boolean {
  ensureLoopStarted(ctx, node.node_id);
  const fromStatus = node.status;
  node.status = 'running';
  node.round = node.round + 1;
  node.phase = null;
  node.waiting_reason = null;
  node.failure_reason = null;
  node.ai = { attempt: 0, completed_round: 0, active_attempt_id: null };
  node.updated_at = ctx.now();
  ctx.emit(
    'node.started',
    node.node_id,
    { round: node.round, reason: options.reason, fromStatus },
    node.round,
  );
  return true;
}

/**
 * Pick the phase for an active (ungated, running) node and start AI work by
 * leaving it in `ai_drafting` for the scheduler.
 */
export function activateNode(ctx: EngineContext, node: NodeState): void {
  if (node.status !== 'running') return;
  const def = nodeDef(ctx, node.node_id);
  const targetWorker = def.worker ?? 'local';
  if (!ctx.probe.parametersSatisfied(def)) {
    failNode(ctx, node, 'missing_inputs');
    return;
  }
  if (
    (targetWorker === 'local' || !hasAutomatedWorker(def)) &&
    !ctx.probe.inputsSatisfied(def)
  ) {
    failNode(ctx, node, 'missing_inputs');
    return;
  }
  const workerDone = hasAutomatedWorker(def) && node.ai.completed_round === node.round;
  if (hasAutomatedWorker(def) && !workerDone) {
    if (targetWorker !== 'local' && ctx.workerAvailable && !ctx.workerAvailable(targetWorker)) {
      setNodePhase(ctx, node, 'waiting_for_worker', 'worker_unavailable');
      return;
    }
    setNodePhase(ctx, node, 'ai_drafting', null);
    return;
  }
  if (def.pass_method === 'ai_ready') {
    passNode(ctx, node, 'ai_ready');
    return;
  }
  if (def.pass_method === 'owner_submit') {
    setNodePhase(ctx, node, 'human_work', null);
    return;
  }
  setNodePhase(ctx, node, 'awaiting_review', null);
}

export function passNode(
  ctx: EngineContext,
  node: NodeState,
  by: 'owner' | 'ai_ready' | 'owner_submit',
  extra?: Record<string, unknown>,
): void {
  node.status = 'passed';
  node.phase = null;
  node.waiting_reason = null;
  node.failure_reason = null;
  node.retry_note = null;
  node.coordinator.calls = 0;
  node.coordinator.tokens = 0;
  node.coordinator.last_error = null;
  node.updated_at = ctx.now();
  ctx.emit('node.passed', node.node_id, { by, ...extra }, node.round);
  onNodePassed(ctx, node.node_id);
}

/** Propagate after a node becomes passed: activate newly eligible nodes. */
export function onNodePassed(ctx: EngineContext, _passedNodeId: string): void {
  propagateReadyNodes(ctx);
}

function loopAllowsActivation(ctx: EngineContext, nodeId: string): boolean {
  const loop = loopForNode(ctx, nodeId);
  return !loop || (loop.status !== 'failed' && loop.status !== 'passed');
}

/** Activate every not_run node whose predecessors are satisfied. */
export function propagateReadyNodes(ctx: EngineContext): void {
  for (const id of ctx.graph.topo) {
    const node = ctx.nodes.get(id);
    if (!node) continue;
    const preds = ctx.graph.preds.get(id) ?? [];
    if (preds.length === 0) continue; // entry nodes only start via Start or Retry
    if (!allPredsPassed(ctx, id)) continue;
    if (node.status === 'not_run' && loopAllowsActivation(ctx, id)) {
      beginNewRound(ctx, node, { reason: 'upstream' });
      activateNode(ctx, node);
    }
  }
}

export function startProjectNodes(ctx: EngineContext): void {
  for (const id of ctx.graph.entryIds) {
    const node = ctx.nodes.get(id);
    if (!node || node.status !== 'not_run') continue;
    if (!loopAllowsActivation(ctx, id)) continue;
    beginNewRound(ctx, node, { reason: 'start' });
    activateNode(ctx, node);
  }
}

export interface RetryOptions {
  by: 'owner' | 'coordinator';
  /** Optional note passed only to the target node's next attempt. */
  note?: string;
  /** Owner retries reset the per-node coordinator budgets of affected nodes. */
  resetCoordinatorBudget: boolean;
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
  const target = ctx.nodes.get(targetId);
  if (!target) throw new Error(`node not found: ${targetId}`);
  const reachable = ctx.graph.downstream.get(targetId) ?? [targetId];
  const affected: string[] = [];
  for (const id of reachable) {
    const node = ctx.nodes.get(id);
    if (!node) continue;
    if (node.status === 'not_run') {
      node.retry_note = null;
      node.coordinator.active_attempt_id = null;
      if (options.resetCoordinatorBudget) {
        node.coordinator.calls = 0;
        node.coordinator.tokens = 0;
        node.coordinator.last_error = null;
      }
      continue;
    }
    const fromStatus = node.status;
    const fromRound = node.round;
    node.status = 'not_run';
    node.phase = null;
    node.waiting_reason = null;
    node.failure_reason = null;
    node.retry_note = null;
    node.ai = { attempt: 0, completed_round: 0, active_attempt_id: null };
    node.coordinator.active_attempt_id = null;
    if (options.resetCoordinatorBudget) {
      node.coordinator.calls = 0;
      node.coordinator.tokens = 0;
      node.coordinator.last_error = null;
    }
    node.updated_at = ctx.now();
    ctx.emit(
      'node.retried',
      node.node_id,
      {
        by: options.by,
        targetNodeId: targetId,
        role: node.node_id === targetId ? 'target' : 'downstream',
        fromStatus,
        fromRound,
      },
      node.round,
    );
    affected.push(node.node_id);
  }
  if (options.by === 'owner' && options.resetCoordinatorBudget) {
    const segments = new Set([segmentOfNode(nodeDef(ctx, targetId))]);
    for (const id of affected) segments.add(segmentOfNode(nodeDef(ctx, id)));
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
    activateNode(ctx, target);
  }
  return affected;
}

function resetNodeForLoopIteration(ctx: EngineContext, node: NodeState): void {
  node.status = 'not_run';
  node.phase = null;
  node.waiting_reason = null;
  node.failure_reason = null;
  node.retry_note = null;
  node.ai = { attempt: 0, completed_round: 0, active_attempt_id: null };
  node.coordinator.calls = 0;
  node.coordinator.tokens = 0;
  node.coordinator.active_attempt_id = null;
  node.coordinator.last_error = null;
  node.updated_at = ctx.now();
}

function startSegmentEntries(ctx: EngineContext, segment: string): void {
  const loop = ctx.loops.get(segment);
  if (!loop || loop.status !== 'running') return;
  for (const id of ctx.graph.topo) {
    const def = nodeDef(ctx, id);
    if (segmentOfNode(def) !== segment) continue;
    const node = ctx.nodes.get(id);
    if (!node || node.status !== 'not_run') continue;
    if (!allPredsPassed(ctx, id)) continue;
    beginNewRound(ctx, node, { reason: 'loop' });
    activateNode(ctx, node);
  }
}

/**
 * Advance completed workflow loops. This runs after a command's state changes
 * have been applied, so a loop iteration that completes synchronously (for
 * example an owner_submit or ai_ready-only workflow) can settle without
 * re-entering passNode.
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
      const defs = ctx.workflow.nodes.filter(
        (def) => segmentOfNode(def) === loop.segment,
      );
      if (defs.length === 0) continue;
      if (!defs.every((def) => ctx.nodes.get(def.id)?.status === 'passed')) continue;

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
          const node = ctx.nodes.get(def.id);
          if (node) resetNodeForLoopIteration(ctx, node);
        }
        loop.iteration += 1;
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
        propagateReadyNodes(ctx);
      }
      progressed = true;
    }
    if (!progressed) break;
  }
}
