import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { ENV_SECRET_MASK } from '@brook/contracts';
import { AGENT_PROTOCOL_VERSION } from '@brook/agent-runtime';
import {
  createFakeNotificationChannelProvider,
  loadAppConfig,
  type FakeNotificationChannelProvider,
  type FakeProviderScript,
  type NotificationChannelProvider,
  type ProductService,
  type ProjectSnapshot,
} from '@brook/core';
import { buildApp } from '../src/app.js';
import { createService } from '../src/bootstrap.js';
import { SseHub } from '../src/sse.js';
import type { ConversationManager } from '../src/conversations.js';
import { qqEmailProvider } from '../src/notification-channels/qq-email.js';

interface Harness {
  app: FastifyInstance;
  service: ProductService;
  conversations: ConversationManager;
  appDataDir: string;
  hub: SseHub;
  fake: FakeNotificationChannelProvider;
  close: () => Promise<void>;
}

const harnesses: Harness[] = [];

function header(revision: number) {
  return { 'if-match': String(revision) };
}

async function setup(options: {
  configure?: (config: Awaited<ReturnType<typeof loadAppConfig>>) => void;
  fake?: FakeProviderScript;
  providers?: NotificationChannelProvider[];
} = {}): Promise<Harness> {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-notif-test-'));
  const config = await loadAppConfig(appDataDir);
  config.ai.concurrency = 2;
  options.configure?.(config);
  const hub = new SseHub();
  const fake = createFakeNotificationChannelProvider(options.fake);
  const providers = options.providers ?? [fake];
  let service!: ProductService;
  const created = await createService({
    appDataDir,
    config,
    hub,
    toolApiBase: 'http://127.0.0.1:1',
    notificationChannelProviders: providers,
    log: () => undefined,
  });
  service = created.service;
  const conversations = created.conversations;
  const { app } = await buildApp({ service, hub, conversations });
  const harness: Harness = {
    app,
    service,
    conversations,
    appDataDir,
    hub,
    fake,
    close: async () => {
      await conversations.shutdown().catch(() => undefined);
      await app.close();
      await service.shutdown();
      await rm(appDataDir, { recursive: true, force: true });
    },
  };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.close().catch(() => undefined);
  }
});

async function ensureTestAgent(app: FastifyInstance, agent: Record<string, unknown>): Promise<void> {
  const ai = agent.ai as Record<string, unknown> | undefined;
  const nd: Record<string, unknown> = {
    schema: 'agent/v1',
    id: agent.id,
    name: agent.title ?? agent.id,
    revision: 1,
    pass_method: agent.pass_method,
    inputs: agent.inputs ?? [],
    outputs: agent.outputs ?? [],
    ...(ai ? { ai: { ...ai, skills: ai.skills ?? [] } } : {}),
  };
  const existing = await app.inject({ method: 'GET', url: `/api/agents/${String(agent.id)}` });
  if (existing.statusCode === 200) return;
  const created = await app.inject({ method: 'POST', url: '/api/agents', payload: { agent: nd } });
  if (created.statusCode !== 200) {
    throw new Error(`failed to create test agent: ${created.statusCode} ${created.body}`);
  }
}

async function startQuestionProject(
  harness: Harness,
  workflowId: string,
  question: string,
  name = 'Notify Project',
): Promise<{ projectId: string; question: string }> {
  const { app, service } = harness;
  const workflow = {
    schema: 'workflow-definition/v1',
    id: workflowId,
    name: 'Notify Smoke',
    revision: 1,
    agents: [
      {
        id: 'draft',
        title: 'Draft',
        pass_method: 'ai_ready',
        inputs: [],
        ai: {
          agent: 'product-writer',
          prompt: 'Draft the output and write artifacts/draft.md.',
          timeout_seconds: 30,
          ask_user_level: 'medium',
        },
      },
    ],
    edges: [],
  };
  for (const agent of workflow.agents) await ensureTestAgent(app, agent);
  const libraryWorkflow = {
    schema: 'workflow-definition/v2',
    id: workflow.id,
    name: `${workflow.name} ${workflowId}`,
    revision: 1,
    agents: workflow.agents.map((agent) => agent.id),
    edges: [],
    coordinator: {
      agent: 'fake',
      prompt: 'Diagnose the failed agent and either retry one agent or take no action.',
      timeout_seconds: 30,
      budget: { max_calls: 3 },
    },
  };
  const createdWorkflow = await app.inject({
    method: 'POST',
    url: '/api/workflows',
    payload: { workflow: libraryWorkflow },
  });
  expect(createdWorkflow.statusCode, createdWorkflow.body).toBe(200);
  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    payload: { name, workflowId },
  });
  expect(created.statusCode).toBe(200);
  const snapshot = created.json() as ProjectSnapshot;
  const startRes = await app.inject({
    method: 'POST',
    url: `/api/projects/${snapshot.project.id}/start`,
    headers: header(snapshot.project.revision),
    payload: {},
  });
  expect(startRes.statusCode).toBe(200);
  await waitFor(service, snapshot.project.id, (s) => s.agents.draft?.phase === 'awaiting_answer');
  return { projectId: snapshot.project.id, question };
}

async function waitFor(
  service: ProductService,
  projectId: string,
  predicate: (snapshot: ProjectSnapshot) => boolean,
  timeoutMs = 15000,
): Promise<ProjectSnapshot> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const snapshot = service.getProjectSnapshot(projectId);
    if (predicate(snapshot)) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('timed out waiting for project state');
}

