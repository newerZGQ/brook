import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GATE_MAX_RETURNS,
  MAX_GATE_RETURNS,
  type AgentDefinition,
  type AgentState,
  type ProjectWorkflow,
  type WorkflowDefinition,
  type WorkflowLibraryEntry,
} from '@brook/contracts';
import { workflowLibraryEntrySchema } from '@brook/contracts';
import {
  analyzeGraph,
  normalizeWorkflowDefinition,
  resolveWorkflowEntry,
  validateWorkflowDefinition,
} from '../src/workflow.js';
import { compileBlueprint } from '../src/blueprint.js';
import {
  gateEnabledForAgent,
  gateMaxReturns,
  gateReturnBonusForAgent,
  gateReturnsForAgent,
} from '../src/coordinator.js';
import {
  advanceLoops,
  applyRetry,
  beginNewRound,
  blockGate,
  enterGate,
  passAgent,
  propagateReadyAgents,
  setAgentPhase,
  type EngineContext,
  type WorkspaceProbe,
} from '../src/state-machine.js';
import { loopRuntimeForSegment } from '../src/loops.js';
import { deriveProjectStatus } from '../src/projections.js';

function agentDefinition(id: string): AgentDefinition {
  return {
    schema: 'agent/v1',
    id,
    name: id,
    revision: 1,
    pass_method: 'ai_ready',
    inputs: [],
    outputs: [],
    ai: { agent: 'fake', prompt: `Run ${id}.`, skills: [], mcp: [] },
  };
}

function libraryAgents(ids: string[]): Map<string, AgentDefinition> {
  return new Map(ids.map((id) => [id, agentDefinition(id)]));
}

function gateEntry(
  gate?: WorkflowLibraryEntry['coordinator']['gate'],
): WorkflowLibraryEntry {
  return workflowLibraryEntrySchema.parse({
    schema: 'workflow-definition/v2',
    id: 'gate-flow',
    name: 'Gate Flow',
    revision: 1,
    agents: ['implementer', 'reviewer', 'commit'],
    edges: [
      { from: 'implementer', to: 'reviewer' },
      { from: 'reviewer', to: 'commit' },
    ],
    coordinator: {
      agent: 'fake',
      prompt: 'Decide whether the completed agent may continue.',
      ...(gate ? { gate } : {}),
    },
  });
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
    updated_at: '2027-01-01T00:00:00.000Z',
  };
}

const probe: WorkspaceProbe = {
  inputsSatisfied: () => true,
  parametersSatisfied: () => true,
};

function gateWorkflow(gate: { enabled: boolean; max_returns: number } = { enabled: true, max_returns: 3 }) {
  const definition: WorkflowDefinition = {
    schema: 'workflow-definition/v1',
    id: 'gate-flow',
    name: 'Gate Flow',
    revision: 1,
    agents: ['implementer', 'reviewer', 'commit'].map((id) => ({
      id,
      title: id,
      pass_method: 'ai_ready' as const,
      inputs: [],
      outputs: [],
      ai: { agent: 'fake', prompt: `Run ${id}`, skills: [], mcp: [] },
    })),
    edges: [
      { from: 'implementer', to: 'reviewer' },
      { from: 'reviewer', to: 'commit' },
    ],
    coordinator: {
      agent: 'fake',
      prompt: 'Decide whether the completed agent may continue.',
      gate,
    },
  };
  const workflow: ProjectWorkflow = normalizeWorkflowDefinition(definition);
  const graph = analyzeGraph(
    workflow.agents.map((agent) => agent.id),
    workflow.edges,
  )!;
  const agents = new Map<string, AgentState>();
  for (const def of workflow.agents) agents.set(def.id, initialAgent(def.id));
  const loops = new Map([
    [
      'main',
      loopRuntimeForSegment('main', workflow.loops?.[0], '2027-01-01T00:00:00.000Z'),
    ],
  ]);
  const events: Array<{ type: string; agentId?: string; data?: Record<string, unknown> }> = [];
  const ctx: EngineContext = {
    workflow,
    graph,
    agents,
    loops,
    probe,
    now: () => '2027-01-01T00:00:00.000Z',
    emit: (type, agentId, data) => {
      events.push({ type, agentId, data });
    },
  };
  return { ctx, workflow, agents, loops, events };
}

