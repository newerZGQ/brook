import type {
  EventType,
  FailureReason,
  WorkflowNode,
  NodePhase,
  NodeState,
  ReopenedNodePlan,
  ReworkNodePlan,
  WaitingReason,
  ProjectWorkflow,
} from '@brook/contracts';
import type { WorkflowGraphInfo } from './workflow.js';
import { hasAutomatedWorker } from './worker.js';

export interface WorkspaceProbe {
  inputExists(io: WorkflowNode['inputs'][number]): boolean;
  inputsSatisfied(node: WorkflowNode): boolean;
  outputExists(io: WorkflowNode['outputs'][number]): boolean;
  outputNonEmpty(io: WorkflowNode['outputs'][number]): boolean;
  requiredOutputsExist(node: WorkflowNode): boolean;
  requiredOutputsNonEmpty(node: WorkflowNode): boolean;
}

export interface EngineContext {
  workflow: ProjectWorkflow;
  graph: WorkflowGraphInfo;
  nodes: Map<string, NodeState>;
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

export type RoundReason =
  | 'start'
  | 'upstream'
  | 'review_rework'
  | 'reopen'
  | 'rework'
  | 'invalidation'
  | 'retry';

export interface NewRoundOptions {
  reason: RoundReason;
  /** Retry is an explicit owner override of max_rounds. */
  explicit?: boolean;
  emitInvalidated?: boolean;
}

export function nodeDef(ctx: EngineContext, nodeId: string): WorkflowNode {
  const def = ctx.workflow.nodes.find((n) => n.id === nodeId);
  if (!def) throw new Error(`node definition not found: ${nodeId}`);
  return def;
}

export function maxRoundsOf(ctx: EngineContext, def: WorkflowNode): number {
  return def.max_rounds ?? ctx.workflow.defaults.max_rounds;
}

export function allPredsPassed(ctx: EngineContext, nodeId: string): boolean {
  const preds = ctx.graph.preds.get(nodeId) ?? [];
  return preds.every((pred) => ctx.nodes.get(pred)?.status === 'passed');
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
  node.round_pending = false;
  node.updated_at = ctx.now();
  ctx.emit('node.failed', node.node_id, { reason }, node.round);
}

/**
 * Start a new round for a node. Returns false when the node failed the
 * max_rounds check (unless this is an explicit owner retry).
 */
export function beginNewRound(
  ctx: EngineContext,
  node: NodeState,
  options: NewRoundOptions,
): boolean {
  const def = nodeDef(ctx, node.node_id);
  const nextRound = node.round + 1;
  if (!options.explicit && nextRound > maxRoundsOf(ctx, def)) {
    failNode(ctx, node, 'max_rounds');
    return false;
  }
  const fromStatus = node.status;
  node.status = 'running';
  node.round = nextRound;
  node.phase = null;
  node.waiting_reason = null;
  node.round_pending = false;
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
  if (targetWorker === 'local' && !ctx.probe.inputsSatisfied(def)) {
    setNodePhase(ctx, node, 'waiting_for_human', 'missing_inputs');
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
  node.round_pending = false;
  node.failure_reason = null;
  node.updated_at = ctx.now();
  ctx.emit('node.passed', node.node_id, { by, ...extra }, node.round);
  onNodePassed(ctx, node.node_id);
}

function resumeGatedNode(ctx: EngineContext, node: NodeState): void {
  if (node.status !== 'running') return;
  if (!allPredsPassed(ctx, node.node_id)) return;
  if (node.round_pending) {
    if (beginNewRound(ctx, node, { reason: 'review_rework' })) {
      activateNode(ctx, node);
    }
    return;
  }
  if (node.phase === 'changes_requested' || node.phase == null) {
    node.phase = null;
    node.waiting_reason = null;
    activateNode(ctx, node);
    return;
  }
  if (node.phase === 'waiting_for_human' && node.waiting_reason === 'missing_inputs') {
    activateNode(ctx, node);
  }
}

/** Propagate after a node becomes passed: activate newly eligible nodes. */
export function onNodePassed(ctx: EngineContext, _passedNodeId: string): void {
  for (const id of ctx.graph.topo) {
    const node = ctx.nodes.get(id);
    if (!node) continue;
    const preds = ctx.graph.preds.get(id) ?? [];
    if (preds.length === 0) continue; // entry nodes only start via Start
    if (!preds.every((p) => ctx.nodes.get(p)?.status === 'passed')) continue;
    if (node.status === 'not_run') {
      if (beginNewRound(ctx, node, { reason: 'upstream' })) {
        activateNode(ctx, node);
      }
      continue;
    }
    if (node.status === 'running') {
      resumeGatedNode(ctx, node);
    }
  }
}

export function startProjectNodes(ctx: EngineContext): void {
  for (const id of ctx.graph.entryIds) {
    const node = ctx.nodes.get(id);
    if (!node || node.status !== 'not_run') continue;
    if (beginNewRound(ctx, node, { reason: 'start' })) {
      activateNode(ctx, node);
    }
  }
}

/**
 * Invalidate passed descendants of `targetId` (including the target), except
 * `excludedNodeId` (the requesting review node). Every invalidated node gets a
 * fresh round and is gated until its predecessors pass again.
 */
export function invalidateFrom(
  ctx: EngineContext,
  targetId: string,
  excludedNodeId: string | undefined,
  reason: 'review_rework' | 'reopen',
): string[] {
  const reachable = ctx.graph.downstream.get(targetId) ?? [targetId];
  const affected: string[] = [];
  for (const id of reachable) {
    if (id === excludedNodeId) continue;
    const node = ctx.nodes.get(id);
    if (!node || node.status !== 'passed') continue;
    if (!beginNewRound(ctx, node, { reason: 'invalidation' })) continue;
    node.phase = 'changes_requested';
    node.waiting_reason = 'upstream_rework';
    ctx.emit(
      reason === 'reopen' ? 'node.reopened' : 'node.invalidated',
      node.node_id,
      { reason, target: targetId, selected: id === targetId },
      node.round,
    );
    ctx.emit(
      'node.phase_changed',
      node.node_id,
      { from: null, to: 'changes_requested', waiting_reason: 'upstream_rework' },
      node.round,
    );
    affected.push(id);
  }
  // Activate affected nodes whose predecessors are already passed. The
  // target normally becomes active immediately; the rest stay gated.
  for (const id of reachable) {
    if (!affected.includes(id)) continue;
    const node = ctx.nodes.get(id)!;
    if (
      node.status === 'running' &&
      node.phase === 'changes_requested' &&
      node.waiting_reason === 'upstream_rework' &&
      allPredsPassed(ctx, id)
    ) {
      node.phase = null;
      node.waiting_reason = null;
      activateNode(ctx, node);
    }
  }
  return affected;
}

export function applyRequestChanges(
  ctx: EngineContext,
  reviewNodeId: string,
  targetNodeId: string,
): string[] {
  const review = ctx.nodes.get(reviewNodeId);
  if (!review) throw new Error(`node not found: ${reviewNodeId}`);
  review.phase = 'changes_requested';
  review.waiting_reason = 'review_rework';
  review.round_pending = true;
  ctx.emit(
    'node.phase_changed',
    review.node_id,
    {
      from: 'awaiting_review',
      to: 'changes_requested',
      waiting_reason: 'review_rework',
      round_pending: true,
    },
    review.round,
  );
  return invalidateFrom(ctx, targetNodeId, reviewNodeId, 'review_rework');
}


/**
 * Plan the nodes that a rework from `originId` back to `targetId` would reset.
 * Only nodes that already have run state are included; not_run descendants
 * start normally when their predecessors pass again.
 */
export function computeReworkImpact(
  ctx: EngineContext,
  originId: string,
  targetId: string,
): ReworkNodePlan[] {
  if (!ctx.nodes.has(originId)) throw new Error(`origin node not found: ${originId}`);
  if (!ctx.nodes.has(targetId)) throw new Error(`target node not found: ${targetId}`);
  const reachable = ctx.graph.downstream.get(targetId) ?? [targetId];
  const plans: ReworkNodePlan[] = [];
  for (const id of reachable) {
    const node = ctx.nodes.get(id);
    if (!node || node.status === 'not_run') continue;
    const def = nodeDef(ctx, id);
    const nextRound = node.round + 1;
    plans.push({
      nodeId: id,
      nodeTitle: def.title,
      currentStatus: node.status,
      currentRound: node.round,
      nextRound,
      willExceedMaxRounds: nextRound > maxRoundsOf(ctx, def),
      isOrigin: id === originId,
      isTarget: id === targetId,
    });
  }
  return plans;
}

/**
 * Apply a generic rework: target starts a new round immediately, while every
 * already-run descendant is reset and gated until its predecessors pass again.
 * Node-type restrictions intentionally do not apply here; any node may be the
 * origin or the target as long as the target is an ancestor of the origin.
 */
export function applyRework(
  ctx: EngineContext,
  originId: string,
  targetId: string,
): string[] {
  const plans = computeReworkImpact(ctx, originId, targetId);
  const affected: string[] = [];
  for (const plan of plans) {
    const node = ctx.nodes.get(plan.nodeId);
    if (!node || node.status === 'not_run') continue;
    if (!beginNewRound(ctx, node, { reason: 'rework' })) {
      continue;
    }
    affected.push(plan.nodeId);
    if (plan.nodeId === targetId) {
      activateNode(ctx, node);
    } else {
      setNodePhase(ctx, node, 'changes_requested', 'upstream_rework');
    }
    ctx.emit(
      'node.reworked',
      node.node_id,
      {
        originNodeId: originId,
        targetNodeId: targetId,
        role: plan.nodeId === targetId ? 'target' : 'downstream',
      },
      node.round,
    );
  }
  return affected;
}

export function computeReopenImpact(
  ctx: EngineContext,
  nodeId: string,
): ReopenedNodePlan[] {
  const reachable = ctx.graph.downstream.get(nodeId) ?? [nodeId];
  const plans: ReopenedNodePlan[] = [];
  for (const id of reachable) {
    const node = ctx.nodes.get(id);
    if (!node || node.status !== 'passed') continue;
    const def = nodeDef(ctx, id);
    const nextRound = node.round + 1;
    plans.push({
      nodeId: id,
      nodeTitle: def.title,
      currentRound: node.round,
      nextRound,
      willExceedMaxRounds: nextRound > maxRoundsOf(ctx, def),
    });
  }
  return plans;
}

export function applyReopen(ctx: EngineContext, nodeId: string): string[] {
  return invalidateFrom(ctx, nodeId, undefined, 'reopen');
}

export function recheckWaitingInputs(ctx: EngineContext): string[] {
  const changed: string[] = [];
  for (const id of ctx.graph.topo) {
    const node = ctx.nodes.get(id);
    if (!node) continue;
    if (node.status !== 'running') continue;
    if (node.phase !== 'waiting_for_human' || node.waiting_reason !== 'missing_inputs') continue;
    if (!allPredsPassed(ctx, id)) continue;
    const def = nodeDef(ctx, id);
    if (!ctx.probe.inputsSatisfied(def)) continue;
    activateNode(ctx, node);
    changed.push(id);
  }
  return changed;
}
