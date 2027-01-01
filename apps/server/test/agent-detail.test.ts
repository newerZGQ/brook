import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentState } from '@brook/contracts';
import type { ProjectSnapshot } from '@brook/core';
import { buildAgentDetail } from '../src/agent-detail.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function workspaceDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-agent-detail-'));
  dirs.push(dir);
  return dir;
}

function state(agentId: string, gate?: AgentState['gate']): AgentState {
  return {
    schema: 'agent-state/v1',
    agent_id: agentId,
    status: 'running',
    round: 1,
    phase: 'awaiting_gate',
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
    ...(gate ? { gate } : {}),
    updated_at: '2027-01-01T00:00:00.000Z',
  };
}

const workflow = {
  schema: 'workflow/v2',
  id: 'gate-wf',
  name: 'Gate Workflow',
  revision: 1,
  agents: [
    {
      id: 'implementer',
      title: 'Implementer',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [],
      ai: { agent: 'product-writer', prompt: 'Implement the change.' },
    },
    {
      id: 'reviewer',
      title: 'Reviewer',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [],
      ai: { agent: 'product-writer', prompt: 'Review the change.' },
    },
  ],
  edges: [{ from: 'implementer', to: 'reviewer' }],
  coordinators: [
    {
      segment: 'main',
      agent: 'gate-coord',
      prompt: 'Decide whether a completed agent may pass.',
      timeout_seconds: 30,
      budget: { max_calls: 3 },
      gate: { enabled: true, max_returns: 1 },
    },
  ],
} as unknown as ProjectSnapshot['workflow'];

function snapshotFor(options: {
  agentId: string;
  gate?: AgentState['gate'];
  gateReturns?: Record<string, number>;
  gateReturnBonus?: Record<string, number>;
}): ProjectSnapshot {
  return {
    project: { id: 'prj_agent_detail' },
    workflow,
    agents: {
      implementer: state('implementer', options.agentId === 'implementer' ? options.gate : undefined),
      reviewer: state('reviewer', options.agentId === 'reviewer' ? options.gate : undefined),
    },
    loops: [
      {
        segment: 'main',
        iteration: 0,
        status: 'running',
        failure_reason: null,
        coordinator_calls: 0,
        coordinator_tokens: 0,
        gate_returns: options.gateReturns ?? {},
        gate_consultations: 1,
        gate_return_bonus: options.gateReturnBonus ?? {},
        updated_at: '2027-01-01T00:00:00.000Z',
        count: 1,
      },
    ],
    comments: {},
    questions: {},
    inbox: { generated_at: '2027-01-01T00:00:00.000Z', items: [] },
    status: 'running',
    corrupt: false,
  } as unknown as ProjectSnapshot;
}

describe('buildAgentDetail gate projection (F-4 / AC-5 / CR-1)', () => {
  it('keeps the trigger quota and the return snapshot apart for a returned target', async () => {
    const dir = await workspaceDir();
    const detail = await buildAgentDetail(
      snapshotFor({
        agentId: 'implementer',
        gate: {
          role: 'target',
          peer_agent_id: 'reviewer',
          returns: 1,
          max_returns: 1,
          blocked_reason: null,
        },
        gateReturns: { reviewer: 1 },
      }),
      dir,
      dir,
      'implementer',
    );
    expect(detail.gate).toEqual({
      enabled: true,
      returns: 0,
      maxReturns: 1,
      snapshotReturns: 1,
      snapshotMaxReturns: 1,
      consultations: 1,
      role: 'target',
      peerAgentId: 'reviewer',
      blockedReason: null,
    });
  });

  it('reports the triggering agent’s own quota when it is the requester', async () => {
    const dir = await workspaceDir();
    const detail = await buildAgentDetail(
      snapshotFor({
        agentId: 'reviewer',
        gate: {
          role: 'requester',
          peer_agent_id: 'implementer',
          returns: 1,
          max_returns: 2,
          blocked_reason: 'max_returns_reached',
        },
        gateReturns: { reviewer: 1 },
        gateReturnBonus: { reviewer: 1 },
      }),
      dir,
      dir,
      'reviewer',
    );
    expect(detail.gate).toMatchObject({
      returns: 1,
      maxReturns: 2,
      snapshotReturns: 1,
      snapshotMaxReturns: 2,
      role: 'requester',
      peerAgentId: 'implementer',
      blockedReason: 'max_returns_reached',
    });
  });

  it('returns null snapshots when the agent carries no gate state', async () => {
    const dir = await workspaceDir();
    const detail = await buildAgentDetail(
      snapshotFor({ agentId: 'implementer' }),
      dir,
      dir,
      'implementer',
    );
    expect(detail.gate).toMatchObject({
      enabled: true,
      returns: 0,
      maxReturns: 1,
      snapshotReturns: null,
      snapshotMaxReturns: null,
      role: null,
    });
  });
});