describe('coordinator gate validation (FR-1)', () => {
  it('accepts an enabled gate and fills the default max_returns', () => {
    const parsed = gateEntry({ enabled: true });
    expect(parsed.coordinator.gate).toEqual({
      enabled: true,
      max_returns: DEFAULT_GATE_MAX_RETURNS,
    });
    const outcome = resolveWorkflowEntry(
      {
        ...gateEntry({ enabled: true }),
        coordinator: { agent: 'fake', prompt: 'Decide.', gate: { enabled: true } },
      },
      libraryAgents(['implementer', 'reviewer', 'commit']),
    );
    expect(outcome.result.valid).toBe(true);
    expect(outcome.result.errors).toEqual([]);
    expect(outcome.workflow?.coordinator?.gate?.max_returns).toBe(DEFAULT_GATE_MAX_RETURNS);
  });

  it('rejects out-of-range and non-integer max_returns with gate_max_returns_invalid', () => {
    for (const max_returns of [0, -1, 1.5, MAX_GATE_RETURNS + 1]) {
      const outcome = validateWorkflowDefinition({
        schema: 'workflow-definition/v1',
        id: 'gate-invalid',
        name: 'Gate Invalid',
        revision: 1,
        agents: ['implementer', 'reviewer'].map((id) => ({
          id,
          title: id,
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [],
          ai: { agent: 'fake', prompt: `Run ${id}` },
        })),
        edges: [{ from: 'implementer', to: 'reviewer' }],
        coordinator: {
          agent: 'fake',
          prompt: 'Decide.',
          gate: { enabled: true, max_returns },
        },
      });
      expect(outcome.result.valid).toBe(false);
      expect(
        outcome.result.errors.some(
          (issue) =>
            issue.code === 'gate_max_returns_invalid' && issue.severity === 'error',
        ),
      ).toBe(true);
    }
  });

  it('warns with gate_no_upstream when every agent is an entry agent', () => {
    const outcome = validateWorkflowDefinition({
      schema: 'workflow-definition/v1',
      id: 'gate-no-upstream',
      name: 'Gate No Upstream',
      revision: 1,
      agents: [
        {
          id: 'only',
          title: 'Only',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [],
          ai: { agent: 'fake', prompt: 'Run' },
        },
      ],
      edges: [],
      coordinator: {
        agent: 'fake',
        prompt: 'Decide.',
        gate: { enabled: true, max_returns: 3 },
      },
    });
    expect(outcome.result.valid).toBe(true);
    expect(
      outcome.result.warnings.some(
        (issue) => issue.code === 'gate_no_upstream' && issue.severity === 'warning',
      ),
    ).toBe(true);
  });

  it('reports gate_without_coordinator when gate is enabled without a coordinator', () => {
    const outcome = validateWorkflowDefinition({
      schema: 'workflow-definition/v1',
      id: 'gate-no-coordinator',
      name: 'Gate Without Coordinator',
      revision: 1,
      agents: [
        {
          id: 'only',
          title: 'Only',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [],
          ai: { agent: 'fake', prompt: 'Run' },
        },
      ],
      edges: [],
      gate: { enabled: true },
    });
    expect(outcome.result.valid).toBe(false);
    expect(outcome.result.errors.some((issue) => issue.code === 'gate_without_coordinator')).toBe(
      true,
    );
  });

  it('leaves workflows without a gate unchanged and keeps edges acyclic', () => {
    const entry = gateEntry();
    expect(entry.coordinator.gate).toBeUndefined();
    const agents = libraryAgents(['implementer', 'reviewer', 'commit']);
    const resolved = resolveWorkflowEntry(entry, agents);
    expect(resolved.result.valid).toBe(true);
    const normalized = normalizeWorkflowDefinition(resolved.workflow!);
    expect('gate' in (normalized.coordinators[0] ?? {})).toBe(false);
    expect(gateEnabledForAgent(normalized, normalized.agents[0]!)).toBe(false);

    const cyclic = validateWorkflowDefinition({
      schema: 'workflow-definition/v1',
      id: 'gate-cycle',
      name: 'Gate Cycle',
      revision: 1,
      agents: ['implementer', 'reviewer'].map((id) => ({
        id,
        title: id,
        pass_method: 'ai_ready',
        inputs: [],
        outputs: [],
        ai: { agent: 'fake', prompt: `Run ${id}` },
      })),
      edges: [
        { from: 'implementer', to: 'reviewer' },
        { from: 'reviewer', to: 'implementer' },
      ],
      coordinator: {
        agent: 'fake',
        prompt: 'Decide.',
        gate: { enabled: true, max_returns: 3 },
      },
    });
    expect(cyclic.result.errors.some((issue) => issue.code === 'cycle_or_invalid_graph')).toBe(true);
  });

  it('normalizes gate defaults for hand-built definitions', () => {
    const { workflow } = gateWorkflow({ enabled: true, max_returns: 5 });
    expect(workflow.coordinators[0]?.gate).toEqual({ enabled: true, max_returns: 5 });
    expect(gateEnabledForAgent(workflow, workflow.agents[0]!)).toBe(true);
    const quota = {
      gate_returns: { reviewer: 1, commit: 4 },
      gate_return_bonus: { reviewer: 2 },
    };
    expect(gateReturnsForAgent(quota, 'reviewer')).toBe(1);
    expect(gateReturnsForAgent(quota, 'implementer')).toBe(0);
    expect(gateReturnBonusForAgent(quota, 'reviewer')).toBe(2);
    expect(gateReturnBonusForAgent(quota, 'commit')).toBe(0);
    // Per triggering agent: each agent has its own limit and its own reopen bonus.
    expect(gateMaxReturns(workflow.coordinators[0]!, 'reviewer', quota)).toBe(7);
    expect(gateMaxReturns(workflow.coordinators[0]!, 'commit', quota)).toBe(5);
  });

  it('keeps the gate on the compiled blueprint coordinator (AC-1.5)', () => {
    const definition: WorkflowDefinition = {
      schema: 'workflow-definition/v1',
      id: 'gate-segment',
      name: 'Gate Segment',
      revision: 1,
      agents: ['implementer', 'reviewer'].map((id) => ({
        id,
        title: id,
        pass_method: 'ai_ready' as const,
        inputs: [],
        outputs: [],
        ai: { agent: 'fake', prompt: `Run ${id}`, skills: [], mcp: [] },
      })),
      edges: [{ from: 'implementer', to: 'reviewer' }],
      coordinator: {
        agent: 'fake',
        prompt: 'Decide.',
        gate: { enabled: true, max_returns: 4 },
      },
    };
    const compilation = compileBlueprint(
      {
        schema: 'blueprint/v2',
        id: 'gate-blueprint',
        name: 'Gate Blueprint',
        revision: 1,
        segments: [{ key: 'main', workflow_id: 'gate-segment' }],
        handoffs: [],
      },
      [{ key: 'main', workflow: definition }],
    );
    expect(compilation.result.valid).toBe(true);
    expect(compilation.workflow?.coordinators[0]?.gate).toEqual({
      enabled: true,
      max_returns: 4,
    });
  });
});

