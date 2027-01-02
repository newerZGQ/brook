import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  notificationPolicySchema,
  type AgentQuestion,
  type AgentState,
  type NotificationChannelConfig,
  type NotificationPolicy,
  type OwnerRequest,
  type ProjectWorkflow,
  type WorkflowAgent,
} from '@brook/contracts';
import { analyzeGraph } from '../src/workflow.js';
import type { ProjectSnapshot } from '../src/project-actor.js';
import type { AttentionProjectInput } from '../src/attention.js';
import {
  createFakeNotificationChannelProvider,
  type FakeNotificationChannelProvider,
  type FakeProviderScript,
} from '../src/notifications/fake.js';
import { NotificationChannelRegistry } from '../src/notifications/registry.js';
import { NotificationDeliveryStore } from '../src/notifications/store.js';
import { NotificationDispatcher } from '../src/notifications/dispatcher.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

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

function openQuestion(id: string, text: string): AgentQuestion {
  return {
    schema: 'agent-question/v1',
    id,
    agent_id: 'a',
    round: 1,
    attempt_id: 'attempt-1',
    attempt: 1,
    seq: 1,
    question: text,
    status: 'open',
    asked_at: '2026-01-01T00:00:00.000Z',
    answer: null,
    answered_at: null,
    answered_by: null,
    closed_at: null,
    close_reason: null,
  } as AgentQuestion;
}

function makeProject(options: {
  projectId?: string;
  questions?: boolean;
  waiting?: boolean;
  gate?: boolean;
  ownerRequest?: Partial<OwnerRequest> | null;
}): AttentionProjectInput {
  const projectId = options.projectId ?? 'p';
  const agents: WorkflowAgent[] = [
    { id: 'a', title: 'Agent A', pass_method: 'ai_ready', inputs: [], outputs: [] } as WorkflowAgent,
    { id: 'w', title: 'Agent W', pass_method: 'ai_ready', inputs: [], outputs: [] } as WorkflowAgent,
    { id: 'g', title: 'Agent G', pass_method: 'ai_ready', inputs: [], outputs: [] } as WorkflowAgent,
  ];
  const states: Record<string, AgentState> = {};
  const questions: Record<string, AgentQuestion[]> = {};
  const ownerRequests: Record<string, OwnerRequest[]> = {};
  if (options.ownerRequest) {
    states.a = agentState({ agent_id: 'a', phase: 'ai_drafting' });
    const request: OwnerRequest = {
      schema: 'owner-request/v1',
      id: 'mr:owner/repo#11',
      agent_id: 'a',
      round: 1,
      attempt_id: 'attempt-1',
      title: 'MR #11 等待你审查合并',
      message: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
      url: 'https://github.com/owner/repo/pull/11',
      created_at: '2026-01-01T00:00:00.000Z',
      status: 'open',
      resolved_at: null,
      resolved_by: null,
      ...options.ownerRequest,
    };
    ownerRequests.a = [request];
  }
  if (options.questions) {
    states.a = agentState({ agent_id: 'a', phase: 'awaiting_answer' });
    questions.a = [openQuestion('q1', 'SENTINEL_QUESTION_TEXT which option?')];
  }
  if (options.gate) {
    states.g = agentState({
      agent_id: 'g',
      phase: 'awaiting_gate',
      gate: {
        role: 'requester',
        returns: 1,
        max_returns: 1,
        blocked_reason: 'max_returns_reached',
      } as never,
    });
  }
  if (options.waiting) {
    states.w = agentState({
      agent_id: 'w',
      phase: 'waiting_for_worker',
      waiting_reason: 'worker_unavailable',
    });
  }
  const workflow = { agents, edges: [], coordinators: [], loops: [] } as unknown as ProjectWorkflow;
  const snapshot = {
    project: { id: projectId, name: 'Demo Project', paused_at: null },
    workflow,
    agents: states,
    loops: [],
    comments: {},
    questions,
    ownerRequests,
    inbox: { schema: 'inbox/v1', generated_at: 'x', items: [] },
    status: 'running',
    corrupt: false,
  } as unknown as ProjectSnapshot;
  const graph = analyzeGraph(
    agents.map((agent) => agent.id),
    [],
  )!;
  return { snapshot, graph, isCoordinatorPending: () => false };
}