const WAIT_FOR_FLAG_SCRIPT = [
  "import { promises as fs } from 'node:fs';",
  'export default async function (ctx) {',
  "  await ctx.writeArtifact('artifacts/started.txt', String(ctx.round));",
  '  const flag = ctx.workspaceDir + "/artifacts/continue-" + ctx.round + ".flag";',
  '  const deadline = Date.now() + 15000;',
  '  while (Date.now() < deadline) {',
  '    try {',
  '      await fs.access(flag);',
  '      return;',
  '    } catch {}',
  '    await new Promise((resolve) => setTimeout(resolve, 20));',
  '  }',
  "  throw new Error('timed out waiting for test continue flag');",
  '}',
].join('\n');

async function startScriptProject(
  harness: Harness,
  workflowId: string,
  source = WAIT_FOR_FLAG_SCRIPT,
): Promise<{ projectId: string; agentId: string }> {
  const { app, service } = harness;
  const agentId = `script-${workflowId}`;
  const agentRes = await app.inject({
    method: 'POST',
    url: '/api/agents',
    payload: {
      agent: {
        schema: 'agent/v1',
        id: agentId,
        name: `Script ${workflowId}`,
        revision: 1,
        pass_method: 'ai_ready',
        inputs: [],
        outputs: [],
        script: { language: 'typescript', source, timeout_seconds: 30 },
      },
    },
  });
  expect(agentRes.statusCode, agentRes.body).toBe(200);
  const workflowRes = await app.inject({
    method: 'POST',
    url: '/api/workflows',
    payload: {
      workflow: {
        schema: 'workflow-definition/v2',
        id: workflowId,
        name: `Script Flow ${workflowId}`,
        revision: 1,
        agents: [agentId],
        edges: [],
        coordinator: {
          agent: 'fake',
          prompt: 'Diagnose the failed agent and either retry one agent or take no action.',
          timeout_seconds: 30,
          budget: { max_calls: 3 },
        },
      },
    },
  });
  expect(workflowRes.statusCode, workflowRes.body).toBe(200);
  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    payload: { name: `Script Project ${workflowId}`, workflowId },
  });
  expect(created.statusCode, created.body).toBe(200);
  const snapshot = created.json() as ProjectSnapshot;
  const startRes = await app.inject({
    method: 'POST',
    url: `/api/projects/${snapshot.project.id}/start`,
    headers: header(snapshot.project.revision),
    payload: {},
  });
  expect(startRes.statusCode, startRes.body).toBe(200);
  await waitFor(service, snapshot.project.id, (s) => s.agents[agentId]?.phase === 'ai_drafting');
  return { projectId: snapshot.project.id, agentId };
}

