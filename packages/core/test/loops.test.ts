import { describe, expect, it } from 'vitest';
import type { NodeState, ProjectWorkflow } from '@brook/contracts';
import { analyzeGraph } from '../src/workflow.js';
import {
  advanceLoops,
  applyRetry,
  passNode,
  startProjectNodes,
  type EngineContext,
  type WorkspaceProbe,
} from '../src/state-machine.js';
import { loopRuntimeForSegment } from '../src/loops.js';

class MockProbe implements WorkspaceProbe {
  inputsSatisfied() {
    return true;
  }
  parametersSatisfied() {
    return true;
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

function twoSegmentWorkflow(): ProjectWorkflow {
  return {
    schema: 'workflow/v1',
    name: 'Loop handoff test',
    nodes: [
      {
        id: 'a',
        title: 'A',
        pass_method: 'owner_submit',
        inputs: [],
        source_segment: 'a',
      },
      {
        id: 'b',
        title: 'B',
        pass_method: 'owner_submit',
        inputs: [],
        source_segment: 'b',
      },
    ],
    edges: [{ from: 'a', to: 'b' }],
    coordinators: [
      { segment: 'a', agent: 'fake', prompt: 'Diagnose A.' },
      { segment: 'b', agent: 'fake', prompt: 'Diagnose B.' },
    ],
    loops: [
      { segment: 'a', count: 2 },
      { segment: 'b', count: 1 },
    ],
  };
}

function setup() {
  const workflow = twoSegmentWorkflow();
  const graph = analyzeGraph(
    workflow.nodes.map((node) => node.id),
    workflow.edges,
  )!;
  const nodes = new Map<string, NodeState>();
  for (const def of workflow.nodes) nodes.set(def.id, initialNode(def.id));
  const loops = new Map(
    workflow.loops!.map((config) => [
      config.segment,
      loopRuntimeForSegment(config.segment, config, '2026-01-01T00:00:00.000Z'),
    ]),
  );
  const events: Array<{ type: string; data?: Record<string, unknown> }> = [];
  const ctx: EngineContext = {
    workflow,
    graph,
    nodes,
    loops,
    probe: new MockProbe(),
    now: () => '2026-01-01T00:00:00.000Z',
    emit: (type, _nodeId, data) => {
      events.push({ type, ...(data ? { data } : {}) });
    },
  };
  return { ctx, nodes, loops, events };
}

function pass(ctx: EngineContext, id: string) {
  passNode(ctx, ctx.nodes.get(id)!, 'owner_submit');
}

describe('workflow-level loops', () => {
  it('reruns every node and releases a handoff only after the final iteration', () => {
    const { ctx, nodes, loops } = setup();
    startProjectNodes(ctx);
    expect(loops.get('a')).toMatchObject({ status: 'running', iteration: 1, count: 2 });
    expect(nodes.get('a')).toMatchObject({ status: 'running', phase: 'human_work', round: 1 });
    expect(nodes.get('b')!.status).toBe('not_run');

    pass(ctx, 'a');
    advanceLoops(ctx);
    expect(loops.get('a')).toMatchObject({ status: 'running', iteration: 2 });
    expect(nodes.get('a')).toMatchObject({ status: 'running', phase: 'human_work', round: 2 });
    // The A -> B handoff stays held after the first iteration completes.
    expect(nodes.get('b')!.status).toBe('not_run');

    pass(ctx, 'a');
    advanceLoops(ctx);
    expect(loops.get('a')).toMatchObject({ status: 'passed', iteration: 2 });
    expect(nodes.get('a')!.status).toBe('passed');
    expect(nodes.get('b')).toMatchObject({ status: 'running', phase: 'human_work', round: 1 });
    expect(loops.get('b')).toMatchObject({ status: 'running', iteration: 1, count: 1 });

    pass(ctx, 'b');
    advanceLoops(ctx);
    expect(loops.get('b')!.status).toBe('passed');
    expect([...nodes.values()].every((node) => node.status === 'passed')).toBe(true);
  });

  it('releases a handoff only once the whole source workflow has passed', () => {
    const { ctx, nodes } = setup();
    startProjectNodes(ctx);
    pass(ctx, 'a');
    // onNodePassed runs before the loop settles; the cross-segment edge is held.
    expect(nodes.get('b')!.status).toBe('not_run');
  });

  it('resumes the current iteration when the owner retries a node in a passed loop', () => {
    const { ctx, nodes, loops } = setup();
    startProjectNodes(ctx);
    pass(ctx, 'a');
    advanceLoops(ctx);
    pass(ctx, 'a');
    advanceLoops(ctx);
    pass(ctx, 'b');
    advanceLoops(ctx);
    expect(loops.get('a')!.status).toBe('passed');

    applyRetry(ctx, 'a', { by: 'owner', resetCoordinatorBudget: true });
    expect(loops.get('a')).toMatchObject({ status: 'running', iteration: 2 });
    expect(nodes.get('a')).toMatchObject({ status: 'running', phase: 'human_work', round: 3 });
    expect(nodes.get('b')!.status).toBe('not_run');
    expect(loops.get('b')!.status).toBe('running');

    pass(ctx, 'a');
    advanceLoops(ctx);
    pass(ctx, 'b');
    advanceLoops(ctx);
    expect([...nodes.values()].every((node) => node.status === 'passed')).toBe(true);
  });

  it('clears a stopped loop when the owner retries a node in its segment', () => {
    const { ctx, nodes, loops } = setup();
    startProjectNodes(ctx);
    const a = nodes.get('a')!;
    a.status = 'failed';
    a.failure_reason = 'loop_stopped';
    loops.get('a')!.status = 'failed';
    loops.get('a')!.failure_reason = 'loop_stopped';

    applyRetry(ctx, 'a', { by: 'owner', resetCoordinatorBudget: true });
    expect(loops.get('a')).toMatchObject({
      status: 'running',
      failure_reason: null,
      iteration: 1,
    });
    expect(nodes.get('a')).toMatchObject({ status: 'running', phase: 'human_work' });
  });
});