function channel(id: string, overrides: Partial<NotificationChannelConfig> = {}): NotificationChannelConfig {
  return { id, kind: 'fake', enabled: true, config: {}, credentials: {}, ...overrides };
}

interface Harness {
  dir: string;
  store: NotificationDeliveryStore;
  cfg: {
    enabled: boolean;
    publicBaseUrl: string;
    channels: NotificationChannelConfig[];
    policy: NotificationPolicy;
  };
  world: { projects: AttentionProjectInput[] };
  fake: FakeNotificationChannelProvider;
  dispatcher: NotificationDispatcher;
  setNow: (value: string) => void;
  advance: (ms: number) => void;
  restart: (options?: { watchdogGraceMs?: number }) => Promise<NotificationDispatcher>;
}

async function createHarness(options: {
  enabled?: boolean;
  channels?: NotificationChannelConfig[];
  policy?: Record<string, unknown>;
  fake?: FakeProviderScript;
  watchdogGraceMs?: number;
  random?: () => number;
} = {}): Promise<Harness> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-notif-'));
  tempDirs.push(dir);
  const registry = new NotificationChannelRegistry();
  const fake = createFakeNotificationChannelProvider(options.fake);
  registry.register(fake);
  const policy = notificationPolicySchema.parse({
    evaluationIntervalSeconds: 5,
    maxRetries: 3,
    retryBaseDelaySeconds: 30,
    retryMaxDelaySeconds: 600,
    sendTimeoutSeconds: 30,
    ...options.policy,
  });
  const cfg = {
    enabled: options.enabled ?? true,
    publicBaseUrl: '',
    channels: options.channels ?? [channel('owner-qq-email')],
    policy,
  };
  const world = { projects: [] as AttentionProjectInput[] };
  let nowValue = '2027-01-01T00:00:00.000Z';
  const now = () => nowValue;
  const random = options.random ?? (() => 1);

  const build = async (watchdogGraceMs: number): Promise<NotificationDispatcher> => {
    const store = new NotificationDeliveryStore(path.join(dir, 'notifications'));
    const dispatcher = new NotificationDispatcher({
      store,
      registry,
      getConfig: () => ({ config: cfg, problems: [] }),
      listProjects: () => world.projects,
      now,
      random,
      watchdogGraceMs,
      log: () => undefined,
    });
    await dispatcher.initialize();
    harnessStore = store;
    return dispatcher;
  };

  let harnessStore!: NotificationDeliveryStore;
  const dispatcher = await build(options.watchdogGraceMs ?? 5000);
  return {
    dir,
    store: harnessStore,
    cfg,
    world,
    fake,
    dispatcher,
    setNow: (value) => {
      nowValue = value;
    },
    advance: (ms) => {
      nowValue = new Date(Date.parse(nowValue) + ms).toISOString();
    },
    restart: async (restartOptions) => build(restartOptions?.watchdogGraceMs ?? 5000),
  };
}

