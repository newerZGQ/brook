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
  applyReopen,
  applyRequestChanges,
  applyRework,
  beginNewRound,
  onNodePassed,
  passNode,
  startProjectNodes,
  type EngineContext,
  type WorkspaceProbe,
} from '../src/state-machine.js';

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
    round_pending: false,
    failure_reason: null,
    ai: { attempt: 0, completed_round: 0, active_attempt_id: null },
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
  const events: Array<{ type: string; nodeId?: string }> = [];
  const probe = new MockProbe();
  const ctx: EngineContext = {
    workflow,
    graph,
    nodes,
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

  it('request changes invalidates affected passed nodes and gates them', () => {
    const { ctx, nodes } = setup();
    runToFinalApproval(ctx);
    pass(ctx, 'final-approval');
    expect([...nodes.values()].every((n) => n.status === 'passed')).toBe(true);

    // Reopen the review node itself first so it is a running review that can
    // legitimately receive Request changes while downstream nodes are gated.
    applyReopen(ctx, 'technical-review');
    const review = nodes.get('technical-review')!;
    expect(review.phase).toBe('awaiting_review');
    expect(review.round).toBe(2);

    applyRequestChanges(ctx, 'technical-review', 'technical-design');

    const design = nodes.get('technical-design')!;
    const final = nodes.get('final-approval')!;
    expect(design.status).toBe('running');
    expect(design.round).toBe(2);
    expect(design.phase).toBe('ai_drafting');
    expect(review.status).toBe('running');
    expect(review.round).toBe(2);
    expect(review.phase).toBe('changes_requested');
    expect(review.waiting_reason).toBe('review_rework');
    expect(review.round_pending).toBe(true);
    expect(final.status).toBe('running');
    expect(final.round).toBe(2);
    expect(final.phase).toBe('changes_requested');
    expect(final.waiting_reason).toBe('upstream_rework');

    // When the target is reworked and passes, the review node starts its next round.
    pass(ctx, 'technical-design', 'ai_ready');
    expect(nodes.get('technical-review')!.round).toBe(3);
    expect(nodes.get('technical-review')!.phase).toBe('awaiting_review');
    expect(nodes.get('final-approval')!.phase).toBe('changes_requested');

    pass(ctx, 'technical-review');
    expect(nodes.get('final-approval')!.phase).toBe('awaiting_review');
    expect(nodes.get('final-approval')!.round).toBe(2);
  });

  it('reopen cascades through passed downstream nodes with new rounds', () => {
    const { ctx, nodes } = setup();
    runToFinalApproval(ctx);
    pass(ctx, 'final-approval');

    applyReopen(ctx, 'prd-draft');

    const draft = nodes.get('prd-draft')!;
    expect(draft.status).toBe('running');
    expect(draft.round).toBe(2);
    expect(draft.phase).toBe('ai_drafting');
    for (const id of ['prd-review', 'technical-design', 'technical-review', 'final-approval']) {
      const node = nodes.get(id)!;
      expect(node.status).toBe('running');
      expect(node.round).toBe(2);
      expect(node.phase).toBe('changes_requested');
      expect(node.waiting_reason).toBe('upstream_rework');
    }
    pass(ctx, 'prd-draft', 'ai_ready');
    expect(nodes.get('prd-review')!.phase).toBe('awaiting_review');
    expect(nodes.get('prd-review')!.round).toBe(2);
    expect(nodes.get('technical-design')!.phase).toBe('changes_requested');
  });

  it('fails nodes that would exceed max_rounds when starting a new round', () => {
    const { ctx, nodes, events } = setup();
    runToFinalApproval(ctx);
    pass(ctx, 'final-approval');
    for (const node of nodes.values()) node.round = 3;

    applyReopen(ctx, 'prd-draft');

    for (const id of [
      'prd-draft',
      'prd-review',
      'technical-design',
      'technical-review',
      'final-approval',
    ]) {
      const node = nodes.get(id)!;
      expect(node.status).toBe('failed');
      expect(node.failure_reason).toBe('max_rounds');
      expect(node.round).toBe(3);
    }
    expect(nodes.get('requirement-intake')!.status).toBe('passed');
    expect(events.filter((e) => e.type === 'node.failed').length).toBeGreaterThan(0);
  });

  it('retry is an explicit override that starts a new round', () => {
    const { ctx, nodes } = setup();
    const node = nodes.get('requirement-intake')!;
    node.round = 3;
    node.status = 'failed';
    node.failure_reason = 'max_rounds';
    expect(beginNewRound(ctx, node, { reason: 'retry', explicit: true })).toBe(true);
    expect(node.status).toBe('running');
    expect(node.round).toBe(4);
    // normal gated starts still enforce the cap
    const review = nodes.get('prd-review')!;
    review.round = 3;
    review.status = 'passed';
    expect(beginNewRound(ctx, review, { reason: 'review_rework' })).toBe(false);
    expect(review.status).toBe('failed');
    expect(review.failure_reason).toBe('max_rounds');
  });

  it('does not activate not_run nodes whose predecessors are not all passed', () => {
    const { ctx, nodes } = setup();
    startProjectNodes(ctx);
    // Passing an unrelated entry node must not unlock nodes with missing upstream passes.
    pass(ctx, 'requirement-intake', 'owner_submit');
    onNodePassed(ctx, 'requirement-intake');
    expect(nodes.get('technical-design')!.status).toBe('not_run');
  });

  it('generic rework resets passed, failed, and running descendants', () => {
    const { ctx, nodes, events } = setup();
    runToFinalApproval(ctx);
    pass(ctx, 'final-approval');

    const design = nodes.get('technical-design')!;
    design.status = 'failed';
    design.failure_reason = 'ai_retries_exhausted';
    design.phase = null;

    const affected = applyRework(ctx, 'final-approval', 'prd-draft');
    expect(affected).toEqual([
      'prd-draft',
      'prd-review',
      'technical-design',
      'technical-review',
      'final-approval',
    ]);

    expect(nodes.get('prd-draft')!.round).toBe(2);
    expect(nodes.get('prd-draft')!.phase).toBe('ai_drafting');
    for (const id of ['prd-review', 'technical-design', 'technical-review', 'final-approval']) {
      const node = nodes.get(id)!;
      expect(node.status).toBe('running');
      expect(node.round).toBe(2);
      expect(node.phase).toBe('changes_requested');
      expect(node.waiting_reason).toBe('upstream_rework');
      expect(node.failure_reason).toBeNull();
    }
    expect(nodes.get('requirement-intake')!.status).toBe('passed');
    expect(events.filter((event) => event.type === 'node.reworked')).toHaveLength(5);
  });

  it('generic rework leaves not_run descendants untouched', () => {
    const { ctx, nodes } = setup();
    startProjectNodes(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    const draft = nodes.get('prd-draft')!;
    draft.status = 'failed';
    draft.failure_reason = 'ai_retries_exhausted';
    draft.phase = null;

    applyRework(ctx, 'prd-draft', 'requirement-intake');

    expect(nodes.get('requirement-intake')!.round).toBe(2);
    expect(nodes.get('requirement-intake')!.phase).toBe('human_work');
    expect(nodes.get('prd-draft')!.round).toBe(2);
    expect(nodes.get('prd-draft')!.phase).toBe('changes_requested');
    expect(nodes.get('prd-draft')!.failure_reason).toBeNull();
    expect(nodes.get('prd-review')!.status).toBe('not_run');
    expect(nodes.get('prd-review')!.round).toBe(0);
  });
});
