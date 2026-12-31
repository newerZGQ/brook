import { describe, expect, it } from 'vitest';
import type { AgentState, ProjectWorkflow } from '@brook/contracts';
import { REQUIREMENTS_DEVELOPMENT_WORKFLOW } from '../src/builtin-workflow.js';
import { BUILTIN_AGENTS } from '../src/builtin-agents.js';
import {
  resolveWorkflowEntry,
  projectWorkflowFromWorkflow,
  analyzeGraph,
} from '../src/workflow.js';
import {
  applyRetry,
  beginNewRound,
  isHumanLocked,
  onAgentPassed,
  passAgent,
  startProjectAgents,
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

function setup() {
  const agentsById = new Map(BUILTIN_AGENTS.map((agent) => [agent.id, agent]));
  const outcome = resolveWorkflowEntry(REQUIREMENTS_DEVELOPMENT_WORKFLOW, agentsById);
  expect(outcome.result.valid).toBe(true);
  const workflow: ProjectWorkflow = projectWorkflowFromWorkflow(outcome.workflow!);
  const graph = analyzeGraph(
    workflow.agents.map((n) => n.id),
    workflow.edges,
  )!;
  const agents = new Map<string, AgentState>();
  for (const def of workflow.agents) agents.set(def.id, initialAgent(def.id));
  const loops = new Map([
    ['main', loopRuntimeForSegment('main', workflow.loops?.[0], '2026-01-01T00:00:00.000Z')],
  ]);
  const events: Array<{ type: string; agentId?: string }> = [];
  const probe = new MockProbe();
  const ctx: EngineContext = {
    workflow,
    graph,
    agents,
    loops,
    probe,
    now: () => '2026-01-01T00:00:00.000Z',
    emit: (type, agentId) => {
      events.push({ type, agentId });
    },
  };
  return { ctx, agents, probe, events };
}

function pass(ctx: EngineContext, id: string, by: 'owner' | 'ai_ready' | 'owner_submit' = 'owner') {
  passAgent(ctx, ctx.agents.get(id)!, by);
}

function runToFinalApproval(ctx: EngineContext) {
  startProjectAgents(ctx);
  pass(ctx, 'requirement-intake', 'owner_submit');
  pass(ctx, 'prd-draft', 'ai_ready');
  pass(ctx, 'prd-review');
  pass(ctx, 'technical-design', 'ai_ready');
  pass(ctx, 'technical-review');
}

describe('workflow state machine', () => {
  it('starts only the entry agent and gates downstream agents', () => {
    const { ctx, agents } = setup();
    startProjectAgents(ctx);
    expect(agents.get('requirement-intake')!.status).toBe('running');
    expect(agents.get('requirement-intake')!.round).toBe(1);
    expect(agents.get('requirement-intake')!.phase).toBe('human_work');
    expect(agents.get('prd-draft')!.status).toBe('not_run');
    expect(agents.get('prd-draft')!.round).toBe(0);
  });

  it('activates AI agents automatically after upstream submissions', () => {
    const { ctx, agents } = setup();
    startProjectAgents(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    const draft = agents.get('prd-draft')!;
    expect(draft.status).toBe('running');
    expect(draft.round).toBe(1);
    expect(draft.phase).toBe('ai_drafting');
  });

  it('moves review agents to awaiting_review after AI and propagates approval', () => {
    const { ctx, agents } = setup();
    startProjectAgents(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    pass(ctx, 'prd-draft', 'ai_ready');
    const review = agents.get('prd-review')!;
    expect(review.status).toBe('running');
    expect(review.round).toBe(1);
    expect(review.phase).toBe('awaiting_review');
    pass(ctx, 'prd-review');
    expect(agents.get('technical-design')!.phase).toBe('ai_drafting');
  });

  it('fails before start when required inputs are missing', () => {
    const { ctx, agents, probe } = setup();
    probe.missing.add('requirement-intake');
    startProjectAgents(ctx);
    const agent = agents.get('requirement-intake')!;
    expect(agent.status).toBe('failed');
    expect(agent.failure_reason).toBe('missing_inputs');
    expect(agent.phase).toBeNull();
  });

  it('fails before start when required string parameters are missing', () => {
    const { ctx, agents, probe } = setup();
    probe.missingParams.add('prd-draft');
    startProjectAgents(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    const agent = agents.get('prd-draft')!;
    expect(agent.status).toBe('failed');
    expect(agent.failure_reason).toBe('missing_inputs');
    expect(agent.phase).toBeNull();
  });

  it('retries the target and resets all reachable downstream agents', () => {
    const { ctx, agents, events } = setup();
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
    const draft = agents.get('prd-draft')!;
    expect(draft.status).toBe('running');
    expect(draft.round).toBe(2);
    expect(draft.phase).toBe('ai_drafting');
    expect(draft.retry_note).toBe('Fix the missing section.');
    for (const id of ['prd-review', 'technical-design', 'technical-review', 'final-approval']) {
      const agent = agents.get(id)!;
      expect(agent.status).toBe('not_run');
      expect(agent.round).toBe(1);
      expect(agent.failure_reason).toBeNull();
      expect(agent.retry_note).toBeNull();
    }
    expect(agents.get('requirement-intake')!.status).toBe('passed');
    expect(events.filter((event) => event.type === 'agent.retried')).toHaveLength(5);

    pass(ctx, 'prd-draft', 'ai_ready');
    expect(agents.get('prd-review')!.status).toBe('running');
    expect(agents.get('prd-review')!.round).toBe(2);
    expect(agents.get('prd-review')!.phase).toBe('awaiting_review');
  });

  it('retries a passed agent and leaves never-run descendants untouched', () => {
    const { ctx, agents } = setup();
    startProjectAgents(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    pass(ctx, 'prd-draft', 'ai_ready');
    pass(ctx, 'prd-review');

    const affected = applyRetry(ctx, 'prd-draft', {
      by: 'owner',
      resetCoordinatorBudget: true,
    });
    expect(affected).toEqual(['prd-draft', 'prd-review', 'technical-design']);
    expect(agents.get('prd-draft')!.status).toBe('running');
    expect(agents.get('prd-draft')!.round).toBe(2);
    expect(agents.get('prd-review')!.status).toBe('not_run');
    expect(agents.get('technical-design')!.status).toBe('not_run');
    expect(agents.get('technical-review')!.status).toBe('not_run');
    expect(agents.get('technical-review')!.round).toBe(0);
  });

  it('retry clears human decision locks and resets coordinator budgets only for owner retries', () => {
    const { ctx, agents } = setup();
    runToFinalApproval(ctx);
    pass(ctx, 'final-approval');
    const design = agents.get('technical-design')!;
    design.status = 'failed';
    design.failure_reason = 'agent_failed';
    design.phase = null;
    design.coordinator.calls = 2;
    design.coordinator.tokens = 50;
    expect(isHumanLocked(design)).toBe(false);
    design.failure_reason = 'rejected';
    expect(isHumanLocked(design)).toBe(true);

    const review = agents.get('technical-review')!;
    review.status = 'failed';
    review.failure_reason = 'rejected';
    review.coordinator.calls = 2;
    review.coordinator.tokens = 50;

    applyRetry(ctx, 'technical-design', {
      by: 'coordinator',
      resetCoordinatorBudget: false,
    });
    expect(agents.get('technical-design')!.status).toBe('running');
    expect(agents.get('technical-design')!.coordinator.calls).toBe(2);
    expect(agents.get('technical-design')!.coordinator.tokens).toBe(50);
    expect(agents.get('technical-review')!.status).toBe('not_run');
    expect(isHumanLocked(agents.get('technical-review')!)).toBe(false);
    expect(agents.get('technical-review')!.coordinator.calls).toBe(2);
    expect(agents.get('technical-review')!.coordinator.tokens).toBe(50);

    agents.get('technical-design')!.status = 'failed';
    agents.get('technical-design')!.failure_reason = 'rejected';
    agents.get('technical-design')!.coordinator.calls = 2;
    agents.get('technical-design')!.coordinator.tokens = 50;
    applyRetry(ctx, 'technical-design', {
      by: 'owner',
      resetCoordinatorBudget: true,
    });
    expect(agents.get('technical-design')!.status).toBe('running');
    expect(agents.get('technical-design')!.coordinator.calls).toBe(0);
    expect(agents.get('technical-design')!.coordinator.tokens).toBe(0);
    expect(agents.get('technical-review')!.coordinator.calls).toBe(0);
    expect(agents.get('technical-review')!.coordinator.tokens).toBe(0);
  });

  it('leaves the target waiting when its predecessors have not passed', () => {
    const { ctx, agents } = setup();
    startProjectAgents(ctx);
    const draft = agents.get('prd-draft')!;
    draft.status = 'failed';
    draft.failure_reason = 'agent_failed';
    draft.round = 1;

    applyRetry(ctx, 'prd-draft', { by: 'owner', resetCoordinatorBudget: true });
    expect(agents.get('prd-draft')!.status).toBe('not_run');
    expect(agents.get('prd-draft')!.round).toBe(1);
  });

  it('clears the coordinator budget when an agent passes', () => {
    const { ctx, agents } = setup();
    startProjectAgents(ctx);
    const agent = agents.get('requirement-intake')!;
    agent.coordinator.calls = 2;
    agent.coordinator.tokens = 50;
    pass(ctx, 'requirement-intake', 'owner_submit');
    expect(agents.get('requirement-intake')!.coordinator.calls).toBe(0);
    expect(agents.get('requirement-intake')!.coordinator.tokens).toBe(0);
  });

  it('does not activate not_run agents whose predecessors are not all passed', () => {
    const { ctx, agents } = setup();
    startProjectAgents(ctx);
    pass(ctx, 'requirement-intake', 'owner_submit');
    onAgentPassed(ctx, 'requirement-intake');
    expect(agents.get('technical-design')!.status).toBe('not_run');
  });

  it('has no round limit', () => {
    const { ctx, agents } = setup();
    const agent = agents.get('requirement-intake')!;
    agent.round = 99;
    agent.status = 'failed';
    agent.failure_reason = 'agent_failed';
    expect(beginNewRound(ctx, agent, { reason: 'retry' })).toBe(true);
    expect(agent.status).toBe('running');
    expect(agent.round).toBe(100);
  });
});