async function activeAttempt(harness: Harness, projectId: string, agentId: string, round = 1) {
  for (let i = 0; i < 400; i += 1) {
    const snapshot = harness.service.getProjectSnapshot(projectId);
    const state = snapshot.agents[agentId];
    const record = harness.service
      .getAttemptRegistry()
      .list()
      .find(
        (entry) =>
          entry.projectId === projectId &&
          entry.agentId === agentId &&
          entry.role === 'agent' &&
          entry.active &&
          entry.round === round &&
          // Wait until the prepareAttempt command is committed: the tool API
          // validates credentials against the committed snapshot.
          state?.status === 'running' &&
          state.phase === 'ai_drafting' &&
          state.ai.active_attempt_id === entry.attemptId,
      );
    if (record) return record;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('timed out waiting for an active attempt');
}

async function callAttemptTool(
  harness: Harness,
  attempt: { attemptId: string; token: string },
  tool: string,
  args: Record<string, unknown>,
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const res = await harness.app.inject({
    method: 'POST',
    url: `/internal/attempts/${attempt.attemptId}/tool`,
    headers: {
      authorization: `Bearer ${attempt.token}`,
      'x-agent-protocol-version': String(AGENT_PROTOCOL_VERSION),
    },
    payload: { tool, args },
  });
  return { statusCode: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function releaseScript(harness: Harness, projectId: string, round: number): Promise<void> {
  const res = await harness.app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/files`,
    payload: { path: `artifacts/continue-${round}.flag`, content: 'go' },
  });
  expect(res.statusCode, res.body).toBe(200);
}

function configureQuestions(
  question: string,
): (config: Awaited<ReturnType<typeof loadAppConfig>>) => void {
  return (config) => {
    const profile = config.agentProfiles['product-writer'];
    if (profile) profile.options.fake = { askQuestions: [question] };
  };
}

function notificationsConfig(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    publicBaseUrl: 'https://brook.example.com',
    channels: [
      { id: 'fake-channel', kind: 'fake', enabled: true, config: {}, credentials: {} },
    ],
    ...overrides,
  };
}

async function deliveries(app: FastifyInstance, limit = 50) {
  const res = await app.inject({ method: 'GET', url: `/api/notifications/deliveries?limit=${limit}` });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    deliveries: Array<Record<string, unknown>>;
  };
}

describe('notifications: default off and zero side effects', () => {
  it('AC-10: no notifications section means no sends, no directory and unchanged behaviour', async () => {
    const h = await setup({ configure: configureQuestions('Should we ship?') });
    const { projectId } = await startQuestionProject(h, 'notify-off', 'Should we ship?');

    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(0);
    await expect(stat(path.join(h.appDataDir, 'notifications'))).rejects.toThrow();

    const settings = await h.app.inject({ method: 'GET', url: '/api/notifications/settings' });
    expect(settings.statusCode).toBe(200);
    const view = settings.json();
    expect(view.enabled).toBe(false);
    expect(view.active).toBe(false);
    expect(view.channels).toEqual([]);
    expect(view.problems).toEqual([]);
    expect(view.providers.map((p: { kind: string }) => p.kind)).toContain('fake');

    // Existing inbox behaviour is untouched.
    const inbox = h.service.getProjectSnapshot(projectId).inbox;
    expect(inbox.items.some((item) => item.kind === 'agent_question')).toBe(true);
    const inboxRes = await h.app.inject({ method: 'GET', url: '/api/inbox' });
    expect(inboxRes.statusCode).toBe(200);
  });

  it('AC-11: an enabled app switch with a disabled channel sends nothing', async () => {
    const h = await setup({
      configure: (config) => {
        configureQuestions('Should we ship?')(config);
        config.notifications = {
          enabled: true,
          channels: [{ id: 'fake-channel', kind: 'fake', enabled: false, config: {}, credentials: {} }],
        };
      },
    });
    await startQuestionProject(h, 'notify-channel-off', 'Should we ship?');
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(0);
    await expect(stat(path.join(h.appDataDir, 'notifications'))).rejects.toThrow();
  });
});

describe('notifications: fake channel end-to-end over HTTP', () => {
  it('AC-13/25/30/40: delivers once, exposes recent deliveries without bodies, resolves on answer', async () => {
    const questionText = 'SENTINEL_QUESTION_BODY_SHOULD_NOT_APPEAR';
    const h = await setup({
      configure: (config) => {
        configureQuestions(questionText)(config);
        config.notifications = notificationsConfig();
      },
    });
    const { projectId } = await startQuestionProject(h, 'notify-e2e', questionText);
    const snapshot = h.service.getProjectSnapshot(projectId);
    const openQuestion = snapshot.questions.draft!.find((q) => q.status === 'open')!;

    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(1);
    expect(h.fake.sent[0]!.deliveryKey).toBe(
      `${projectId}:draft:question:${openQuestion.id}:fake-channel`,
    );
    expect(h.fake.sent[0]!.link).toBe(
      `https://brook.example.com/projects/${projectId}/agents/draft`,
    );

    // Dedupe: evaluating again never re-sends.
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(1);

    const first = await deliveries(h.app);
    const sentEntry = first.deliveries.find(
      (entry) => entry.itemId === `${projectId}:draft:question:${openQuestion.id}`,
    )!;
    expect(sentEntry.status).toBe('sent');
    expect(sentEntry.channelId).toBe('fake-channel');
    expect(sentEntry.projectName).toBe('Notify Project');
    expect(sentEntry.agentTitle).toBe('Draft');
    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain(questionText);
    expect(serialized).not.toContain('SENTINEL_QUESTION_BODY_SHOULD_NOT_APPEAR');

    // Answering the question resolves the delivery record and stops notifications.
    const detail = await h.app.inject({ method: 'GET', url: `/api/projects/${projectId}/agents/draft` });
    const revision = (detail.json() as { state: { revision: number } }).state.revision;
    const answerRes = await h.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/agents/draft/questions/${openQuestion.id}/answer`,
      headers: header(revision),
      payload: { answer: 'Yes, ship it.' },
    });
    expect(answerRes.statusCode).toBe(200);
    await waitFor(h.service, projectId, (s) => s.agents.draft?.status === 'passed');
    await h.service.runNotificationEvaluationNow();

    const after = await deliveries(h.app);
    const resolved = after.deliveries.find(
      (entry) => entry.itemId === `${projectId}:draft:question:${openQuestion.id}`,
    )!;
    expect(resolved.status).toBe('resolved');
    expect(resolved.resolvedAt).toBeTruthy();
    expect(h.fake.sent).toHaveLength(1);
  });

  it('AC-39 (backend): test notification runs the channel test and does not write deliveries', async () => {
    const h = await setup({
      configure: (config) => {
        config.notifications = notificationsConfig();
      },
    });
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/notifications/channels/fake-channel/test',
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const result = res.json() as { ok: boolean; externalId?: string; at: string };
    expect(result.ok).toBe(true);
    expect(result.externalId).toBeTruthy();
    expect(result.at).toBeTruthy();
    expect(h.fake.testCalls).toBe(1);
    await expect(
      stat(path.join(h.appDataDir, 'notifications', 'deliveries.jsonl')),
    ).rejects.toThrow();

    const missing = await h.app.inject({
      method: 'POST',
      url: '/api/notifications/channels/nope/test',
      payload: {},
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('not_found');
  });

  it('AC-41/12: disabling takes effect immediately; re-enabling delivers once', async () => {
    const h = await setup({
      configure: (config) => {
        configureQuestions('Question for switching?')(config);
        config.notifications = notificationsConfig({ enabled: false });
      },
    });
    const first = await startQuestionProject(h, 'notify-switch', 'Question for switching?', 'P1');
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(0);

    const enable = await h.app.inject({
      method: 'PUT',
      url: '/api/notifications/settings',
      payload: {
        enabled: true,
        publicBaseUrl: 'https://brook.example.com',
        channels: [{ id: 'fake-channel', kind: 'fake', enabled: true, config: {}, credentials: {} }],
      },
    });
    expect(enable.statusCode).toBe(200);
    expect(enable.json().active).toBe(true);
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent.filter((n) => n.deliveryKey.startsWith(first.projectId))).toHaveLength(1);

    // Switch off again: no new deliveries.
    const disable = await h.app.inject({
      method: 'PUT',
      url: '/api/notifications/settings',
      payload: {
        enabled: false,
        publicBaseUrl: 'https://brook.example.com',
        channels: [{ id: 'fake-channel', kind: 'fake', enabled: true, config: {}, credentials: {} }],
      },
    });
    expect(disable.statusCode).toBe(200);
    const second = await startQuestionProject(h, 'notify-switch-2', 'Question for switching?', 'P2');
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent.filter((n) => n.deliveryKey.startsWith(second.projectId))).toHaveLength(0);
    expect(h.fake.sent).toHaveLength(1);

    // Re-enable: the still-open second project notification is delivered once.
    const reenable = await h.app.inject({
      method: 'PUT',
      url: '/api/notifications/settings',
      payload: {
        enabled: true,
        publicBaseUrl: 'https://brook.example.com',
        channels: [{ id: 'fake-channel', kind: 'fake', enabled: true, config: {}, credentials: {} }],
      },
    });
    expect(reenable.statusCode).toBe(200);
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent.filter((n) => n.deliveryKey.startsWith(second.projectId))).toHaveLength(1);
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent.filter((n) => n.deliveryKey.startsWith(second.projectId))).toHaveLength(1);
  });

  it('AC-31: a continuously failing channel does not affect owner actions or events', async () => {
    const h = await setup({
      configure: (config) => {
        configureQuestions('Can we answer under failure?')(config);
        config.notifications = notificationsConfig();
      },
      fake: {
        result: () => {
          throw new Error('channel exploded');
        },
      },
    });
    const { projectId } = await startQuestionProject(h, 'notify-failing', 'Can we answer under failure?');
    const snapshot = h.service.getProjectSnapshot(projectId);
    const openQuestion = snapshot.questions.draft!.find((q) => q.status === 'open')!;

    await h.service.runNotificationEvaluationNow();
    const record = (await deliveries(h.app)).deliveries.find(
      (entry) => entry.itemId === `${projectId}:draft:question:${openQuestion.id}`,
    )!;
    expect(record.status).toBe('failed');
    expect(record.errorClass).toBe('unknown');

    const detail = await h.app.inject({ method: 'GET', url: `/api/projects/${projectId}/agents/draft` });
    const revision = (detail.json() as { state: { revision: number } }).state.revision;
    const started = Date.now();
    const answerRes = await h.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/agents/draft/questions/${openQuestion.id}/answer`,
      headers: header(revision),
      payload: { answer: 'Yes.' },
    });
    expect(answerRes.statusCode).toBe(200);
    expect(Date.now() - started).toBeLessThan(2000);
    await waitFor(h.service, projectId, (s) => s.agents.draft?.status === 'passed');
    const passed = h.service.getProjectSnapshot(projectId);
    expect(passed.agents.draft?.status).toBe('passed');
    const eventsRes = await h.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const types = (eventsRes.json().events as Array<{ type: string }>).map((e) => e.type);
    expect(types).toContain('agent.ai.question_answered');
    expect(types).toContain('agent.passed');
    expect(types.some((type) => type.includes('notif'))).toBe(false);
  });

  it('AC-32: deleting a project converges deliveries without errors', async () => {
    const h = await setup({
      configure: (config) => {
        configureQuestions('Delete me?')(config);
        config.notifications = notificationsConfig();
      },
    });
    const { projectId } = await startQuestionProject(h, 'notify-delete', 'Delete me?');
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(1);

    const deleteRes = await h.app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}`,
      payload: { confirm: true },
    });
    expect(deleteRes.statusCode).toBe(200);
    await h.service.runNotificationEvaluationNow();
    const after = await deliveries(h.app);
    expect(after.deliveries.some((entry) => entry.projectId === projectId)).toBe(true);
    expect(h.fake.sent).toHaveLength(1);
  });
});

describe('notifications: settings, masking and validation over HTTP', () => {
  it('AC-17/38: credentials are masked on read and a submitted mask keeps the stored value', async () => {
    const h = await setup({
      configure: (config) => {
        config.environment = { NOTIFY_LEAK_SENTINEL: 'SENTINEL_ENV_VALUE' };
      },
      providers: [qqEmailProvider],
    });
    const payload = {
      enabled: true,
      publicBaseUrl: 'https://brook.example.com',
      channels: [
        {
          id: 'owner-qq-email',
          kind: 'qq-email',
          enabled: true,
          config: {
            host: 'smtp.qq.com',
            port: 465,
            secure: true,
            user: 'owner@qq.com',
            from: 'owner@qq.com',
            to: 'owner@qq.com',
          },
          credentials: { authCode: 'AUTH-CODE-1' },
        },
      ],
    };
    const saved = await h.app.inject({ method: 'PUT', url: '/api/notifications/settings', payload });
    expect(saved.statusCode).toBe(200);
    const savedView = saved.json();
    expect(savedView.channels[0].credentials.authCode).toBe(ENV_SECRET_MASK);
    expect(JSON.stringify(savedView)).not.toContain('AUTH-CODE-1');
    expect(JSON.stringify(savedView)).not.toContain('SENTINEL_ENV_VALUE');
    expect(savedView.channels[0].displayName).toBe('QQ 邮箱');
    expect(savedView.channels[0].kind).toBe('qq-email');
    expect(savedView.channels[0].enabled).toBe(true);

    const configYaml = await readFile(path.join(h.appDataDir, 'config.yaml'), 'utf8');
    expect(configYaml).toContain('AUTH-CODE-1');
    expect(configYaml.indexOf('AUTH-CODE-1')).toBeGreaterThan(configYaml.indexOf('notifications'));

    // Submit the mask again with a changed display field: the stored code survives.
    const second = await h.app.inject({
      method: 'PUT',
      url: '/api/notifications/settings',
      payload: {
        ...payload,
        channels: [
          {
            ...payload.channels[0]!,
            config: { ...payload.channels[0]!.config, host: 'smtp.qq.com' },
            credentials: { authCode: ENV_SECRET_MASK },
          },
        ],
      },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().channels[0].credentials.authCode).toBe(ENV_SECRET_MASK);
    const configAfter = await readFile(path.join(h.appDataDir, 'config.yaml'), 'utf8');
    expect(configAfter).toContain('AUTH-CODE-1');

    const view = await h.app.inject({ method: 'GET', url: '/api/notifications/settings' });
    expect(view.statusCode).toBe(200);
    expect(view.json().channels[0].credentials.authCode).toBe(ENV_SECRET_MASK);
    expect(JSON.stringify(view.json())).not.toContain('AUTH-CODE-1');
  });

  it('AC-20/22: invalid settings are rejected with bad_request and leave saved channels intact', async () => {
    const h = await setup({ providers: [qqEmailProvider] });
    const baseChannel = {
      id: 'owner-qq-email',
      kind: 'qq-email',
      enabled: true,
      config: {
        host: 'smtp.qq.com',
        port: 465,
        secure: true,
        user: 'owner@qq.com',
      },
      credentials: { authCode: 'AUTH-CODE-1' },
    };
    const ok = await h.app.inject({
      method: 'PUT',
      url: '/api/notifications/settings',
      payload: { enabled: true, publicBaseUrl: '', channels: [baseChannel] },
    });
    expect(ok.statusCode).toBe(200);

    const badPort = await h.app.inject({
      method: 'PUT',
      url: '/api/notifications/settings',
      payload: {
        enabled: true,
        publicBaseUrl: '',
        channels: [{ ...baseChannel, config: { ...baseChannel.config, secure: false } }],
      },
    });
    expect(badPort.statusCode).toBe(400);
    expect(badPort.json().error.code).toBe('bad_request');
    expect(badPort.json().error.message).toContain('端口 465');
    expect(badPort.json().error.details.channelId).toBe('owner-qq-email');

    const unknownKind = await h.app.inject({
      method: 'PUT',
      url: '/api/notifications/settings',
      payload: {
        enabled: true,
        publicBaseUrl: '',
        channels: [{ ...baseChannel, kind: 'carrier-pigeon' }],
      },
    });
    expect(unknownKind.statusCode).toBe(400);
    expect(unknownKind.json().error.message).toContain('不支持的通道类型');

    const missingFields = await h.app.inject({
      method: 'PUT',
      url: '/api/notifications/settings',
      payload: {
        enabled: true,
        publicBaseUrl: '',
        channels: [{ ...baseChannel, config: { host: 'smtp.qq.com' }, credentials: {} }],
      },
    });
    expect(missingFields.statusCode).toBe(400);
    expect(missingFields.json().error.code).toBe('bad_request');

    const badUrl = await h.app.inject({
      method: 'PUT',
      url: '/api/notifications/settings',
      payload: { enabled: true, publicBaseUrl: 'not-a-url', channels: [baseChannel] },
    });
    expect(badUrl.statusCode).toBe(400);
    expect(badUrl.json().error.message).toContain('publicBaseUrl');

    // The previously saved channel is untouched after all those rejected saves.
    const view = await h.app.inject({ method: 'GET', url: '/api/notifications/settings' });
    expect(view.json().channels).toHaveLength(1);
    expect(view.json().channels[0].problems).toEqual([]);
    expect(view.json().channels[0].problems).not.toContain('端口 465 需要 secure=true（Implicit TLS）');
    expect(view.json().problems).toEqual([]);
  });

  it('AC-20/40: invalid deliveries limit is rejected', async () => {
    const h = await setup({ configure: (config) => { config.notifications = notificationsConfig(); } });
    const bad = await h.app.inject({ method: 'GET', url: '/api/notifications/deliveries?limit=abc' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('bad_request');
    const tooBig = await h.app.inject({ method: 'GET', url: '/api/notifications/deliveries?limit=500' });
    expect(tooBig.statusCode).toBe(400);
    const ok = await h.app.inject({ method: 'GET', url: '/api/notifications/deliveries' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ deliveries: [] });
  });
});

describe('notifications: one item set shared with the Inbox', () => {
  async function startManualProject(
    harness: Harness,
    workflowId: string,
  ): Promise<{ projectId: string }> {
    const { app, service } = harness;
    const agentId = `manual-${workflowId}`;
    await ensureTestAgent(app, {
      id: agentId,
      title: 'Manual step',
      pass_method: 'owner_submit',
    });
    const createdWorkflow = await app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        workflow: {
          schema: 'workflow-definition/v2',
          id: workflowId,
          name: `Manual ${workflowId}`,
          revision: 1,
          agents: [agentId],
          edges: [],
          coordinator: {
            agent: 'fake',
            prompt: 'Diagnose the failed agent and either retry one agent or take no action.',
            timeout_seconds: 30,
            budget: { max_calls: 3 },
          },
        },
      },
    });
    expect(createdWorkflow.statusCode, createdWorkflow.body).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Manual Project', workflowId },
    });
    expect(created.statusCode, created.body).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${snapshot.project.id}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    expect(startRes.statusCode, startRes.body).toBe(200);
    await waitFor(service, snapshot.project.id, (s) => s.agents[agentId]?.phase === 'human_work');
    return { projectId: snapshot.project.id };
  }

  it('a node with no automated worker notifies the owner (owner_work_required) and shows in the Inbox', async () => {
    const h = await setup({ configure: (config) => { config.notifications = notificationsConfig(); } });
    const { projectId } = await startManualProject(h, 'notify-manual');

    // Inbox: the manual step is an owner item, with a stable id.
    const inbox = h.service.getProjectSnapshot(projectId).inbox;
    const manualItem = inbox.items.find((item) => item.kind === 'owner_work_required');
    expect(manualItem).toBeTruthy();
    expect(manualItem!.id).toBe(`${projectId}:manual-notify-manual:work:1`);
    const inboxRes = await h.app.inject({ method: 'GET', url: '/api/inbox' });
    expect(inboxRes.statusCode).toBe(200);
    const apiIds = (inboxRes.json().items as Array<{ id: string }>).map((item) => item.id).sort();
    expect(apiIds).toEqual([manualItem!.id]);

    // Notification: the very same item id is delivered once.
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(1);
    expect(h.fake.sent[0]!.kind).toBe('owner_work_required');
    expect(h.fake.sent[0]!.itemId).toBe(manualItem!.id);
    expect(h.fake.sent[0]!.summary).toContain('没有自动化 worker');

    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(1);
  });
});

describe('owner action requests (notifyOwner / resolveOwnerAction over the attempt tool API)', () => {
  it('AC-1/AC-3/AC-4/AC-5: persists the request, notifies once, is idempotent, rejects bad URLs and resolves after merge', async () => {
    const h = await setup({
      configure: (config) => {
        config.notifications = notificationsConfig();
      },
    });
    const { projectId, agentId } = await startScriptProject(h, 'owner-action-smoke');
    const attempt = await activeAttempt(h, projectId, agentId, 1);
    const itemId = `${projectId}:${agentId}:action:mr:owner/repo#11`;
    const notifyArgs = {
      id: 'mr:owner/repo#11',
      title: 'MR #11 等待你审查合并',
      message: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
      url: 'https://github.com/owner/repo/pull/11',
    };

    const first = await callAttemptTool(h, attempt, 'notifyOwner', notifyArgs);
    expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({
      ok: true,
      result: {
        schema: 'owner-request/v1',
        id: 'mr:owner/repo#11',
        agent_id: agentId,
        round: 1,
        attempt_id: attempt.attemptId,
        title: notifyArgs.title,
        message: notifyArgs.message,
        url: notifyArgs.url,
        status: 'open',
        resolved_at: null,
        resolved_by: null,
      },
    });

    const snapshot = h.service.getProjectSnapshot(projectId);
    expect(snapshot.ownerRequests[agentId]).toHaveLength(1);
    expect(snapshot.ownerRequests[agentId]![0]).toMatchObject({
      id: 'mr:owner/repo#11',
      status: 'open',
    });
    const inboxItem = snapshot.inbox.items.find((item) => item.id === itemId);
    expect(inboxItem).toMatchObject({
      kind: 'owner_action_required',
      agentId,
      round: 1,
      title: notifyArgs.title,
      summary: notifyArgs.message,
      url: notifyArgs.url,
    });
    const projectRes = await h.app.inject({ method: 'GET', url: `/api/projects/${projectId}` });
    expect(projectRes.statusCode).toBe(200);
    expect((projectRes.json() as { ownerRequests: Record<string, unknown[]> }).ownerRequests[agentId]).toHaveLength(1);
    const inboxRes = await h.app.inject({ method: 'GET', url: '/api/inbox' });
    expect((inboxRes.json().items as Array<{ id: string }>).map((item) => item.id)).toContain(itemId);

    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(1);
    const sent = h.fake.sent[0]!;
    expect(sent.kind).toBe('owner_action_required');
    expect(sent.itemId).toBe(itemId);
    expect(sent.deliveryKey).toBe(`${itemId}:fake-channel`);
    expect(sent.summary).toBe(notifyArgs.message);
    expect(sent.actionUrl).toBe(notifyArgs.url);
    expect(sent.link).toBe(`https://brook.example.com/projects/${projectId}/agents/${agentId}`);
    expect(sent.details.map((fact) => fact.label)).toEqual(['需要你处理', '处理方式']);

    // AC-3: the same stable id is idempotent: no new record, event or notification.
    const eventsBefore = await h.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events`,
    });
    const createdBefore = (eventsBefore.json().events as Array<{ type: string }>).filter(
      (event) => event.type === 'agent.owner_request.created',
    ).length;
    const second = await callAttemptTool(h, attempt, 'notifyOwner', notifyArgs);
    expect(second.body).toMatchObject({
      ok: true,
      result: { id: 'mr:owner/repo#11', status: 'open' },
    });
    expect(h.service.getProjectSnapshot(projectId).ownerRequests[agentId]).toHaveLength(1);
    const eventsAfter = await h.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events`,
    });
    expect(
      (eventsAfter.json().events as Array<{ type: string }>).filter(
        (event) => event.type === 'agent.owner_request.created',
      ).length,
    ).toBe(createdBefore);
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(1);

    // AC-2: the MCP tool name (workflow_notify_owner) is accepted as the same call.
    const viaMcpName = await callAttemptTool(h, attempt, 'workflow_notify_owner', notifyArgs);
    expect(viaMcpName.statusCode).toBe(200);
    expect(viaMcpName.body).toMatchObject({
      ok: true,
      result: { id: 'mr:owner/repo#11', status: 'open' },
    });
    expect(h.service.getProjectSnapshot(projectId).ownerRequests[agentId]).toHaveLength(1);

    // AC-5: unsafe URLs are rejected and never fail the script stage.
    const userinfo = await callAttemptTool(h, attempt, 'notifyOwner', {
      id: 'mr:bad#1',
      title: 't',
      message: 'm',
      url: 'https://user:pw@example.com/x',
    });
    expect(userinfo.statusCode).toBe(200);
    expect(userinfo.body).toMatchObject({ ok: false, error: { code: 'invalid_url' } });
    const scheme = await callAttemptTool(h, attempt, 'notifyOwner', {
      id: 'mr:bad#2',
      title: 't',
      message: 'm',
      url: 'javascript:alert(1)',
    });
    expect(scheme.body).toMatchObject({ ok: false, error: { code: 'invalid_url' } });
    expect(h.service.getProjectSnapshot(projectId).ownerRequests[agentId]).toHaveLength(1);

    // AC-4/AC-6: resolveOwnerAction (e.g. mr-wait-merge merged) removes the item
    // and turns the already sent delivery into resolved.
    const resolved = await callAttemptTool(h, attempt, 'resolveOwnerAction', {
      id: 'mr:owner/repo#11',
    });
    expect(resolved.body).toMatchObject({
      ok: true,
      result: { id: 'mr:owner/repo#11', status: 'resolved', resolved_by: 'agent' },
    });
    const afterResolve = h.service.getProjectSnapshot(projectId);
    expect(afterResolve.ownerRequests[agentId]![0]!.status).toBe('resolved');
    expect(afterResolve.inbox.items.some((item) => item.id === itemId)).toBe(false);
    const resolvedEventsRes = await h.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events`,
    });
    const resolvedEvent = (
      resolvedEventsRes.json().events as Array<{
        type: string;
        agentId?: string;
        data?: Record<string, unknown>;
      }>
    ).find((event) => event.type === 'agent.owner_request.resolved');
    expect(resolvedEvent).toBeDefined();
    expect(resolvedEvent?.agentId).toBe(agentId);
    expect(resolvedEvent?.data).toMatchObject({
      request_id: 'mr:owner/repo#11',
      resolved_by: 'agent',
      attempt_id: attempt.attemptId,
    });
    await h.service.runNotificationEvaluationNow();
    const resolvedDeliveries = await deliveries(h.app);
    const entry = resolvedDeliveries.deliveries.find((item) => item.itemId === itemId);
    expect(entry?.status).toBe('resolved');
    expect(entry?.resolvedAt).toBeTruthy();
    // Delivery records stay metadata-only: no title/message/url body leaks in.
    const serialized = JSON.stringify(resolvedDeliveries);
    expect(serialized).not.toContain('等待你审查合并');
    expect(serialized).not.toContain('https://github.com/owner/repo/pull/11');
    expect(h.fake.sent).toHaveLength(1);

    // Resolving again is a no-op, and the script stage still succeeds.
    const resolvedAgain = await callAttemptTool(h, attempt, 'resolveOwnerAction', {
      id: 'mr:owner/repo#11',
    });
    expect(resolvedAgain.body).toMatchObject({ ok: true, result: null });
    await releaseScript(h, projectId, 1);
    await waitFor(h.service, projectId, (s) => s.agents[agentId]?.status === 'passed');
  });

  it('AC-3/AC-4: a retry (new round) auto-closes the request and never repeats the notification', async () => {
    const h = await setup({
      configure: (config) => {
        config.notifications = notificationsConfig();
      },
    });
    const { projectId, agentId } = await startScriptProject(h, 'owner-action-retry');
    const attempt1 = await activeAttempt(h, projectId, agentId, 1);
    const notifyArgs = {
      id: 'mr:owner/repo#22',
      title: 'MR #22 等待你审查合并',
      message: 'MR #22 已创建，等待你在 GitHub 上审查并合并。',
    };
    const created = await callAttemptTool(h, attempt1, 'notifyOwner', notifyArgs);
    expect(created.body, JSON.stringify(created.body)).toMatchObject({ ok: true, result: { id: 'mr:owner/repo#22', status: 'open' } });
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(1);

    await releaseScript(h, projectId, 1);
    await waitFor(h.service, projectId, (s) => s.agents[agentId]?.status === 'passed');

    const detail = await h.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/agents/${agentId}`,
    });
    const revision = (detail.json() as { state: { revision: number } }).state.revision;
    const retryRes = await h.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/agents/${agentId}/retry`,
      headers: header(revision),
      payload: {},
    });
    expect(retryRes.statusCode, retryRes.body).toBe(200);

    // Round advanced → the previous round's open request is closed (round_end).
    await waitFor(h.service, projectId, (s) => s.agents[agentId]?.round === 2);
    const closedSnapshot = h.service.getProjectSnapshot(projectId);
    expect(closedSnapshot.ownerRequests[agentId]).toHaveLength(1);
    expect(closedSnapshot.ownerRequests[agentId]![0]).toMatchObject({
      status: 'closed',
      resolved_by: 'round_end',
    });
    expect(
      closedSnapshot.inbox.items.some((item) => item.id === `${projectId}:${agentId}:action:mr:owner/repo#22`),
    ).toBe(false);
    const closedEventsRes = await h.app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events`,
    });
    const closedEvent = (
      closedEventsRes.json().events as Array<{
        type: string;
        agentId?: string;
        data?: Record<string, unknown>;
      }>
    ).find((event) => event.type === 'agent.owner_request.closed');
    expect(closedEvent).toBeDefined();
    expect(closedEvent?.agentId).toBe(agentId);
    expect(closedEvent?.data).toMatchObject({
      request_id: 'mr:owner/repo#22',
      resolved_by: 'round_end',
    });
    await h.service.runNotificationEvaluationNow();
    const afterClose = await deliveries(h.app);
    expect(
      afterClose.deliveries.find((item) => item.itemId === `${projectId}:${agentId}:action:mr:owner/repo#22`)
        ?.status,
    ).toBe('resolved');
    expect(h.fake.sent).toHaveLength(1);

    // Re-requesting the same id in the new round stays idempotent: no reopen and no new notification.
    const attempt2 = await activeAttempt(h, projectId, agentId, 2);
    const again = await callAttemptTool(h, attempt2, 'notifyOwner', notifyArgs);
    expect(again.body).toMatchObject({ ok: true, result: { id: 'mr:owner/repo#22', status: 'closed' } });
    expect(h.service.getProjectSnapshot(projectId).ownerRequests[agentId]).toHaveLength(1);
    expect(h.service.getProjectSnapshot(projectId).ownerRequests[agentId]![0]!.status).toBe('closed');
    await h.service.runNotificationEvaluationNow();
    expect(h.fake.sent).toHaveLength(1);

    await releaseScript(h, projectId, 2);
    await waitFor(h.service, projectId, (s) => s.agents[agentId]?.status === 'passed');
  });

  it('CR-5: rejects an owner request id that another agent of the project already owns', async () => {
    const h = await setup();
    const { app, service } = h;
    const agentA = 'script-owner-a';
    const agentB = 'script-owner-b';
    const waitOnlyScript = [
      "import { promises as fs } from 'node:fs';",
      'export default async function (ctx) {',
      "  const flag = ctx.workspaceDir + '/artifacts/continue-' + ctx.env.BROOK_AGENT_ID + '-' + ctx.round + '.flag';",
      '  const deadline = Date.now() + 15000;',
      '  while (Date.now() < deadline) {',
      '    try {',
      '      await fs.access(flag);',
      '      return;',
      '    } catch {}',
      '    await new Promise((resolve) => setTimeout(resolve, 20));',
      '  }',
      "  throw new Error('timed out waiting for test continue flag');",
      '}',
    ].join('\n');
    for (const id of [agentA, agentB]) {
      const agentRes = await app.inject({
        method: 'POST',
        url: '/api/agents',
        payload: {
          agent: {
            schema: 'agent/v1',
            id,
            name: id,
            revision: 1,
            pass_method: 'ai_ready',
            inputs: [],
            outputs: [],
            script: { language: 'typescript', source: waitOnlyScript, timeout_seconds: 30 },
          },
        },
      });
      expect(agentRes.statusCode, agentRes.body).toBe(200);
    }
    const workflowId = 'owner-action-cross-agent';
    const workflowRes = await app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        workflow: {
          schema: 'workflow-definition/v2',
          id: workflowId,
          name: 'Cross Agent Owner Request',
          revision: 1,
          agents: [agentA, agentB],
          edges: [],
          coordinator: {
            agent: 'fake',
            prompt: 'Diagnose the failed agent and either retry one agent or take no action.',
            timeout_seconds: 30,
            budget: { max_calls: 3 },
          },
        },
      },
    });
    expect(workflowRes.statusCode, workflowRes.body).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Cross Agent Project', workflowId },
    });
    expect(created.statusCode, created.body).toBe(200);
    const projectId = (created.json() as ProjectSnapshot).project.id;
    const snapshot = service.getProjectSnapshot(projectId);
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    expect(startRes.statusCode, startRes.body).toBe(200);

    // Only one attempt runs at a time in this test: agent A records the id,
    // then passes; agent B tries to reuse it.
    const attemptA = await activeAttempt(h, projectId, agentA, 1);
    const notifyArgs = {
      id: 'mr:owner/shared#1',
      title: 'MR #1 等待你审查合并',
      message: 'MR #1 已创建。',
    };
    const first = await callAttemptTool(h, attemptA, 'notifyOwner', notifyArgs);
    expect(first.body).toMatchObject({
      ok: true,
      result: { id: 'mr:owner/shared#1', agent_id: agentA },
    });
    const release = async (agentId: string) => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/files`,
        payload: { path: `artifacts/continue-${agentId}-1.flag`, content: 'go' },
      });
      expect(res.statusCode, res.body).toBe(200);
    };
    await release(agentA);
    await waitFor(service, projectId, (s) => s.agents[agentA]?.status === 'passed');

    const attemptB = await activeAttempt(h, projectId, agentB, 1);
    const second = await callAttemptTool(h, attemptB, 'notifyOwner', notifyArgs);
    expect(second.statusCode).toBe(200);
    expect(second.body).toMatchObject({
      ok: false,
      error: { code: 'invalid_owner_request' },
    });
    const after = service.getProjectSnapshot(projectId);
    expect(after.ownerRequests[agentA]).toHaveLength(1);
    expect(after.ownerRequests[agentB] ?? []).toHaveLength(0);

    await release(agentB);
    await waitFor(service, projectId, (s) => s.agents[agentB]?.status === 'passed');
  });
});
