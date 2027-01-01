import { describe, expect, it } from 'vitest';
import type { AgentQuestion, AgentState } from '@brook/contracts';
import { buildInbox, deriveOwnerPending, deriveProjectStatus } from '../src/projections.js';
import type { ProjectSnapshot } from '../src/project-actor.js';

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

function question(id: string, agentId: string, text: string, status: AgentQuestion['status']): AgentQuestion {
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

describe('deriveOwnerPending', () => {
  it('derives ordered pending items with agent revisions and question previews', () => {
    const snapshot = {
      workflow: {
        agents: [
          { id: 'intake', title: 'Intake', pass_method: 'owner_submit' },
          { id: 'prd', title: 'PRD Draft', pass_method: 'ai_ready' },
          { id: 'review', title: 'Review', pass_method: 'review' },
          { id: 'worker', title: 'Worker', pass_method: 'ai_ready' },
        ],
      },
      agents: {
        intake: agentState({ agent_id: 'intake', phase: 'human_work', revision: 2 }),
        prd: agentState({
          agent_id: 'prd',
          status: 'failed',
          phase: null,
          failure_reason: 'missing_inputs',
          revision: 3,
        }),
        review: agentState({
          agent_id: 'review',
          phase: 'awaiting_review',
          revision: 4,
        }),
        worker: agentState({
          agent_id: 'worker',
          phase: 'waiting_for_worker',
          waiting_reason: 'worker_unavailable',
          revision: 5,
        }),
      },
      questions: {
        intake: [
          question('q2', 'intake', 'Answered question', 'answered'),
          question('q1', 'intake', 'Q'.repeat(250), 'open'),
        ],
      },
    } as unknown as ProjectSnapshot;

    const pending = deriveOwnerPending(snapshot);
    expect(
      pending.map((item) => `${item.kind}:${item.agent_id}:${item.agent_revision}`),
    ).toEqual([
      'submit_required:intake:2',
      'review_due:review:4',
      'question_open:intake:2',
      'waiting_for_worker:worker:5',
      'agent_failed:prd:3',
    ]);
    const questionItem = pending.find((item) => item.kind === 'question_open');
    expect(questionItem?.question_id).toBe('q1');
    expect(questionItem?.question_preview).toHaveLength(200);
    expect(questionItem?.question_preview?.endsWith('…')).toBe(true);
    const failed = pending.find((item) => item.kind === 'agent_failed');
    expect(failed?.failure_reason).toBe('missing_inputs');
    const waiting = pending.find((item) => item.kind === 'waiting_for_worker');
    expect(waiting?.waiting_reason).toBe('worker_unavailable');
  });

  it('returns nothing for a project whose agents have not run', () => {
    const snapshot = {
      workflow: { agents: [{ id: 'a', title: 'A', pass_method: 'ai_ready' }] },
      agents: { a: agentState({ agent_id: 'a', status: 'not_run', revision: 0 }) },
      questions: {},
    } as unknown as ProjectSnapshot;
    expect(deriveOwnerPending(snapshot)).toEqual([]);
  });
});

describe('deriveProjectStatus', () => {
  it('reports paused for a paused project unless it already passed or failed', () => {
    const agent = (status: AgentState['status']) => agentState({ status });
    expect(deriveProjectStatus([agent('running'), agent('not_run')], { paused: true })).toBe('paused');
    // A project paused before its first agent ran is paused, not not_run.
    expect(deriveProjectStatus([agent('not_run')], { paused: true })).toBe('paused');
    expect(deriveProjectStatus([agent('not_run')])).toBe('not_run');
    expect(deriveProjectStatus([agent('passed'), agent('paused')], { paused: true })).toBe('paused');
    expect(deriveProjectStatus([agent('passed')], { paused: true })).toBe('passed');
    expect(deriveProjectStatus([agent('failed'), agent('paused')], { paused: true })).toBe('failed');
    expect(deriveProjectStatus([agent('running')])).toBe('running');
  });
});

describe('coordinator gate projections', () => {
  it('derives a gate_blocked pending item only while blocked', () => {
    const snapshot = {
      workflow: {
        agents: [
          { id: 'reviewer', title: 'Reviewer', pass_method: 'ai_ready' },
          { id: 'waiting', title: 'Waiting', pass_method: 'ai_ready' },
        ],
      },
      agents: {
        reviewer: agentState({
          agent_id: 'reviewer',
          status: 'running',
          phase: 'awaiting_gate',
          revision: 7,
          gate: {
            role: null,
            peer_agent_id: null,
            returns: 3,
            max_returns: 3,
            blocked_reason: 'max_returns_reached',
          },
        }),
        waiting: agentState({
          agent_id: 'waiting',
          status: 'running',
          phase: 'awaiting_gate',
          revision: 2,
          gate: {
            role: null,
            peer_agent_id: null,
            returns: 0,
            max_returns: 3,
            blocked_reason: null,
          },
        }),
      },
      questions: {},
    } as unknown as ProjectSnapshot;
    const pending = deriveOwnerPending(snapshot);
    expect(pending.map((item) => `${item.kind}:${item.agent_id}`)).toEqual([
      'gate_blocked:reviewer',
    ]);
    expect(pending[0]?.blocked_reason).toBe('max_returns_reached');
  });

  it('adds a gate_blocked inbox item and keeps the project running', () => {
    const blocked = agentState({
      agent_id: 'reviewer',
      status: 'running',
      phase: 'awaiting_gate',
      gate: {
        role: null,
        peer_agent_id: null,
        returns: 3,
        max_returns: 3,
        blocked_reason: 'coordinator_no_decision',
      },
    });
    const workflow = {
      agents: [{ id: 'reviewer', title: 'Reviewer', pass_method: 'ai_ready' }],
    } as unknown as ProjectSnapshot['workflow'];
    const inbox = buildInbox(
      { id: 'p1', name: 'Project' } as ProjectSnapshot['project'],
      workflow,
      new Map([['reviewer', blocked]]),
      '2027-01-01T00:00:00.000Z',
    );
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({
      kind: 'gate_blocked',
      agentId: 'reviewer',
      round: 1,
      id: 'p1:reviewer:gate:1',
    });
    expect(deriveProjectStatus([blocked])).toBe('running');

    const waiting = {
      ...blocked,
      gate: { ...blocked.gate!, blocked_reason: null },
    };
    const waitingInbox = buildInbox(
      { id: 'p1', name: 'Project' } as ProjectSnapshot['project'],
      workflow,
      new Map([['reviewer', waiting]]),
      '2027-01-01T00:00:00.000Z',
    );
    expect(waitingInbox.items).toHaveLength(0);
  });
});
