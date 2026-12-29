import { describe, expect, it } from 'vitest';
import type { NodeState, ProjectWorkflow } from '@brook/contracts';
import { REQUIREMENTS_DEVELOPMENT_WORKFLOW } from '../src/builtin-workflow.js';
import { BUILTIN_NODES } from '../src/builtin-nodes.js';
import {
  resolveWorkflowEntry,
  projectWorkflowFromWorkflow,
  analyzeGraph,
} from '../src/workflow.js';
import {
  applyRetry,
  beginNewRound,
  isHumanLocked,
  onNodePassed,
  passNode,
  startProjectNodes,
  type EngineContext,
  type WorkspaceProbe,
} from '../src/state-machine.js';
import { loopRuntimeForSegment } from '../src/loops.js';

class MockProbe implements WorkspaceProbe {
  missing = new Set<string>();
  missingParams = new Set<string>();
  inputsSatisfied(def: { id: string }) {
    return !this.missing.has(def.id);
  }
  parametersSatisfied(def: { id: string }) {
    return !this.missingParams.has(def.id);
  }
}

function initialNode(nodeId: string): NodeState {
  return {
    schema: 'node-state/v1',
    node_id: nodeId,
    status: 'not_run',
    round: 0,
    phase: null,
    revision: 0,
    waiting_reason: null,
    failure_reason: null,
    ai: { attempt: 0, completed_round: 0, active_attempt_id: null },
    coordinator: {
      calls: 0,
      tokens: 0,
      active_attempt_id: null,
      last_decision: null,
      last_error: null,
    },
    retry_note: null,
    last_decision: null,
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

function setup() {
  const nodesById = new Map(BUILTIN_NODES.map((node) => [node.id, node]));
  const outcome = resolveWorkflowEntry(REQUIREMENTS_DEVELOPMENT_WORKFLOW, nodesById);
  expect(outcome.result.valid).toBe(true);
  const workflow: ProjectWorkflow = projectWorkflowFromWorkflow(outcome.workflow!);
  const graph = analyzeGraph(
    workflow.nodes.map((n) => n.id),
    workflow.edges,
  )!;
  const nodes = new Map<string, NodeState>();
  for (const def of workflow.nodes) nodes.set(def.id, initialNode(def.id));
  const loops = new Map([
    ['main', loopRuntimeForSegment('main', workflow.loops?.[0], '2026-01-01T00:00:00.000Z')],
  ]);
  const events: Array<{ type: string; nodeId?: string }> = [];
  const probe = new MockProbe();
  const ctx: EngineContext = {
    workflow,
    graph,
    nodes,
    loops,
    probe,
    now: () => '2026-01-01T00:00:00.000Z',
    emit: (type, nodeId) => {
      events.push({ type, nodeId });
    },
  };
  return { ctx, nodes, probe, events };
}

function pass(ctx: EngineContext, id: string, by: 'owner' | 'ai_ready' | 'owner_submit' = 'owner') {
  passNode(ctx, ctx.nodes.get(id)!, by);
}

function runToFinalApproval(ctx: EngineContext) {
  startProjectNodes(ctx);
  pass(ctx, 'requirement-intake', 'owner_submit');
  pass(ctx, 'prd-draft', 'ai_ready');
  pass(ctx, 'prd-review');
  pass(ctx, 'technical-design', 'ai_ready');
  pass(ctx, 'technical-review');
}

describe('workflow state machine', () => {
  it('starts only the entry node and gates downstream nodes', () => {
    const { ctx, nodes } = setup();
    startProjectNodes(ctx);
    expect(nodes.get('requirement-intake')!.status).toBe('running');
    expect(nodes.get('requirement-intake')!.round).toBe(1);
    expect(nodes.get('requirement-intake')!.phase).toBe('human_work');
    expect(nodes.get('prd-draft')!.status).toBe('not_run');
    expect(nodes.get('prd-draft')!.round).toBe(0);
  });

  it('activates AI nodes automatically after upstream submissions', () => {
    const { ctx, nodes } = setup();
    startProjectNodes(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    const draft = nodes.get('prd-draft')!;
    expect(draft.status).toBe('running');
    expect(draft.round).toBe(1);
    expect(draft.phase).toBe('ai_drafting');
  });

  it('moves review nodes to awaiting_review after AI and propagates approval', () => {
    const { ctx, nodes } = setup();
    startProjectNodes(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    pass(ctx, 'prd-draft', 'ai_ready');
    const review = nodes.get('prd-review')!;
    expect(review.status).toBe('running');
    expect(review.round).toBe(1);
    expect(review.phase).toBe('awaiting_review');
    pass(ctx, 'prd-review');
    expect(nodes.get('technical-design')!.phase).toBe('ai_drafting');
  });

  it('fails before start when required inputs are missing', () => {
    const { ctx, nodes, probe } = setup();
    probe.missing.add('requirement-intake');
    startProjectNodes(ctx);
    const node = nodes.get('requirement-intake')!;
    expect(node.status).toBe('failed');
    expect(node.failure_reason).toBe('missing_inputs');
    expect(node.phase).toBeNull();
  });

  it('fails before start when required string parameters are missing', () => {
    const { ctx, nodes, probe } = setup();
    probe.missingParams.add('prd-draft');
    startProjectNodes(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    const node = nodes.get('prd-draft')!;
    expect(node.status).toBe('failed');
    expect(node.failure_reason).toBe('missing_inputs');
    expect(node.phase).toBeNull();
  });

  it('retries the target and resets all reachable downstream nodes', () => {
    const { ctx, nodes, events } = setup();
    runToFinalApproval(ctx);
    pass(ctx, 'final-approval');

    const affected = applyRetry(ctx, 'prd-draft', {
      by: 'owner',
      note: 'Fix the missing section.',
      resetCoordinatorBudget: true,
    });

    expect(affected).toEqual([
      'prd-draft',
      'prd-review',
      'technical-design',
      'technical-review',
      'final-approval',
    ]);
    const draft = nodes.get('prd-draft')!;
    expect(draft.status).toBe('running');
    expect(draft.round).toBe(2);
    expect(draft.phase).toBe('ai_drafting');
    expect(draft.retry_note).toBe('Fix the missing section.');
    for (const id of ['prd-review', 'technical-design', 'technical-review', 'final-approval']) {
      const node = nodes.get(id)!;
      expect(node.status).toBe('not_run');
      expect(node.round).toBe(1);
      expect(node.failure_reason).toBeNull();
      expect(node.retry_note).toBeNull();
    }
    expect(nodes.get('requirement-intake')!.status).toBe('passed');
    expect(events.filter((event) => event.type === 'node.retried')).toHaveLength(5);

    pass(ctx, 'prd-draft', 'ai_ready');
    expect(nodes.get('prd-review')!.status).toBe('running');
    expect(nodes.get('prd-review')!.round).toBe(2);
    expect(nodes.get('prd-review')!.phase).toBe('awaiting_review');
  });

  it('retries a passed node and leaves never-run descendants untouched', () => {
    const { ctx, nodes } = setup();
    startProjectNodes(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    pass(ctx, 'prd-draft', 'ai_ready');
    pass(ctx, 'prd-review');

    const affected = applyRetry(ctx, 'prd-draft', {
      by: 'owner',
      resetCoordinatorBudget: true,
    });
    expect(affected).toEqual(['prd-draft', 'prd-review', 'technical-design']);
    expect(nodes.get('prd-draft')!.status).toBe('running');
    expect(nodes.get('prd-draft')!.round).toBe(2);
    expect(nodes.get('prd-review')!.status).toBe('not_run');
    expect(nodes.get('technical-design')!.status).toBe('not_run');
    expect(nodes.get('technical-review')!.status).toBe('not_run');
    expect(nodes.get('technical-review')!.round).toBe(0);
  });

  it('retry clears human decision locks and resets coordinator budgets only for owner retries', () => {
    const { ctx, nodes } = setup();
    runToFinalApproval(ctx);
    pass(ctx, 'final-approval');
    const design = nodes.get('technical-design')!;
    design.status = 'failed';
    design.failure_reason = 'agent_failed';
    design.phase = null;
    design.coordinator.calls = 2;
    design.coordinator.tokens = 50;
    expect(isHumanLocked(design)).toBe(false);
    design.failure_reason = 'rejected';
    expect(isHumanLocked(design)).toBe(true);

    const review = nodes.get('technical-review')!;
    review.status = 'failed';
    review.failure_reason = 'rejected';
    review.coordinator.calls = 2;
    review.coordinator.tokens = 50;

    applyRetry(ctx, 'technical-design', {
      by: 'coordinator',
      resetCoordinatorBudget: false,
    });
    expect(nodes.get('technical-design')!.status).toBe('running');
    expect(nodes.get('technical-design')!.coordinator.calls).toBe(2);
    expect(nodes.get('technical-design')!.coordinator.tokens).toBe(50);
    expect(nodes.get('technical-review')!.status).toBe('not_run');
    expect(isHumanLocked(nodes.get('technical-review')!)).toBe(false);
    expect(nodes.get('technical-review')!.coordinator.calls).toBe(2);
    expect(nodes.get('technical-review')!.coordinator.tokens).toBe(50);

    nodes.get('technical-design')!.status = 'failed';
    nodes.get('technical-design')!.failure_reason = 'rejected';
    nodes.get('technical-design')!.coordinator.calls = 2;
    nodes.get('technical-design')!.coordinator.tokens = 50;
    applyRetry(ctx, 'technical-design', {
      by: 'owner',
      resetCoordinatorBudget: true,
    });
    expect(nodes.get('technical-design')!.status).toBe('running');
    expect(nodes.get('technical-design')!.coordinator.calls).toBe(0);
    expect(nodes.get('technical-design')!.coordinator.tokens).toBe(0);
    expect(nodes.get('technical-review')!.coordinator.calls).toBe(0);
    expect(nodes.get('technical-review')!.coordinator.tokens).toBe(0);
  });

  it('leaves the target waiting when its predecessors have not passed', () => {
    const { ctx, nodes } = setup();
    startProjectNodes(ctx);
    const draft = nodes.get('prd-draft')!;
    draft.status = 'failed';
    draft.failure_reason = 'agent_failed';
    draft.round = 1;

    applyRetry(ctx, 'prd-draft', { by: 'owner', resetCoordinatorBudget: true });
    expect(nodes.get('prd-draft')!.status).toBe('not_run');
    expect(nodes.get('prd-draft')!.round).toBe(1);
  });

  it('clears the coordinator budget when a node passes', () => {
    const { ctx, nodes } = setup();
    startProjectNodes(ctx);
    const node = nodes.get('requirement-intake')!;
    node.coordinator.calls = 2;
    node.coordinator.tokens = 50;
    pass(ctx, 'requirement-intake', 'owner_submit');
    expect(nodes.get('requirement-intake')!.coordinator.calls).toBe(0);
    expect(nodes.get('requirement-intake')!.coordinator.tokens).toBe(0);
  });

  it('does not activate not_run nodes whose predecessors are not all passed', () => {
    const { ctx, nodes } = setup();
    startProjectNodes(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    onNodePassed(ctx, 'requirement-intake');
    expect(nodes.get('technical-design')!.status).toBe('not_run');
  });

  it('has no round limit', () => {
    const { ctx, nodes } = setup();
    const node = nodes.get('requirement-intake')!;
    node.round = 99;
    node.status = 'failed';
    node.failure_reason = 'agent_failed';
    expect(beginNewRound(ctx, node, { reason: 'retry' })).toBe(true);
    expect(node.status).toBe('running');
    expect(node.round).toBe(100);
  });
});
