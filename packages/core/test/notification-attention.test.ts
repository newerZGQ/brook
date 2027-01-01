import { describe, expect, it } from 'vitest';
import type {
  AgentQuestion,
  AgentState,
  ProjectWorkflow,
  WorkflowAgent,
} from '@brook/contracts';
import { analyzeGraph, type WorkflowGraphInfo } from '../src/workflow.js';
import type { ProjectSnapshot } from '../src/project-actor.js';
import { buildInbox } from '../src/projections.js';
import { deriveAttention, type AttentionProjectInput } from '../src/notifications/attention.js';
import {
  buildNotificationLink,
  buildOutboundNotification,
  kindLabel,
  truncateText,
} from '../src/notifications/render.js';

function agentState(overrides: Partial<AgentState>): AgentState {
  return {
    schema: 'agent-state/v1',
    agent_id: 'a',
    status: 'running',
    round: 1,
    phase: null,
    revision: 1,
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
    ...overrides,
  } as AgentState;
}

function question(
  id: string,
  agentId: string,
  text: string,
  status: AgentQuestion['status'],
): AgentQuestion {
  return {
    schema: 'agent-question/v1',
    id,
    agent_id: agentId,
    round: 1,
    attempt_id: 'attempt-1',
    attempt: 1,
    seq: 1,
    question: text,
    status,
    asked_at: '2026-01-01T00:00:00.000Z',
    answer: null,
    answered_at: null,
    answered_by: null,
    closed_at: null,
    close_reason: null,
  } as AgentQuestion;
}

function workflowAgent(overrides: Partial<WorkflowAgent> & { id: string; title: string }): WorkflowAgent {
  return {
    pass_method: 'ai_ready',
    inputs: [],
    outputs: [],
    ...overrides,
  } as WorkflowAgent;
}

interface ProjectOptions {
  projectId?: string;
  projectName?: string;
  paused?: boolean;
  corrupt?: boolean;
  agents: WorkflowAgent[];
  states: Record<string, AgentState>;
  questions?: Record<string, AgentQuestion[]>;
  coordinators?: unknown[];
  loops?: Array<{ segment: string; status?: string; coordinator_calls?: number; coordinator_tokens?: number; budget?: { max_calls?: number; max_tokens?: number } }>;
}

function makeProject(options: ProjectOptions): AttentionProjectInput {
  const projectId = options.projectId ?? 'prj1';
  const workflow = {
    agents: options.agents,
    edges: [],
    coordinators: options.coordinators ?? [],
    loops: [],
  } as unknown as ProjectWorkflow;
  const snapshot = {
    project: {
      id: projectId,
      name: options.projectName ?? 'Demo Project',
      paused_at: options.paused ? '2026-01-01T00:00:00.000Z' : null,
    },
    workflow,
    agents: options.states,
    loops: (options.loops ?? []).map((loop) => ({
      segment: loop.segment,
      iteration: 0,
      status: loop.status ?? 'running',
      failure_reason: null,
      coordinator_calls: loop.coordinator_calls ?? 0,
      coordinator_tokens: loop.coordinator_tokens ?? 0,
      updated_at: '2026-01-01T00:00:00.000Z',
      count: 1,
      ...(loop.budget ? { budget: loop.budget } : {}),
    })),
    comments: {},
    questions: options.questions ?? {},
    inbox: { schema: 'inbox/v1', generated_at: 'now', items: [] },
    status: 'running',
    corrupt: options.corrupt ?? false,
  } as unknown as ProjectSnapshot;
  const graph: WorkflowGraphInfo =
    analyzeGraph(options.agents.map((agent) => agent.id), []) ?? {
      agentIds: options.agents.map((agent) => agent.id),
      entryIds: [],
      terminalIds: [],
      preds: new Map(),
      succs: new Map(),
      downstream: new Map(),
      ancestors: new Map(),
      topo: [],
    };
  return { snapshot, graph, isCoordinatorPending: () => false };
}

const NOW = '2027-01-01T00:00:00.000Z';

