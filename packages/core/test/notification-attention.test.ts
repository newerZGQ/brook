import { describe, expect, it } from 'vitest';
import type {
  AgentQuestion,
  AgentState,
  OwnerRequest,
  ProjectWorkflow,
  WorkflowAgent,
} from '@brook/contracts';
import { analyzeGraph, type WorkflowGraphInfo } from '../src/workflow.js';
import type { ProjectSnapshot } from '../src/project-actor.js';
import { buildInbox } from '../src/projections.js';
import {
  deriveAttentionItems,
  type AttentionItem,
  type AttentionProjectInput,
} from '../src/attention.js';
import {
  buildNotificationLink,
  buildOutboundNotification,
  detailFacts,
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

function ownerRequest(overrides: Partial<OwnerRequest> & { id: string; agent_id: string }): OwnerRequest {
  return {
    schema: 'owner-request/v1',
    id: overrides.id,
    agent_id: overrides.agent_id,
    round: 1,
    attempt_id: 'attempt-1',
    title: 'MR #11 等待你审查合并',
    message: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
    url: 'https://github.com/owner/repo/pull/11',
    created_at: '2026-01-01T00:00:00.000Z',
    status: 'open',
    resolved_at: null,
    resolved_by: null,
    ...overrides,
  };
}

interface ProjectOptions {
  projectId?: string;
  projectName?: string;
  paused?: boolean;
  corrupt?: boolean;
  agents: WorkflowAgent[];
  states: Record<string, AgentState>;
  questions?: Record<string, AgentQuestion[]>;
  ownerRequests?: Record<string, OwnerRequest[]>;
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
    ownerRequests: options.ownerRequests ?? {},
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

describe('deriveAttentionItems', () => {
  it('AC-1: derives an agent_question whose itemId matches buildInbox and is stable', () => {
    const agentDef = workflowAgent({ id: 'intake', title: 'Intake' });
    const project = makeProject({
      agents: [agentDef],
      states: {
        intake: agentState({ agent_id: 'intake', phase: 'awaiting_answer', round: 3 }),
      },
      questions: { intake: [question('q1', 'intake', 'Which region?', 'open')] },
    });
    const first = deriveAttentionItems({ projects: [project], now: NOW });
    const second = deriveAttentionItems({ projects: [project], now: NOW });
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
    const items = deriveAttentionItems({ projects: [project], now: NOW });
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
    const items = deriveAttentionItems({ projects: [project], now: NOW });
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
    const items = deriveAttentionItems({ projects: [project], now: NOW });
    expect(items).toHaveLength(1);
    expect(items[0]!.kind).toBe('waiting_for_worker');
    expect(items[0]!.itemId).toBe('prj1:worker:waiting:2');
  });

  it('AC-5: hides agent_failed from both ends while a coordinator is active or queued', () => {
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
    expect(deriveAttentionItems({ projects: [active], now: NOW })).toEqual([]);
    expect(
      buildInbox(
        active.snapshot.project,
        active.snapshot.workflow,
        new Map(Object.entries(active.snapshot.agents)),
        NOW,
        undefined,
        { graph: active.graph, isCoordinatorPending: active.isCoordinatorPending },
      ).items,
    ).toEqual([]);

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
    expect(deriveAttentionItems({ projects: [queued], now: NOW })).toEqual([]);
    expect(
      buildInbox(
        queued.snapshot.project,
        queued.snapshot.workflow,
        new Map(Object.entries(queued.snapshot.agents)),
        NOW,
        undefined,
        { graph: queued.graph, isCoordinatorPending: queued.isCoordinatorPending },
      ).items,
    ).toEqual([]);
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
    expect(deriveAttentionItems({ projects: [noCoordinator], now: NOW }).map((i) => i.kind)).toEqual([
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
    expect(deriveAttentionItems({ projects: [exhausted], now: NOW }).map((i) => i.itemId)).toEqual([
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
    expect(deriveAttentionItems({ projects: [noop], now: NOW }).map((i) => i.kind)).toEqual([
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
    expect(deriveAttentionItems({ projects: [coordError], now: NOW }).map((i) => i.kind)).toEqual([
      'agent_failed',
    ]);

    // Loop budget exhausted.
    const loopBudget = makeProject({
      ...base,
      states: { a: failedState },
      coordinators: [coordinator],
      loops: [{ segment: 'main', coordinator_calls: 2, budget: { max_calls: 2 } }],
    });
    expect(deriveAttentionItems({ projects: [loopBudget], now: NOW })).toHaveLength(1);

    // coordinatorRetryBlockedBy: a human-locked downstream agent stops the
    // coordinator, so `a` needs the owner — and `b`'s own rejected failure is
    // an owner item as well (the owner decides Retry or Stop).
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
    expect(
      deriveAttentionItems({ projects: [blocked], now: NOW }).map((i) => i.itemId),
    ).toEqual(['prj1:a:failed:1', 'prj1:b:failed:1']);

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
    expect(deriveAttentionItems({ projects: [retrying], now: NOW })).toEqual([]);
  });

  it('AC-7: owner-triggered failures are one item in both ends (owner still decides Retry or Stop)', () => {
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
      expect(deriveAttentionItems({ projects: [project], now: NOW }).map((item) => item.kind)).toEqual([
        'agent_failed',
      ]);
      const inbox = buildInbox(
        project.snapshot.project,
        project.snapshot.workflow,
        new Map(Object.entries(project.snapshot.agents)),
        NOW,
      );
      expect(inbox.items).toHaveLength(1);
      expect(inbox.items[0]!.kind).toBe('agent_failed');
    }
  });

  it('AC-8: a paused project keeps its remaining items in both ends', () => {
    const project = makeProject({
      paused: true,
      agents: [workflowAgent({ id: 'a', title: 'A', pass_method: 'review' })],
      states: {
        a: agentState({ agent_id: 'a', status: 'failed', phase: null, failure_reason: 'agent_failed' }),
      },
    });
    expect(deriveAttentionItems({ projects: [project], now: NOW }).map((item) => item.kind)).toEqual([
      'agent_failed',
    ]);
    const inbox = buildInbox(
      project.snapshot.project,
      project.snapshot.workflow,
      new Map(Object.entries(project.snapshot.agents)),
      NOW,
    );
    expect(inbox.items.map((item) => item.kind)).toEqual(['agent_failed']);
  });
});

describe('notification rendering', () => {
  function render(item: AttentionItem, overrides: {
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
    const item = deriveAttentionItems({ projects: [project], now: NOW })[0]!;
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
    const item = deriveAttentionItems({ projects: [project], now: NOW })[0]!;
    const notification = render(item, { publicBaseUrl: 'https://brook.example.com' });
    expect(Object.keys(notification).sort()).toEqual(
      [
        'agentTitle',
        'createdAt',
        'deliveryKey',
        'details',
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
    const item = deriveAttentionItems({ projects: [project], now: NOW })[0]!;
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
    const item = deriveAttentionItems({ projects: [project], now: NOW })[0]!;
    const notification = render(item);
    expect(notification.summary).toBe(
      '节点失败（原因：missing_outputs），coordinator 已不再自动重试。',
    );
    expect(notification.summary).not.toMatch(/stack|Error:/i);
    expect(kindLabel('agent_failed')).toBe('节点失败');
  });
});

describe('one attention dimension, two presentations', () => {
  function mixedProject(): AttentionProjectInput {
    return makeProject({
      agents: [
        workflowAgent({ id: 'intake', title: 'Intake' }),
        workflowAgent({ id: 'rev', title: 'Review', pass_method: 'review' }),
        workflowAgent({
          id: 'draft',
          title: 'Draft',
          pass_method: 'owner_submit',
          ai: { agent: 'fake', prompt: 'p', skills: [], mcp: [] } as never,
        }),
        workflowAgent({ id: 'manual', title: 'Manual', pass_method: 'owner_submit' }),
        workflowAgent({ id: 'gate', title: 'Gate' }),
        workflowAgent({ id: 'worker', title: 'Worker' }),
        workflowAgent({ id: 'bad', title: 'Bad' }),
      ],
      states: {
        intake: agentState({ agent_id: 'intake', phase: 'awaiting_answer', round: 3 }),
        rev: agentState({ agent_id: 'rev', phase: 'awaiting_review', round: 2 }),
        draft: agentState({
          agent_id: 'draft',
          phase: 'human_work',
          round: 4,
          ai: { attempt: 1, completed_round: 4, active_attempt_id: null },
        }),
        manual: agentState({ agent_id: 'manual', phase: 'human_work', round: 1 }),
        gate: agentState({
          agent_id: 'gate',
          phase: 'awaiting_gate',
          round: 1,
          gate: {
            role: 'requester',
            returns: 1,
            max_returns: 1,
            blocked_reason: 'max_returns_reached',
          } as never,
        }),
        worker: agentState({
          agent_id: 'worker',
          phase: 'waiting_for_worker',
          waiting_reason: 'worker_unavailable',
          round: 2,
        }),
        bad: agentState({
          agent_id: 'bad',
          status: 'failed',
          phase: null,
          failure_reason: 'missing_outputs',
        }),
      },
      questions: { intake: [question('q1', 'intake', 'Which region?', 'open')] },
    });
  }

  it('derives every kind once and the Inbox shows exactly the same items (no kind is notification-only)', () => {
    const project = mixedProject();
    const derived = deriveAttentionItems({ projects: [project], now: NOW });
    expect(derived.map((item) => `${item.kind}:${item.itemId}`)).toEqual([
      'agent_question:prj1:intake:question:q1',
      'review_due:prj1:rev:review:2',
      'draft_ready:prj1:draft:draft:4',
      'owner_work_required:prj1:manual:work:1',
      'gate_blocked:prj1:gate:gate:1',
      'agent_failed:prj1:bad:failed:1',
      'waiting_for_worker:prj1:worker:waiting:2',
    ]);

    const inbox = buildInbox(
      project.snapshot.project,
      project.snapshot.workflow,
      new Map(Object.entries(project.snapshot.agents)),
      NOW,
      new Map(Object.entries(project.snapshot.questions)),
    );
    // Both ends are the same item set: every attention item is an Inbox item
    // and every Inbox item is an attention item, in every kind.
    expect(inbox.items.map((item) => item.id).sort()).toEqual(
      derived.map((item) => item.itemId).sort(),
    );
    expect(inbox.items.map((item) => item.kind).sort()).toEqual(
      derived.map((item) => item.kind).sort(),
    );
    // Interactive Inbox fields still come from the same item.
    const questionItem = inbox.items.find((item) => item.kind === 'agent_question');
    expect(questionItem).toMatchObject({
      id: 'prj1:intake:question:q1',
      agentId: 'intake',
      round: 1,
      questionId: 'q1',
      questionPreview: 'Which region?',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(inbox.items.find((item) => item.kind === 'draft_ready')).toMatchObject({
      aiDraft: true,
    });
    expect(inbox.items.find((item) => item.kind === 'review_due')).toMatchObject({
      aiDraft: false,
    });
    // The manual node needs the owner's own work: it has an Inbox item too.
    expect(inbox.items.find((item) => item.kind === 'owner_work_required')).toMatchObject({
      id: 'prj1:manual:work:1',
      agentId: 'manual',
    });
    expect(inbox.items.find((item) => item.kind === 'waiting_for_worker')).toMatchObject({
      id: 'prj1:worker:waiting:2',
      agentId: 'worker',
    });
    // Non-question Inbox items keep the generation time stamp.
    expect(inbox.items.find((item) => item.kind === 'gate_blocked')?.createdAt).toBe(NOW);
  });

  it('delivers every kind, including the ones the Inbox used to hide', () => {
    const project = mixedProject();
    const items = deriveAttentionItems({ projects: [project], now: NOW });
    expect(items.map((item) => item.kind)).toEqual([
      'agent_question',
      'review_due',
      'draft_ready',
      'owner_work_required',
      'gate_blocked',
      'agent_failed',
      'waiting_for_worker',
    ]);
  });

  it('renders richer text-only details for each kind', () => {
    const project = mixedProject();
    const byKind = new Map(
      deriveAttentionItems({ projects: [project], now: NOW }).map((item) => [item.kind, item]),
    );
    const render = (kind: string) =>
      buildOutboundNotification({
        item: byKind.get(kind)!,
        channelId: 'owner-qq-email',
        capabilities: { supportsUpdate: false, supportsActions: false, maxBodyChars: 1000 },
        publicBaseUrl: 'https://brook.example.com',
        summaryMaxChars: 500,
      });

    const gate = render('gate_blocked');
    expect(gate.kind).toBe('gate_blocked');
    expect(gate.summary).toContain('max_returns_reached');
    expect(gate.details).toEqual([
      { label: '阻塞原因', value: '达到最大退回次数（max_returns_reached）' },
      {
        label: '处理方式',
        value: 'gate 已停下等你决定：在 Brook 里打开该节点，接受放行 / 再给一次退回机会 / 停止节点。',
      },
    ]);
    expect(kindLabel('gate_blocked')).toBe('等待你决定');

    const failed = render('agent_failed');
    expect(failed.details).toEqual([
      { label: '失败原因', value: '缺少声明的产出（missing_outputs）' },
      { label: '处理方式', value: 'coordinator 已不再自动重试；在 Brook 里决定 Retry 还是 Stop。' },
    ]);

    const waiting = render('waiting_for_worker');
    expect(waiting.details).toEqual([
      { label: '等待原因', value: '没有可用的 worker（worker_unavailable）' },
      { label: '处理方式', value: '在 Brook 里查看 worker 状态，或取消这次等待。' },
    ]);

    for (const kind of ['agent_question', 'review_due', 'draft_ready', 'owner_work_required']) {
      const built = render(kind);
      expect(built.details).toHaveLength(2);
      for (const fact of built.details) {
        expect(fact.value.length).toBeLessThanOrEqual(500);
        expect(fact.label.length).toBeGreaterThan(0);
      }
    }

    // A node without an automated worker is the owner's own work: wording says so.
    const manual = render('owner_work_required');
    expect(manual.summary).toBe('节点没有自动化 worker，等待你完成本轮工作并提交。');
    expect(manual.details).toEqual([
      { label: '当前状态', value: '节点没有自动化 worker，第 1 轮工作需要你亲自完成。' },
      { label: '处理方式', value: '在 Brook 里打开该节点完成本轮工作并提交；本邮件只做通知。' },
    ]);
    expect(kindLabel('owner_work_required')).toBe('需要你完成');

    const reviewNoWorker = render('review_due');
    expect(reviewNoWorker.summary).toBe('节点没有自动化 worker，等待你完成本轮工作并评审。');
  });

  it('truncates detail values with the same channel limits as the summary', () => {
    const long = 'Q'.repeat(4000);
    const project = makeProject({
      agents: [workflowAgent({ id: 'intake', title: 'Intake' })],
      states: { intake: agentState({ agent_id: 'intake', phase: 'awaiting_answer' }) },
      questions: { intake: [question('q1', 'intake', long, 'open')] },
    });
    const item = deriveAttentionItems({ projects: [project], now: NOW })[0]!;
    const notification = buildOutboundNotification({
      item,
      channelId: 'owner-qq-email',
      capabilities: { supportsUpdate: false, supportsActions: false, maxBodyChars: 120 },
      publicBaseUrl: '',
      summaryMaxChars: 500,
    });
    for (const fact of notification.details) {
      expect(fact.value.length).toBeLessThanOrEqual(120);
    }
  });
});

describe('owner action requests (owner_action_required)', () => {
  it('AC-1: an open owner request derives a stable attention item with its title/message/url', () => {
    const project = makeProject({
      agents: [workflowAgent({ id: 'mr-create', title: 'Create MR' })],
      states: { 'mr-create': agentState({ agent_id: 'mr-create', phase: 'ai_drafting' }) },
      ownerRequests: {
        'mr-create': [ownerRequest({ id: 'mr:owner/repo#11', agent_id: 'mr-create' })],
      },
    });
    const first = deriveAttentionItems({ projects: [project], now: NOW });
    const second = deriveAttentionItems({ projects: [project], now: NOW });
    expect(first).toHaveLength(1);
    expect(first[0]!.kind).toBe('owner_action_required');
    expect(first[0]!.itemId).toBe('prj1:mr-create:action:mr:owner/repo#11');
    expect(second[0]!.itemId).toBe(first[0]!.itemId);
    expect(first[0]!.detail).toEqual({
      kind: 'owner_action_required',
      requestId: 'mr:owner/repo#11',
      title: 'MR #11 等待你审查合并',
      message: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
      url: 'https://github.com/owner/repo/pull/11',
    });
    expect(first[0]!.url).toBe('https://github.com/owner/repo/pull/11');
    expect(first[0]!.createdAt).toBe('2026-01-01T00:00:00.000Z');

    const inbox = buildInbox(
      project.snapshot.project,
      project.snapshot.workflow,
      new Map(Object.entries(project.snapshot.agents)),
      NOW,
      new Map(Object.entries(project.snapshot.questions)),
      { ownerRequests: new Map(Object.entries(project.snapshot.ownerRequests)) },
    );
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({
      id: 'prj1:mr-create:action:mr:owner/repo#11',
      kind: 'owner_action_required',
      agentId: 'mr-create',
      round: 1,
      title: 'MR #11 等待你审查合并',
      summary: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
      url: 'https://github.com/owner/repo/pull/11',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('AC-1/AC-3: resolved or closed requests produce no item; an open request survives its agent passing', () => {
    const project = makeProject({
      agents: [workflowAgent({ id: 'mr-create', title: 'Create MR' })],
      states: {
        'mr-create': agentState({ agent_id: 'mr-create', status: 'passed', phase: null }),
      },
      ownerRequests: {
        'mr-create': [
          ownerRequest({ id: 'resolved', agent_id: 'mr-create', status: 'resolved', resolved_by: 'agent' }),
          ownerRequest({ id: 'closed', agent_id: 'mr-create', status: 'closed', resolved_by: 'round_end' }),
          ownerRequest({ id: 'still-open', agent_id: 'mr-create' }),
        ],
      },
    });
    const items = deriveAttentionItems({ projects: [project], now: NOW });
    expect(items.map((item) => item.itemId)).toEqual(['prj1:mr-create:action:still-open']);
  });

  it('AC-1/AC-3: derivation stays pure (no snapshot mutation)', () => {
    const project = makeProject({
      agents: [workflowAgent({ id: 'mr-create', title: 'Create MR' })],
      states: { 'mr-create': agentState({ agent_id: 'mr-create', phase: 'ai_drafting' }) },
      ownerRequests: { 'mr-create': [ownerRequest({ id: 'r1', agent_id: 'mr-create' })] },
    });
    const before = JSON.stringify(project.snapshot);
    expect(deriveAttentionItems({ projects: [project], now: NOW })).toHaveLength(1);
    expect(JSON.stringify(project.snapshot)).toBe(before);
  });

  it('orders owner_action_required right after agent_question and shows it in the Inbox too', () => {
    const project = makeProject({
      agents: [
        workflowAgent({ id: 'intake', title: 'Intake' }),
        workflowAgent({ id: 'mr-create', title: 'Create MR' }),
        workflowAgent({ id: 'rev', title: 'Review', pass_method: 'review' }),
      ],
      states: {
        intake: agentState({ agent_id: 'intake', phase: 'awaiting_answer' }),
        'mr-create': agentState({ agent_id: 'mr-create', phase: 'ai_drafting' }),
        rev: agentState({ agent_id: 'rev', phase: 'awaiting_review' }),
      },
      questions: { intake: [question('q1', 'intake', 'Which region?', 'open')] },
      ownerRequests: { 'mr-create': [ownerRequest({ id: 'mr:owner/repo#11', agent_id: 'mr-create' })] },
    });
    const derived = deriveAttentionItems({ projects: [project], now: NOW });
    expect(derived.map((item) => item.kind)).toEqual([
      'agent_question',
      'owner_action_required',
      'review_due',
    ]);
    const inbox = buildInbox(
      project.snapshot.project,
      project.snapshot.workflow,
      new Map(Object.entries(project.snapshot.agents)),
      NOW,
      new Map(Object.entries(project.snapshot.questions)),
      { ownerRequests: new Map(Object.entries(project.snapshot.ownerRequests)) },
    );
    expect(inbox.items.map((item) => item.kind)).toEqual([
      'agent_question',
      'owner_action_required',
      'review_due',
    ]);
    expect(inbox.items.map((item) => item.id).sort()).toEqual(
      derived.map((item) => item.itemId).sort(),
    );
  });

  it('AC-5: renders title/message/external link and drops unsafe URLs', () => {
    const project = makeProject({
      agents: [workflowAgent({ id: 'mr-create', title: 'Create MR' })],
      states: { 'mr-create': agentState({ agent_id: 'mr-create', phase: 'ai_drafting' }) },
      ownerRequests: {
        'mr-create': [
          ownerRequest({
            id: 'mr:owner/repo#11',
            agent_id: 'mr-create',
            title: 'T'.repeat(600),
            message: 'Line one\n\nLine   two ' + 'M'.repeat(900),
            url: 'https://github.com/owner/repo/pull/11',
          }),
        ],
      },
    });
    const item = deriveAttentionItems({ projects: [project], now: NOW })[0]!;
    const notification = buildOutboundNotification({
      item,
      channelId: 'owner-qq-email',
      capabilities: { supportsUpdate: false, supportsActions: false, maxBodyChars: 1000 },
      publicBaseUrl: 'https://brook.example.com',
      summaryMaxChars: 500,
      subjectMaxChars: 200,
    });
    expect(kindLabel('owner_action_required')).toBe('需要你处理');
    expect(notification.kind).toBe('owner_action_required');
    expect(notification.summary.startsWith('Line one Line two M')).toBe(true);
    expect(notification.summary).not.toContain('\n');
    expect(notification.summary.length).toBeLessThanOrEqual(500);
    expect(notification.details[0]).toEqual({
      label: '需要你处理',
      value: expect.stringContaining('TTTT'),
    });
    expect(notification.details[0]!.value.length).toBeLessThanOrEqual(200);
    expect(notification.details[0]!.value.endsWith('…')).toBe(true);
    expect(notification.details[1]!.label).toBe('处理方式');
    expect(notification.actionUrl).toBe('https://github.com/owner/repo/pull/11');
    expect(notification.link).toBe('https://brook.example.com/projects/prj1/agents/mr-create');

    const unsafe = makeProject({
      agents: [workflowAgent({ id: 'mr-create', title: 'Create MR' })],
      states: { 'mr-create': agentState({ agent_id: 'mr-create', phase: 'ai_drafting' }) },
      ownerRequests: {
        'mr-create': [
          ownerRequest({ id: 'bad', agent_id: 'mr-create', url: 'javascript:alert(1)' }),
          ownerRequest({ id: 'userinfo', agent_id: 'mr-create', url: 'https://user:pw@evil.example/x' }),
        ],
      },
    });
    for (const bad of deriveAttentionItems({ projects: [unsafe], now: NOW })) {
      expect(bad.url).toBeUndefined();
      const built = buildOutboundNotification({
        item: bad,
        channelId: 'owner-qq-email',
        capabilities: { supportsUpdate: false, supportsActions: false, maxBodyChars: 1000 },
        publicBaseUrl: '',
        summaryMaxChars: 500,
      });
      expect(built.actionUrl).toBeUndefined();
      expect(JSON.stringify(built)).not.toContain('javascript:');
      expect(JSON.stringify(built)).not.toContain('user:pw@');
    }
  });

  it('AC-5: caps the owner-request title with subjectMaxChars (not the summary cap)', () => {
    const project = makeProject({
      agents: [workflowAgent({ id: 'mr-create', title: 'Create MR' })],
      states: { 'mr-create': agentState({ agent_id: 'mr-create', phase: 'ai_drafting' }) },
      ownerRequests: {
        'mr-create': [
          ownerRequest({
            id: 'mr:owner/repo#12',
            agent_id: 'mr-create',
            title: 'T'.repeat(120),
            message: 'M'.repeat(120),
          }),
        ],
      },
    });
    const item = deriveAttentionItems({ projects: [project], now: NOW })[0]!;
    expect(detailFacts(item, 30)[0]?.maxChars).toBe(30);
    const notification = buildOutboundNotification({
      item,
      channelId: 'owner-qq-email',
      capabilities: { supportsUpdate: false, supportsActions: false, maxBodyChars: 500 },
      publicBaseUrl: '',
      summaryMaxChars: 100,
      subjectMaxChars: 30,
    });
    expect(notification.details[0]!.value.length).toBeLessThanOrEqual(30);
    expect(notification.details[0]!.value.endsWith('…')).toBe(true);
    expect(notification.summary.length).toBeLessThanOrEqual(100);
  });
});
