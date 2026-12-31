import { describe, expect, it } from 'vitest';
import type { AgentState, ProjectWorkflow } from '@brook/contracts';
import { analyzeGraph } from '../src/workflow.js';
import {
  advanceLoops,
  applyRetry,
  passAgent,
  startProjectAgents,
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

function initialAgent(agentId: string): AgentState {
  return {
    schema: 'agent-state/v1',
    agent_id: agentId,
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
    paused: null,
    resume_session_ref: null,
    last_decision: null,
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

function twoSegmentWorkflow(): ProjectWorkflow {
  return {
    schema: 'workflow/v1',
    name: 'Loop handoff test',
    agents: [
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
    workflow.agents.map((agent) => agent.id),
    workflow.edges,
  )!;
  const agents = new Map<string, AgentState>();
  for (const def of workflow.agents) agents.set(def.id, initialAgent(def.id));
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
    agents,
    loops,
    probe: new MockProbe(),
    now: () => '2026-01-01T00:00:00.000Z',
    emit: (type, _nodeId, data) => {
      events.push({ type, ...(data ? { data } : {}) });
    },
  };
  return { ctx, agents, loops, events };
}

function pass(ctx: EngineContext, id: string) {
  passAgent(ctx, ctx.agents.get(id)!, 'owner_submit');
}

describe('workflow-level loops', () => {
  it('reruns every agent and releases a handoff only after the final iteration', () => {
    const { ctx, agents, loops } = setup();
    startProjectAgents(ctx);
    expect(loops.get('a')).toMatchObject({ status: 'running', iteration: 1, count: 2 });
    expect(agents.get('a')).toMatchObject({ status: 'running', phase: 'human_work', round: 1 });
    expect(agents.get('b')!.status).toBe('not_run');

    pass(ctx, 'a');
    advanceLoops(ctx);
    expect(loops.get('a')).toMatchObject({ status: 'running', iteration: 2 });
    expect(agents.get('a')).toMatchObject({ status: 'running', phase: 'human_work', round: 2 });
    // The A -> B handoff stays held after the first iteration completes.
    expect(agents.get('b')!.status).toBe('not_run');

    pass(ctx, 'a');
    advanceLoops(ctx);
    expect(loops.get('a')).toMatchObject({ status: 'passed', iteration: 2 });
    expect(agents.get('a')!.status).toBe('passed');
    expect(agents.get('b')).toMatchObject({ status: 'running', phase: 'human_work', round: 1 });
    expect(loops.get('b')).toMatchObject({ status: 'running', iteration: 1, count: 1 });

    pass(ctx, 'b');
    advanceLoops(ctx);
    expect(loops.get('b')!.status).toBe('passed');
    expect([...agents.values()].every((agent) => agent.status === 'passed')).toBe(true);
  });

  it('releases a handoff only once the whole source workflow has passed', () => {
    const { ctx, agents } = setup();
    startProjectAgents(ctx);
    pass(ctx, 'a');
    // onAgentPassed runs before the loop settles; the cross-segment edge is held.
    expect(agents.get('b')!.status).toBe('not_run');
  });

  it('resumes the current iteration when the owner retries an agent in a passed loop', () => {
    const { ctx, agents, loops } = setup();
    startProjectAgents(ctx);
    pass(ctx, 'a');
    advanceLoops(ctx);
    pass(ctx, 'a');
    advanceLoops(ctx);
    pass(ctx, 'b');
    advanceLoops(ctx);
    expect(loops.get('a')!.status).toBe('passed');

    applyRetry(ctx, 'a', { by: 'owner', resetCoordinatorBudget: true });
    expect(loops.get('a')).toMatchObject({ status: 'running', iteration: 2 });
    expect(agents.get('a')).toMatchObject({ status: 'running', phase: 'human_work', round: 3 });
    expect(agents.get('b')!.status).toBe('not_run');
    expect(loops.get('b')!.status).toBe('running');

    pass(ctx, 'a');
    advanceLoops(ctx);
    pass(ctx, 'b');
    advanceLoops(ctx);
    expect([...agents.values()].every((agent) => agent.status === 'passed')).toBe(true);
  });

  it('clears a stopped loop when the owner retries an agent in its segment', () => {
    const { ctx, agents, loops } = setup();
    startProjectAgents(ctx);
    const a = agents.get('a')!;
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
    expect(agents.get('a')).toMatchObject({ status: 'running', phase: 'human_work' });
  });
});