describe('deriveAttention', () => {
  it('AC-1: derives an agent_question whose itemId matches buildInbox and is stable', () => {
    const agentDef = workflowAgent({ id: 'intake', title: 'Intake' });
    const project = makeProject({
      agents: [agentDef],
      states: {
        intake: agentState({ agent_id: 'intake', phase: 'awaiting_answer', round: 3 }),
      },
      questions: { intake: [question('q1', 'intake', 'Which region?', 'open')] },
    });
    const first = deriveAttention({ projects: [project], now: NOW });
    const second = deriveAttention({ projects: [project], now: NOW });
    expect(first).toHaveLength(1);
    expect(first[0]!.kind).toBe('agent_question');
    expect(first[0]!.itemId).toBe('prj1:intake:question:q1');
    expect(second[0]!.itemId).toBe(first[0]!.itemId);

    const inbox = buildInbox(
      project.snapshot.project,
      project.snapshot.workflow,
      new Map(Object.entries(project.snapshot.agents)),
      NOW,
      new Map(Object.entries(project.snapshot.questions)),
    );
    expect(inbox.items[0]!.id).toBe(first[0]!.itemId);
    expect(first[0]!.detail).toEqual({
      kind: 'agent_question',
      questionId: 'q1',
      questionText: 'Which region?',
    });
  });

  it('AC-2: derives review_due and draft_ready with inbox-compatible ids', () => {
    const project = makeProject({
      agents: [
        workflowAgent({ id: 'rev', title: 'Review', pass_method: 'review' }),
        workflowAgent({
          id: 'draft',
          title: 'Draft',
          pass_method: 'owner_submit',
          ai: { agent: 'fake', prompt: 'p', skills: [], mcp: [] } as never,
        }),
      ],
      states: {
        rev: agentState({ agent_id: 'rev', phase: 'awaiting_review', round: 2 }),
        draft: agentState({
          agent_id: 'draft',
          phase: 'human_work',
          round: 4,
          ai: { attempt: 1, completed_round: 4, active_attempt_id: null },
        }),
      },
    });
    const items = deriveAttention({ projects: [project], now: NOW });
    expect(items.map((item) => [item.kind, item.itemId])).toEqual([
      ['review_due', 'prj1:rev:review:2'],
      ['draft_ready', 'prj1:draft:draft:4'],
    ]);
  });

  it('AC-3: is pure — the snapshot is unchanged and no events are produced', () => {
    const project = makeProject({
      agents: [workflowAgent({ id: 'intake', title: 'Intake' })],
      states: { intake: agentState({ agent_id: 'intake', phase: 'awaiting_answer' }) },
      questions: { intake: [question('q1', 'intake', 'Question?', 'open')] },
    });
    const before = JSON.stringify(project.snapshot);
    const items = deriveAttention({ projects: [project], now: NOW });
    expect(items).toHaveLength(1);
    expect(JSON.stringify(project.snapshot)).toBe(before);
  });

  it('AC-4: derives waiting_for_worker with the waiting:round id', () => {
    const project = makeProject({
      agents: [workflowAgent({ id: 'worker', title: 'Worker' })],
      states: {
        worker: agentState({
          agent_id: 'worker',
          phase: 'waiting_for_worker',
          waiting_reason: 'worker_unavailable',
          round: 2,
        }),
      },
    });
    const items = deriveAttention({ projects: [project], now: NOW });
    expect(items).toHaveLength(1);
    expect(items[0]!.kind).toBe('waiting_for_worker');
    expect(items[0]!.itemId).toBe('prj1:worker:waiting:2');
  });

  it('AC-5: suppresses agent_failed while a coordinator is active or queued', () => {
    const active = makeProject({
      agents: [workflowAgent({ id: 'a', title: 'A' })],
      states: {
        a: agentState({
          agent_id: 'a',
          status: 'failed',
          phase: null,
          failure_reason: 'agent_failed',
          coordinator: {
            calls: 1,
            tokens: 0,
            active_attempt_id: 'att-1',
            last_decision: null,
            last_error: null,
          },
        }),
      },
      coordinators: [{ segment: 'main', agent: 'fake', prompt: 'p' }],
    });
    expect(deriveAttention({ projects: [active], now: NOW })).toEqual([]);

    const queued = makeProject({
      agents: [workflowAgent({ id: 'a', title: 'A' })],
      states: {
        a: agentState({
          agent_id: 'a',
          status: 'failed',
          phase: null,
          failure_reason: 'agent_failed',
        }),
      },
      coordinators: [{ segment: 'main', agent: 'fake', prompt: 'p' }],
    });
    queued.isCoordinatorPending = () => true;
    expect(deriveAttention({ projects: [queued], now: NOW })).toEqual([]);
  });

  it('AC-6: notifies agent_failed once the coordinator can no longer auto-retry', () => {
    const base = {
      agents: [workflowAgent({ id: 'a', title: 'A' })],
    };
    const failedState = agentState({
      agent_id: 'a',
      status: 'failed',
      phase: null,
      failure_reason: 'agent_failed',
    });
    const coordinator = { segment: 'main', agent: 'fake', prompt: 'p' };

    // No coordinator at all.
    const noCoordinator = makeProject({ ...base, states: { a: failedState } });
    expect(deriveAttention({ projects: [noCoordinator], now: NOW }).map((i) => i.kind)).toEqual([
      'agent_failed',
    ]);

    // Max calls exhausted.
    const exhausted = makeProject({
      ...base,
      states: {
        a: agentState({
          ...failedState,
          coordinator: { calls: 3, tokens: 0, active_attempt_id: null, last_decision: null, last_error: null },
        }),
      },
      coordinators: [coordinator],
    });
    expect(deriveAttention({ projects: [exhausted], now: NOW }).map((i) => i.itemId)).toEqual([
      'prj1:a:failed:1',
    ]);

    // Last decision was noop.
    const noop = makeProject({
      ...base,
      states: {
        a: agentState({
          ...failedState,
          coordinator: {
            calls: 1,
            tokens: 0,
            active_attempt_id: null,
            last_decision: { action: 'noop', target_agent_id: null, reason: 'no fix', at: NOW },
            last_error: null,
          },
        }),
      },
      coordinators: [coordinator],
    });
    expect(deriveAttention({ projects: [noop], now: NOW }).map((i) => i.kind)).toEqual([
      'agent_failed',
    ]);

    // Coordinator attempt itself failed (last_error set).
    const coordError = makeProject({
      ...base,
      states: {
        a: agentState({
          ...failedState,
          coordinator: {
            calls: 1,
            tokens: 0,
            active_attempt_id: null,
            last_decision: null,
            last_error: { code: 'no_decision', message: 'x', at: NOW },
          },
        }),
      },
      coordinators: [coordinator],
    });
    expect(deriveAttention({ projects: [coordError], now: NOW }).map((i) => i.kind)).toEqual([
      'agent_failed',
    ]);

    // Loop budget exhausted.
    const loopBudget = makeProject({
      ...base,
      states: { a: failedState },
      coordinators: [coordinator],
      loops: [{ segment: 'main', coordinator_calls: 2, budget: { max_calls: 2 } }],
    });
    expect(deriveAttention({ projects: [loopBudget], now: NOW })).toHaveLength(1);

    // coordinatorRetryBlockedBy: a human-locked downstream agent.
    const blocked = makeProject({
      agents: [
        workflowAgent({ id: 'a', title: 'A' }),
        workflowAgent({ id: 'b', title: 'B' }),
      ],
      states: {
        a: agentState({
          ...failedState,
          coordinator: {
            calls: 1,
            tokens: 0,
            active_attempt_id: null,
            last_decision: { action: 'retry', target_agent_id: 'b', reason: 'retry b', at: NOW },
            last_error: null,
          },
        }),
        b: agentState({
          agent_id: 'b',
          status: 'failed',
          failure_reason: 'rejected',
          phase: null,
        }),
      },
      coordinators: [coordinator],
    });
    expect(deriveAttention({ projects: [blocked], now: NOW }).map((i) => i.kind)).toEqual([
      'agent_failed',
    ]);

    // Retry still in progress suppresses the notification.
    const retrying = makeProject({
      agents: [
        workflowAgent({ id: 'a', title: 'A' }),
        workflowAgent({ id: 'b', title: 'B' }),
      ],
      states: {
        a: agentState({
          ...failedState,
          coordinator: {
            calls: 1,
            tokens: 0,
            active_attempt_id: null,
            last_decision: { action: 'retry', target_agent_id: 'b', reason: 'retry b', at: NOW },
            last_error: null,
          },
        }),
        b: agentState({ agent_id: 'b', status: 'running' }),
      },
      coordinators: [coordinator],
    });
    // Graph has no edges in this helper, so build a real downstream link.
    retrying.graph.downstream.set('b', ['b']);
    expect(deriveAttention({ projects: [retrying], now: NOW })).toEqual([]);
  });

  it('AC-7: never notifies owner-triggered failures and leaves buildInbox unchanged', () => {
    for (const reason of ['rejected', 'aborted_by_owner', 'dispatch_cancelled', 'loop_stopped'] as const) {
      const project = makeProject({
        agents: [workflowAgent({ id: 'a', title: 'A' })],
        states: {
          a: agentState({
            agent_id: 'a',
            status: 'failed',
            phase: null,
            failure_reason: reason,
          }),
        },
      });
      expect(deriveAttention({ projects: [project], now: NOW })).toEqual([]);
      const inbox = buildInbox(
        project.snapshot.project,
        project.snapshot.workflow,
        new Map(Object.entries(project.snapshot.agents)),
        NOW,
      );
      expect(inbox.items).toHaveLength(1);
    }
  });

  it('AC-8: a paused project produces no notifications', () => {
    const project = makeProject({
      paused: true,
      agents: [workflowAgent({ id: 'a', title: 'A', pass_method: 'review' })],
      states: { a: agentState({ agent_id: 'a', phase: 'awaiting_review' }) },
      questions: { a: [question('q1', 'a', 'Question?', 'open')] },
    });
    expect(deriveAttention({ projects: [project], now: NOW })).toEqual([]);
  });
});