async function readLines(dir: string): Promise<Array<Record<string, unknown>>> {
  const raw = await readFile(path.join(dir, 'notifications', 'deliveries.jsonl'), 'utf8');
  return raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Seed an unsent `pending` record (as if a previous run stopped before sending). */
async function seedPending(
  store: NotificationDeliveryStore,
  item: {
    itemId: string;
    kind: 'agent_question' | 'waiting_for_worker' | 'owner_action_required';
    agentId: string;
    agentTitle: string;
    round: number;
  },
  channelId = 'owner-qq-email',
): Promise<void> {
  await store.append({
    at: '2027-01-01T00:00:00.000Z',
    deliveryKey: `${item.itemId}:${channelId}`,
    itemId: item.itemId,
    channelId,
    kind: item.kind,
    projectId: 'p',
    projectName: 'Demo Project',
    agentId: item.agentId,
    agentTitle: item.agentTitle,
    round: item.round,
    status: 'pending',
    attempt: 0,
  });
}

const WAITING_ITEM = {
  itemId: 'p:w:waiting:1',
  kind: 'waiting_for_worker' as const,
  agentId: 'w',
  agentTitle: 'Agent W',
  round: 1,
};

describe('NotificationDispatcher', () => {
  it('notifies gate_blocked — the same item the Inbox shows — with text details', async () => {
    const h = await createHarness();
    h.world.projects = [makeProject({ gate: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    const sent = h.fake.sent[0]!;
    expect(sent.kind).toBe('gate_blocked');
    expect(sent.itemId).toBe('p:g:gate:1');
    expect(sent.details.map((fact) => fact.label)).toEqual(['阻塞原因', '处理方式']);
    expect(sent.details[0]!.value).toContain('max_returns_reached');
    const lines = await readLines(h.dir);
    expect(lines.map((line) => line.status)).toEqual(['pending', 'sending', 'sent']);
    // The item is stable: a second evaluation does not send it again.
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
  });

  it('AC-10: a config without notifications has zero side effects', async () => {
    const h = await createHarness({ enabled: false });
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(0);
    await expect(stat(path.join(h.dir, 'notifications'))).rejects.toThrow();
  });

  it('AC-11: a disabled app switch or disabled channel sends nothing and records nothing', async () => {
    const h = await createHarness({
      enabled: true,
      channels: [channel('owner-qq-email', { enabled: false })],
    });
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(0);
    await expect(stat(path.join(h.dir, 'notifications'))).rejects.toThrow();

    const appOff = await createHarness({ enabled: false });
    appOff.world.projects = [makeProject({ questions: true })];
    await appOff.dispatcher.evaluateNow();
    expect(appOff.fake.sent).toHaveLength(0);
    await expect(stat(path.join(appOff.dir, 'notifications'))).rejects.toThrow();
  });

  it('AC-12: enabling a channel delivers currently open items exactly once', async () => {
    const h = await createHarness({
      channels: [channel('owner-qq-email', { enabled: false })],
    });
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(0);

    h.cfg.channels[0]!.enabled = true;
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    expect(h.fake.sent[0]!.deliveryKey).toBe('p:a:question:q1:owner-qq-email');
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
  });

  it('AC-13 / AC-25: fake provider delivers end-to-end and never re-sends a sent key', async () => {
    const h = await createHarness();
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    const lines = await readLines(h.dir);
    expect(lines.map((line) => line.status)).toEqual(['pending', 'sending', 'sent']);
    const sent = lines[lines.length - 1]!;
    expect(sent.externalId).toBe('fake-0');
    expect(sent.deliveryKey).toBe('p:a:question:q1:owner-qq-email');

    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    const after = await readLines(h.dir);
    expect(after.filter((line) => line.status === 'sent')).toHaveLength(1);
  });

  it('AC-26: fans out to every enabled channel independently', async () => {
    const h = await createHarness({
      channels: [channel('ch-ok'), channel('ch-bad')],
      fake: {
        result: ({ channelId }) =>
          channelId === 'ch-bad'
            ? { ok: false, errorClass: 'fatal_config', error: 'bad config' }
            : { ok: true, externalId: 'ok-1' },
      },
    });
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent.map((n) => n.deliveryKey).sort()).toEqual([
      'p:a:question:q1:ch-bad',
      'p:a:question:q1:ch-ok',
    ]);
    const lines = await readLines(h.dir);
    const okEntry = lines.filter((l) => l.channelId === 'ch-ok').pop()!;
    const badEntry = lines.filter((l) => l.channelId === 'ch-bad').pop()!;
    expect(okEntry.status).toBe('sent');
    expect(badEntry.status).toBe('failed');
    expect(badEntry.errorClass).toBe('fatal_config');
  });

  it('AC-14: fatal_config is recorded with its class and never retried', async () => {
    const h = await createHarness({
      fake: { result: () => ({ ok: false, errorClass: 'fatal_config', error: 'EAUTH 535 bad auth' }) },
    });
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    for (let i = 0; i < 3; i += 1) {
      h.advance(60_000);
      await h.dispatcher.evaluateNow();
    }
    expect(h.fake.sent).toHaveLength(1);
    const last = (await readLines(h.dir)).filter((l) => l.status === 'failed').pop()!;
    expect(last.errorClass).toBe('fatal_config');
    expect(last.final).toBe(true);
    expect(last.attempt).toBe(1);
  });

  it('AC-15 / AC-27: retryable failures back off and stop at the retry limit', async () => {
    const h = await createHarness({
      policy: { maxRetries: 2, retryBaseDelaySeconds: 30 },
      fake: { result: () => ({ ok: false, errorClass: 'retryable', error: 'ECONNECTION refused' }) },
    });
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    let last = (await readLines(h.dir)).pop()!;
    expect(last.status).toBe('failed');
    expect(last.final).toBe(false);
    expect(last.nextAttemptAt).toBe('2027-01-01T00:00:30.000Z');

    // Not due yet.
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);

    h.advance(30_000);
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(2);
    last = (await readLines(h.dir)).pop()!;
    expect(last.attempt).toBe(2);
    expect(last.final).toBe(false);
    expect(last.nextAttemptAt).toBe('2027-01-01T00:01:30.000Z');

    h.advance(60_000);
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(3);
    last = (await readLines(h.dir)).pop()!;
    expect(last.attempt).toBe(3);
    expect(last.final).toBe(true);
    expect(last.nextAttemptAt).toBeUndefined();

    h.advance(600_000);
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(3);
  });

  it('AC-16: a throwing channel is contained and does not stop other deliveries', async () => {
    const h = await createHarness({
      channels: [channel('ch-throw'), channel('ch-ok')],
      fake: {
        result: ({ channelId }) => {
          if (channelId === 'ch-throw') throw new Error('boom');
          return { ok: true, externalId: 'ok' };
        },
      },
    });
    h.world.projects = [makeProject({ questions: true })];
    await expect(h.dispatcher.evaluateNow()).resolves.toBeUndefined();
    const lines = await readLines(h.dir);
    const throwEntry = lines.filter((l) => l.channelId === 'ch-throw').pop()!;
    expect(throwEntry.status).toBe('failed');
    expect(throwEntry.errorClass).toBe('unknown');
    expect(throwEntry.duplicateRisk).toBe(true);
    expect(throwEntry.final).toBe(true);
    const okEntry = lines.filter((l) => l.channelId === 'ch-ok').pop()!;
    expect(okEntry.status).toBe('sent');
  });

  it('watchdog: a channel that never settles becomes unknown without blocking', async () => {
    const h = await createHarness({
      policy: { sendTimeoutSeconds: 0.05 },
      fake: { hang: true },
      watchdogGraceMs: 20,
    });
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    const lines = await readLines(h.dir);
    const last = lines[lines.length - 1]!;
    expect(last.status).toBe('failed');
    expect(last.errorClass).toBe('unknown');
    expect(last.duplicateRisk).toBe(true);
    expect(last.final).toBe(true);
    await h.dispatcher.evaluateNow();
    const after = await readLines(h.dir);
    expect(after.filter((l) => l.status === 'sending')).toHaveLength(1);
    expect(after[after.length - 1]!.status).toBe('failed');
  });

  it('AC-24 (delivery side): unknown results are never retried automatically', async () => {
    const h = await createHarness({
      fake: { result: () => ({ ok: false, errorClass: 'unknown', error: 'ETIMEDOUT' }) },
    });
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    h.advance(600_000);
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    const last = (await readLines(h.dir)).pop()!;
    expect(last.errorClass).toBe('unknown');
    expect(last.duplicateRisk).toBe(true);
    expect(last.final).toBe(true);
    expect(last.attempt).toBe(1);
  });

  it('AC-28: a pending item is delivered after a restart', async () => {
    const h = await createHarness();
    // The previous run recorded the item as `pending` but never sent it.
    await seedPending(h.store, WAITING_ITEM);
    h.world.projects = [makeProject({ waiting: true })];
    const restarted = await h.restart();
    await restarted.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    const lines = await readLines(h.dir);
    expect(lines.map((l) => l.status)).toEqual(['pending', 'sending', 'sent']);
  });

  it('AC-29: an already-sent key is not sent again after a restart', async () => {
    const h = await createHarness();
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    const restarted = await h.restart();
    await restarted.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    const lines = await readLines(h.dir);
    expect(lines.filter((l) => l.status === 'sent')).toHaveLength(1);
  });

  it('startup reconciliation turns an interrupted sending record into a final unknown failure', async () => {
    const h = await createHarness();
    const store = new NotificationDeliveryStore(path.join(h.dir, 'notifications'));
    await store.append({
      at: '2027-01-01T00:00:00.000Z',
      deliveryKey: 'p:a:question:q1:owner-qq-email',
      itemId: 'p:a:question:q1',
      channelId: 'owner-qq-email',
      kind: 'agent_question',
      projectId: 'p',
      projectName: 'Demo Project',
      agentId: 'a',
      agentTitle: 'Agent A',
      round: 1,
      status: 'sending',
      attempt: 1,
    });
    h.world.projects = [makeProject({ questions: true })];
    const restarted = await h.restart();
    const lines = await readLines(h.dir);
    const last = lines[lines.length - 1]!;
    expect(last.status).toBe('failed');
    expect(last.errorClass).toBe('unknown');
    expect(last.duplicateRisk).toBe(true);
    expect(last.final).toBe(true);
    await restarted.evaluateNow();
    expect(h.fake.sent).toHaveLength(0);
  });

  it('a sending record with no in-flight send is recorded as a final unknown failure, never retried', async () => {
    const h = await createHarness();
    h.world.projects = [makeProject({ questions: true })];
    // A send was recorded as `sending` but its result never landed (e.g. the
    // result write failed, or the process died before recording the outcome).
    await h.store.append({
      at: '2027-01-01T00:00:00.000Z',
      deliveryKey: 'p:a:question:q1:owner-qq-email',
      itemId: 'p:a:question:q1',
      channelId: 'owner-qq-email',
      kind: 'agent_question',
      projectId: 'p',
      projectName: 'Demo Project',
      agentId: 'a',
      agentTitle: 'Agent A',
      round: 1,
      status: 'sending',
      attempt: 1,
    });
    await h.dispatcher.evaluateNow();
    const lines = await readLines(h.dir);
    const last = lines[lines.length - 1]!;
    expect(last.status).toBe('failed');
    expect(last.errorClass).toBe('unknown');
    expect(last.duplicateRisk).toBe(true);
    expect(last.final).toBe(true);
    expect(last.attempt).toBe(1);
    expect(h.fake.sent).toHaveLength(0);

    // Once recorded as final, later evaluations never pick it up again.
    h.advance(600_000);
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(0);
    const after = await readLines(h.dir);
    expect(after).toHaveLength(lines.length);
  });

  it('AC-30: closing an item marks a sent record resolved and a pending record skipped without sending', async () => {
    const h = await createHarness();
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    // A waiting item was recorded as pending by an earlier run but never sent.
    await seedPending(h.store, WAITING_ITEM);
    let lines = await readLines(h.dir);
    expect(lines.filter((l) => l.itemId === 'p:w:waiting:1').map((l) => l.status)).toEqual([
      'pending',
    ]);

    // Both items disappear (question answered/closed, worker recovered).
    h.world.projects = [makeProject({})];
    await h.dispatcher.evaluateNow();
    lines = await readLines(h.dir);
    const sentLines = lines.filter((l) => l.itemId === 'p:a:question:q1');
    expect(sentLines[sentLines.length - 1]!.status).toBe('resolved');
    expect(sentLines[sentLines.length - 1]!.resolvedAt).toBeDefined();
    const waitingLines = lines.filter((l) => l.itemId === 'p:w:waiting:1');
    expect(waitingLines[waitingLines.length - 1]!.status).toBe('skipped');
    expect(h.fake.sent).toHaveLength(1);
  });

  it('AC-9: an item that resolves before delivery is skipped', async () => {
    const h = await createHarness();
    // The item was recorded as pending by an earlier run but is gone
    // before this one can send it.
    await seedPending(h.store, WAITING_ITEM);
    h.world.projects = [makeProject({})];
    await h.dispatcher.evaluateNow();
    const lines = await readLines(h.dir);
    expect(lines[lines.length - 1]!.status).toBe('skipped');
    expect(h.fake.sent).toHaveLength(0);
  });

  it('AC-32: deleting a project skips unsent items and keeps sent history', async () => {
    const h = await createHarness();
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    // An unsent item of the project is still pending when the project is deleted.
    await seedPending(h.store, WAITING_ITEM);
    h.world.projects = [];
    await h.dispatcher.onProjectDeleted('p');
    const lines = await readLines(h.dir);
    expect(lines.filter((l) => l.itemId === 'p:w:waiting:1').pop()!.status).toBe('skipped');
    expect(lines.filter((l) => l.itemId === 'p:a:question:q1').pop()!.status).toBe('sent');
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
  });

  it('AC-41 (core): disabling stops deliveries immediately; re-enabling delivers new items once', async () => {
    const h = await createHarness();
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);

    h.cfg.enabled = false;
    h.world.projects = [makeProject({ questions: true, waiting: true })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);

    h.cfg.enabled = true;
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent.map((n) => n.deliveryKey).sort()).toEqual([
      'p:a:question:q1:owner-qq-email',
      'p:w:waiting:1:owner-qq-email',
    ]);
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(2);
  });

  it('AC-36: delivery lines hold metadata only, never the body or secrets', async () => {
    const h = await createHarness();
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    const raw = await readFile(path.join(h.dir, 'notifications', 'deliveries.jsonl'), 'utf8');
    expect(raw).not.toContain('SENTINEL_QUESTION_TEXT');
    expect(raw).not.toContain('SENTINEL_ENV_VALUE');
    expect(raw).not.toContain('SENTINEL_AUTH_CODE');
    const allowed = new Set([
      'schema',
      'at',
      'deliveryKey',
      'itemId',
      'channelId',
      'kind',
      'projectId',
      'projectName',
      'agentId',
      'agentTitle',
      'round',
      'status',
      'attempt',
      'errorClass',
      'errorMessage',
      'externalId',
      'duplicateRisk',
      'final',
      'nextAttemptAt',
      'resolvedAt',
    ]);
    for (const line of await readLines(h.dir)) {
      for (const key of Object.keys(line)) {
        expect(allowed.has(key)).toBe(true);
      }
    }
  });

  it('records reconciliation metadata in state.json', async () => {
    const h = await createHarness();
    h.world.projects = [makeProject({ questions: true })];
    await h.dispatcher.evaluateNow();
    expect(h.dispatcher.lastReconciledAt).toBe('2027-01-01T00:00:00.000Z');
    const state = JSON.parse(
      await readFile(path.join(h.dir, 'notifications', 'state.json'), 'utf8'),
    ) as { lastReconciledAt: string };
    expect(state.lastReconciledAt).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('NotificationDispatcher: owner action requests', () => {
  it('AC-1/AC-5/AC-6: delivers owner_action_required once with the external link', async () => {
    const h = await createHarness();
    h.world.projects = [makeProject({ ownerRequest: {} })];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
    const sent = h.fake.sent[0]!;
    expect(sent.kind).toBe('owner_action_required');
    expect(sent.itemId).toBe('p:a:action:mr:owner/repo#11');
    expect(sent.deliveryKey).toBe('p:a:action:mr:owner/repo#11:owner-qq-email');
    expect(sent.summary).toBe('MR #11 已创建，等待你在 GitHub 上审查并合并。');
    expect(sent.actionUrl).toBe('https://github.com/owner/repo/pull/11');
    expect(sent.details.map((fact) => fact.label)).toEqual(['需要你处理', '处理方式']);

    // Evaluating again never re-sends the same item.
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);
  });

  it('AC-4: when the request resolves, a sent delivery becomes resolved and an unsent one skipped', async () => {
    const project = makeProject({ ownerRequest: {} });
    const h = await createHarness();
    h.world.projects = [project];
    await h.dispatcher.evaluateNow();
    expect(h.fake.sent).toHaveLength(1);

    // The request is resolved (e.g. mr-wait-merge merged, or round_end close).
    project.snapshot.ownerRequests.a![0]!.status = 'resolved';
    await h.dispatcher.evaluateNow();
    const after = await readLines(h.dir);
    const last = after[after.length - 1]!;
    expect(last.status).toBe('resolved');
    expect(last.itemId).toBe('p:a:action:mr:owner/repo#11');
    expect(typeof last.resolvedAt).toBe('string');
    expect(h.fake.sent).toHaveLength(1);

    // An unsent (pending) delivery whose item disappears becomes skipped.
    const skipped = await createHarness();
    await seedPending(skipped.store, {
      itemId: 'p:a:action:mr:owner/repo#12',
      kind: 'owner_action_required',
      agentId: 'a',
      agentTitle: 'Agent A',
      round: 1,
    });
    skipped.world.projects = [makeProject({ ownerRequest: null })];
    await skipped.dispatcher.evaluateNow();
    const skippedLines = await readLines(skipped.dir);
    const skippedLast = skippedLines[skippedLines.length - 1]!;
    expect(skippedLast.status).toBe('skipped');
    expect(skipped.fake.sent).toHaveLength(0);
  });
});