describe('coordinator gate state machine (FR-2 / FR-3 / FR-4)', () => {
  it('enters awaiting_gate idempotently and blocks downstream activation', () => {
    const { ctx, agents, events } = gateWorkflow();
    beginNewRound(ctx, agents.get('implementer')!, { reason: 'start' });
    const implementer = agents.get('implementer')!;
    implementer.ai.completed_round = implementer.round;
    setAgentPhase(ctx, implementer, 'ai_drafting', null);
    enterGate(ctx, implementer, 3, { attempt: 1 });
    enterGate(ctx, implementer, 3, { attempt: 1 });
    expect(implementer.status).toBe('running');
    expect(implementer.phase).toBe('awaiting_gate');
    expect(implementer.gate).toMatchObject({
      role: null,
      returns: 0,
      max_returns: 3,
      blocked_reason: null,
    });
    expect(events.filter((event) => event.type === 'agent.gate.requested')).toHaveLength(1);
    propagateReadyAgents(ctx);
    expect(agents.get('reviewer')!.status).toBe('not_run');
    expect(deriveProjectStatus(agents.values())).toBe('running');
  });

  it('passes the node with by=gate and clears its gate block', () => {
    const { ctx, agents, events } = gateWorkflow();
    beginNewRound(ctx, agents.get('implementer')!, { reason: 'start' });
    const implementer = agents.get('implementer')!;
    enterGate(ctx, implementer, 3, { attempt: 1 });
    passAgent(ctx, implementer, 'gate', { gate: 'coordinator' });
    expect(implementer.status).toBe('passed');
    expect(implementer.gate).toBeUndefined();
    expect(
      events.some(
        (event) => event.type === 'agent.passed' && event.data?.by === 'gate',
      ),
    ).toBe(true);
    expect(agents.get('reviewer')!.status).toBe('running');
  });

  it('marks requester and target roles on a gate return and resets downstream', () => {
    const { ctx, agents, events } = gateWorkflow();
    beginNewRound(ctx, agents.get('implementer')!, { reason: 'start' });
    const implementer = agents.get('implementer')!;
    const reviewer = agents.get('reviewer')!;
    passAgent(ctx, implementer, 'ai_ready');
    expect(reviewer.status).toBe('running');
    beginNewRound(ctx, reviewer, { reason: 'start' });
    enterGate(ctx, reviewer, 3, { attempt: 1 });
    applyRetry(ctx, 'implementer', {
      by: 'coordinator',
      note: 'Fix I-1..I-3 in artifacts/code-review.md',
      resetCoordinatorBudget: false,
      gateReturn: { requesterId: 'reviewer', returns: 1, maxReturns: 3 },
    });
    expect(implementer.status).toBe('running');
    expect(implementer.round).toBe(2);
    expect(implementer.gate).toMatchObject({
      role: 'target',
      peer_agent_id: 'reviewer',
      returns: 1,
      max_returns: 3,
    });
    expect(implementer.retry_note).toContain('I-1..I-3');
    expect(reviewer.status).toBe('not_run');
    expect(reviewer.gate).toMatchObject({
      role: 'requester',
      peer_agent_id: 'implementer',
      returns: 1,
      max_returns: 3,
    });
    expect(events.some((event) => event.type === 'agent.retried')).toBe(true);
  });

  it('blocks the gate without failing the agent', () => {
    const { ctx, agents, events } = gateWorkflow();
    beginNewRound(ctx, agents.get('reviewer')!, { reason: 'start' });
    const reviewer = agents.get('reviewer')!;
    enterGate(ctx, reviewer, 3, { attempt: 1 });
    blockGate(ctx, reviewer, 'max_returns_reached');
    expect(reviewer.status).toBe('running');
    expect(reviewer.phase).toBe('awaiting_gate');
    expect(reviewer.failure_reason).toBeNull();
    expect(reviewer.gate?.blocked_reason).toBe('max_returns_reached');
    expect(
      events.some(
        (event) =>
          event.type === 'agent.gate.blocked' &&
          event.data?.blocked_reason === 'max_returns_reached',
      ),
    ).toBe(true);
    expect(events.some((event) => event.type === 'agent.failed')).toBe(false);
  });

  it('resets gate counters when a loop advances to its next iteration', () => {
    const { ctx, workflow, agents, loops } = gateWorkflow();
    const loop = loops.get('main')!;
    loop.count = 2;
    loop.status = 'running';
    loop.iteration = 1;
    loop.gate_returns = { reviewer: 2, commit: 1 };
    loop.gate_consultations = 4;
    loop.gate_return_bonus = { reviewer: 1 };
    for (const def of workflow.agents) {
      const agent = agents.get(def.id)!;
      agent.status = 'passed';
      agent.gate = {
        role: 'target',
        peer_agent_id: 'other',
        returns: 2,
        max_returns: 4,
        blocked_reason: null,
      };
    }
    advanceLoops(ctx);
    expect(loop.iteration).toBe(2);
    expect(loop.gate_returns).toEqual({});
    expect(loop.gate_consultations).toBe(0);
    expect(loop.gate_return_bonus).toEqual({});
    expect(agents.get('implementer')!.gate).toBeUndefined();
  });

  it('keeps an independent return quota per triggering agent', () => {
    const { ctx, agents, loops } = gateWorkflow();
    const loop = loops.get('main')!;
    // One agent already used its whole quota; another agent has used nothing.
    loop.gate_returns = { reviewer: 3 };
    loop.gate_return_bonus = { reviewer: 1, commit: 2 };
    const reviewer = agents.get('reviewer')!;
    const commit = agents.get('commit')!;
    beginNewRound(ctx, reviewer, { reason: 'start' });
    enterGate(ctx, reviewer, gateMaxReturns(ctx.workflow.coordinators[0]!, 'reviewer', loop));
    expect(reviewer.gate).toMatchObject({ returns: 3, max_returns: 4 });
    blockGate(ctx, reviewer, 'max_returns_reached');
    expect(reviewer.gate).toMatchObject({ returns: 3, max_returns: 4 });

    beginNewRound(ctx, commit, { reason: 'start' });
    enterGate(ctx, commit, gateMaxReturns(ctx.workflow.coordinators[0]!, 'commit', loop));
    // The commit agent's own quota is untouched by the reviewer's exhaustion.
    expect(commit.gate).toMatchObject({ returns: 0, max_returns: 5 });
  });
});