describe('notification rendering', () => {
  function render(item: ReturnType<typeof deriveAttention>[number], overrides: {
    publicBaseUrl?: string;
    summaryMaxChars?: number;
    maxBodyChars?: number;
  } = {}) {
    return buildOutboundNotification({
      item,
      channelId: 'owner-qq-email',
      capabilities: {
        supportsUpdate: false,
        supportsActions: false,
        maxBodyChars: overrides.maxBodyChars ?? 1000,
      },
      publicBaseUrl: overrides.publicBaseUrl ?? '',
      summaryMaxChars: overrides.summaryMaxChars ?? 500,
    });
  }

  it('AC-19 (render): builds a deep link only when publicBaseUrl is set', () => {
    expect(buildNotificationLink('', 'prj1', 'agent a')).toBeUndefined();
    expect(buildNotificationLink('https://brook.example.com/', 'prj1', 'intake')).toBe(
      'https://brook.example.com/projects/prj1/agents/intake',
    );
    const project = makeProject({
      agents: [workflowAgent({ id: 'intake', title: 'Intake' })],
      states: { intake: agentState({ agent_id: 'intake', phase: 'awaiting_answer' }) },
      questions: { intake: [question('q1', 'intake', 'Question?', 'open')] },
    });
    const item = deriveAttention({ projects: [project], now: NOW })[0]!;
    expect(render(item).link).toBeUndefined();
    expect(render(item, { publicBaseUrl: 'https://brook.example.com' }).link).toBe(
      'https://brook.example.com/projects/prj1/agents/intake',
    );
  });

  it('AC-33: only whitelisted fields enter the notification', () => {
    const project = makeProject({
      agents: [workflowAgent({ id: 'intake', title: 'Intake' })],
      states: {
        intake: agentState({
          agent_id: 'intake',
          phase: 'awaiting_answer',
          retry_note: 'SENTINEL_RETRY_NOTE',
        }),
      },
      questions: { intake: [question('q1', 'intake', 'Need the budget?', 'open')] },
    });
    const item = deriveAttention({ projects: [project], now: NOW })[0]!;
    const notification = render(item, { publicBaseUrl: 'https://brook.example.com' });
    expect(Object.keys(notification).sort()).toEqual(
      [
        'agentTitle',
        'createdAt',
        'deliveryKey',
        'itemId',
        'kind',
        'link',
        'projectName',
        'round',
        'summary',
      ].sort(),
    );
    const text = `${notification.summary}\n${JSON.stringify(notification)}`;
    expect(text).not.toContain('SENTINEL_RETRY_NOTE');
    expect(text).not.toContain('SENTINEL_ENV_VALUE');
    expect(text).not.toContain('SENTINEL_AUTH_CODE');
    expect(text).toContain('Need the budget?');
    expect(text).toContain('Demo Project');
    expect(text).toContain('Intake');
  });

  it('AC-34: truncates long question text to the configured limit with an ellipsis', () => {
    const long = 'Q'.repeat(4000);
    const project = makeProject({
      agents: [workflowAgent({ id: 'intake', title: 'Intake' })],
      states: { intake: agentState({ agent_id: 'intake', phase: 'awaiting_answer' }) },
      questions: { intake: [question('q1', 'intake', long, 'open')] },
    });
    const item = deriveAttention({ projects: [project], now: NOW })[0]!;
    const notification = render(item);
    expect(notification.summary.length).toBeLessThanOrEqual(500);
    expect(notification.summary.endsWith('…')).toBe(true);

    const smaller = render(item, { summaryMaxChars: 80 });
    expect(smaller.summary.length).toBeLessThanOrEqual(80);
    expect(smaller.summary.endsWith('…')).toBe(true);

    const cappedByChannel = render(item, { summaryMaxChars: 500, maxBodyChars: 120 });
    expect(cappedByChannel.summary.length).toBeLessThanOrEqual(120);
    expect(truncateText('short', 500)).toBe('short');
  });

  it('AC-35: agent_failed carries only the failure reason and fixed wording', () => {
    const project = makeProject({
      agents: [workflowAgent({ id: 'a', title: 'A' })],
      states: {
        a: agentState({
          agent_id: 'a',
          status: 'failed',
          phase: null,
          failure_reason: 'missing_outputs',
        }),
      },
    });
    const item = deriveAttention({ projects: [project], now: NOW })[0]!;
    const notification = render(item);
    expect(notification.summary).toBe(
      '节点失败（原因：missing_outputs），coordinator 已不再自动重试。',
    );
    expect(notification.summary).not.toMatch(/stack|Error:/i);
    expect(kindLabel('agent_failed')).toBe('节点失败');
  });
});
