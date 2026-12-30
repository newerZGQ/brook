import { promises as fs } from 'node:fs';
import { realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type {
  ConversationDetail,
  ConversationSummary,
  Skill,
} from '@brook/contracts';
import {
  AGENT_PROTOCOL_VERSION,
  type AgentRuntimeRegistry,
  type ConversationTurnRequest,
} from '@brook/agent-runtime';
import { loadAppConfig } from '@brook/core';
import { buildApp } from '../src/app.js';
import { createService } from '../src/bootstrap.js';
import type { ConversationManager } from '../src/conversations.js';
import type { ProductService } from '@brook/core';
import { SseHub } from '../src/sse.js';

interface Harness {
  app: FastifyInstance;
  service: ProductService;
  conversations: ConversationManager;
  runtimes: AgentRuntimeRegistry;
  appDataDir: string;
  close: () => Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined);
  }
});

async function setup(
  appDataDir?: string,
  configure?: (config: Awaited<ReturnType<typeof loadAppConfig>>) => void,
): Promise<Harness> {
  const dir = appDataDir ?? (await mkdtemp(path.join(os.tmpdir(), 'brook-conversation-test-')));
  if (!appDataDir) {
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
  }
  const config = await loadAppConfig(dir);
  configure?.(config);
  const hub = new SseHub();
  const { service, conversations, runtimes } = await createService({
    appDataDir: dir,
    config,
    hub,
    toolApiBase: 'http://127.0.0.1:1',
    log: () => undefined,
  });
  const { app } = await buildApp({ service, hub, conversations });
  const harness: Harness = {
    app,
    service,
    conversations,
    runtimes,
    appDataDir: dir,
    close: async () => {
      await conversations.shutdown().catch(() => undefined);
      await app.close();
      await service.shutdown();
    },
  };
  cleanups.push(harness.close);
  return harness;
}

async function createConversation(
  app: FastifyInstance,
  input: Record<string, unknown> = { runtime: 'fake', model: 'fake-chat' },
): Promise<ConversationDetail> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/conversations',
    payload: input,
  });
  expect(res.statusCode).toBe(200);
  return res.json() as ConversationDetail;
}

async function waitForDetail(
  app: FastifyInstance,
  id: string,
  predicate: (detail: ConversationDetail) => boolean,
  timeoutMs = 5000,
): Promise<ConversationDetail> {
  const deadline = Date.now() + timeoutMs;
  let detail: ConversationDetail | undefined;
  while (Date.now() < deadline) {
    const res = await app.inject({ method: 'GET', url: `/api/conversations/${id}` });
    expect(res.statusCode).toBe(200);
    detail = res.json() as ConversationDetail;
    if (predicate(detail)) return detail;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for conversation ${id}: ${JSON.stringify(detail?.messages ?? [])}`);
}

function authHeaders(token: string) {
  return {
    authorization: `Bearer ${token}`,
    'x-agent-protocol-version': String(AGENT_PROTOCOL_VERSION),
  };
}

describe('Agent conversations', () => {
  it('creates only lightweight conversation files and runs a fake turn', async () => {
    const { app, appDataDir } = await setup();
    const conversation = await createConversation(app);

    const dir = path.join(appDataDir, 'conversations', conversation.id);
    expect(await readFile(path.join(dir, 'conversation.yaml'), 'utf8')).toContain('runtime: fake');
    expect(conversation.messages).toEqual([]);
    expect(conversation.running).toBe(false);

    const sendRes = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { text: 'Hello agent' },
    });
    expect(sendRes.statusCode).toBe(202);
    expect((sendRes.json() as { turnId: string }).turnId).toMatch(/^turn-[a-f0-9]+$/);

    const detail = await waitForDetail(
      app,
      conversation.id,
      (current) => !current.running && current.messages.length === 2,
    );
    expect(detail.messages[0]).toMatchObject({ role: 'user', text: 'Hello agent' });
    expect(detail.messages[1].role).toBe('assistant');
    expect(detail.messages[1].text).toContain('Simulated reply to: Hello agent');
    expect(detail.unanswered).toBe(false);
    expect(detail.error).toBeUndefined();

    const meta = await readFile(path.join(dir, 'conversation.yaml'), 'utf8');
    expect(meta).toMatch(/session_ref:.*fake-chat:/);
    const entries = await fs.readdir(dir);
    expect(entries).toContain('conversation.yaml');
    expect(entries).toContain('messages.jsonl');
    expect(entries).not.toContain('turns');
    expect(entries).not.toContain('events');
    expect(metadataListFor(await app.inject({ url: '/api/conversations' }))).toHaveLength(1);
  });

  it('keeps conversations isolated and rejects a second concurrent turn', async () => {
    const { app } = await setup(undefined, (config) => {
      const fake = config.agentRuntimes.fake;
      if (fake) fake.options = { ...fake.options, delayMs: 1000 };
    });
    const first = await createConversation(app);
    const second = await createConversation(app);
    expect(first.id).not.toBe(second.id);

    const sendRes = await app.inject({
      method: 'POST',
      url: `/api/conversations/${first.id}/messages`,
      payload: { text: 'First thread' },
    });
    expect(sendRes.statusCode).toBe(202);
    const whileRunning = (
      await app.inject({ method: 'GET', url: `/api/conversations/${first.id}` })
    ).json() as ConversationDetail;
    expect(whileRunning.running).toBe(true);

    const busy = await app.inject({
      method: 'POST',
      url: `/api/conversations/${first.id}/messages`,
      payload: { text: 'Second message while busy' },
    });
    expect(busy.statusCode).toBe(409);

    const other = await waitForDetail(
      app,
      second.id,
      (current) => current.messages.length === 0 && !current.running,
    );
    expect(other.messages).toEqual([]);

    const finished = await waitForDetail(
      app,
      first.id,
      (current) => !current.running && current.messages.length === 2,
    );
    expect(finished.messages[0].text).toBe('First thread');
  });

  it('cancels a running turn without persisting a fake assistant message', async () => {
    const { app } = await setup(undefined, (config) => {
      const fake = config.agentRuntimes.fake;
      if (fake) fake.options = { ...fake.options, delayMs: 10_000 };
    });
    const conversation = await createConversation(app);
    await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { text: 'Please wait' },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/cancel`,
      payload: {},
    });
    expect(cancelRes.statusCode).toBe(200);
    expect((cancelRes.json() as { cancelled: boolean }).cancelled).toBe(true);

    const detail = await waitForDetail(app, conversation.id, (current) => !current.running);
    expect(detail.messages).toHaveLength(1);
    expect(detail.error?.code).toBe('cancelled');
    expect(detail.unanswered).toBe(true);
  });

  it('reloads conversations from disk after a server restart', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'brook-conversation-restart-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const first = await setup(root);
    const conversation = await createConversation(first.app);
    await first.app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { text: 'Persist me' },
    });
    await waitForDetail(
      first.app,
      conversation.id,
      (current) => !current.running && current.messages.length === 2,
    );
    const before = await readFile(
      path.join(root, 'conversations', conversation.id, 'conversation.yaml'),
      'utf8',
    );
    await first.close();

    const second = await setup(root);
    const list = (
      await second.app.inject({ method: 'GET', url: '/api/conversations' })
    ).json() as { conversations: ConversationSummary[] };
    expect(list.conversations).toHaveLength(1);
    expect(list.conversations[0].title).toBe('Persist me');
    expect(list.conversations[0].message_count).toBe(2);

    const reloaded = (
      await second.app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(reloaded.messages.map((message) => message.text)).toEqual([
      'Persist me',
      'Simulated reply to: Persist me',
    ]);
    await second.app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { text: 'Continue after restart' },
    });
    const continued = await waitForDetail(
      second.app,
      conversation.id,
      (current) => !current.running && current.messages.length === 4,
    );
    expect(continued.messages[2].text).toBe('Continue after restart');
    expect(continued.messages[3].role).toBe('assistant');
    const after = await readFile(
      path.join(root, 'conversations', conversation.id, 'conversation.yaml'),
      'utf8',
    );
    expect(after).toMatch(/session_ref:.*fake-chat:/);
    expect(before).toMatch(/session_ref:.*fake-chat:/);
  });

  it('saves Context paths with descriptions and rejects invalid ones', async () => {
    const { app, service, appDataDir } = await setup();
    const allowed = path.join(appDataDir, 'repo');
    await fs.mkdir(allowed, { recursive: true });
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/context',
      payload: {
        paths: [{ path: allowed, access: 'write', desc: 'Payments repo' }],
      },
    });
    expect(saved.statusCode).toBe(200);
    const settings = saved.json() as {
      paths: Array<{ path: string; desc: string; access: string }>;
    };
    const expected = { path: realpathSync(allowed), desc: 'Payments repo', access: 'write' };
    expect(settings.paths).toEqual([expected]);
    expect(service.getConfig().context.paths).toEqual([expected]);
    expect(await readFile(path.join(appDataDir, 'config.yaml'), 'utf8')).toContain(
      realpathSync(allowed),
    );

    const relative = await app.inject({
      method: 'PUT',
      url: '/api/context',
      payload: { paths: [{ path: 'relative/path', access: 'write', desc: '' }] },
    });
    expect(relative.statusCode).toBe(400);

    const missing = await app.inject({
      method: 'PUT',
      url: '/api/context',
      payload: {
        paths: [{ path: path.join(appDataDir, 'does-not-exist'), access: 'write', desc: '' }],
      },
    });
    expect(missing.statusCode).toBe(400);

    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/context',
      payload: { paths: [] },
    });
    expect(cleared.statusCode).toBe(200);
    expect(
      (cleared.json() as { paths: Array<{ path: string; desc: string }> }).paths,
    ).toEqual([]);
    expect(service.getConfig().context.paths).toEqual([]);
  });

  it('passes shared Context paths to conversation turns', async () => {
    const allowed = path.join(
      await mkdtemp(path.join(os.tmpdir(), 'brook-context-conversation-test-')),
      'repo',
    );
    cleanups.push(() => rm(path.dirname(allowed), { recursive: true, force: true }));
    await fs.mkdir(allowed, { recursive: true });
    const { app, runtimes, appDataDir } = await setup(undefined, (config) => {
      config.context.paths = [{ path: allowed, desc: 'Repo', access: 'write' }];
      config.context.prompt = 'Continuously improve the requirements and features of the repository.';
    });
    const runtime = runtimes.get('fake');
    if (!runtime?.startConversationTurn) throw new Error('fake conversation runtime missing');
    const startConversationTurn = runtime.startConversationTurn.bind(runtime);
    const seen: ConversationTurnRequest[] = [];
    runtimes.set('fake', Object.assign(Object.create(runtime), {
      startConversationTurn: async (request, host) => {
        seen.push(request);
        return startConversationTurn(request, host);
      },
    }));
    const conversation = await createConversation(app);
    await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { text: 'Check the shared paths' },
    });
    await waitForDetail(
      app,
      conversation.id,
      (current) => !current.running && current.messages.length === 2,
    );
    expect(seen.at(-1)?.contextPaths).toEqual([
      { path: allowed, desc: 'Repo', access: 'write' },
    ]);
    const systemPrompt = seen.at(-1)?.systemPrompt ?? '';
    expect(systemPrompt).toContain('## Context prompt (session scope)');
    expect(systemPrompt).toContain(
      'Continuously improve the requirements and features of the repository.',
    );
    expect(systemPrompt).toContain('## Core functions');
    expect(systemPrompt).toContain('Maintain Brook assets');
    expect(systemPrompt).toContain('Recommend or assemble a workflow');
    expect(systemPrompt).toContain('### Recommend a suitable workflow proactively');
    expect(systemPrompt).toContain('Proactively name the best fit');
    expect(systemPrompt).toContain(
      'wait for the owner\'s confirmation before creating or starting it',
    );
    expect(systemPrompt).toContain(
      'check the library for an existing Workflow or Blueprint',
    );
    expect(systemPrompt).toContain('For each candidate Agent');
    expect(systemPrompt).toContain('For each candidate Skill');
    expect(systemPrompt).toContain('## Operating rules');
    expect(seen.at(-1)?.systemPrompt).toContain(
      `Brook's application data directory is ${appDataDir}.`,
    );
  });

  it('exposes runtimes, profiles, workers, and Context env names in brook_overview', async () => {
    const { conversations } = await setup(undefined, (config) => {
      config.environment = { ...config.environment, OVERVIEW_TOKEN: 'do-not-leak-this-value' };
      config.agentProfiles = {
        ...config.agentProfiles,
        overviewProfile: {
          runtime: 'fake',
          options: { model: 'fake-model', provider: 'fake-provider' },
        },
      };
    });
    const overview = (await conversations.executeTool('brook_overview', {})) as {
      contextEnv: string[];
      runtimeDetails: Array<{ id: string; adapter: string; registered: boolean }>;
      agentProfiles: Array<{
        id: string;
        runtime: string;
        modelRoute: Record<string, unknown>;
      }>;
      workers: Array<{ name: string }>;
      workerPresets: string[];
    };
    expect(overview.contextEnv).toContain('OVERVIEW_TOKEN');
    expect(JSON.stringify(overview)).not.toContain('do-not-leak-this-value');
    expect(overview.runtimeDetails).toContainEqual(
      expect.objectContaining({ id: 'fake', adapter: 'builtin:fake', registered: true }),
    );
    expect(overview.agentProfiles).toContainEqual(
      expect.objectContaining({
        id: 'overviewProfile',
        runtime: 'fake',
        modelRoute: { model: 'fake-model', provider: 'fake-provider' },
      }),
    );
    expect(overview.workers).toContainEqual(expect.objectContaining({ name: 'local' }));
    expect(Array.isArray(overview.workerPresets)).toBe(true);
  });

  it('covers Agent, Workflow and Blueprint CRUD through the generic library tools', async () => {
    const { conversations } = await setup();
    const createdAgent = (await conversations.executeTool('brook_create', {
      kind: 'agents',
      value: {
        schema: 'agent/v1',
        name: 'Agent Created Agent',
        pass_method: 'ai_ready',
        inputs: [],
        outputs: [{ path: 'artifacts/agent.md', description: 'Agent draft' }],
        ai: { agent: 'fake', prompt: 'Draft it to artifacts/agent.md.', skills: [] },
      },
    })) as {
      id: string;
      revision: number;
      ai: { prompt: string };
      outputs: Array<{ path: string; description: string }>;
    };
    expect(createdAgent.id).toBe('agent-created-agent');
    expect(createdAgent.revision).toBe(1);
    expect(createdAgent.outputs).toEqual([
      { path: 'artifacts/agent.md', description: 'Agent draft' },
    ]);

    const validated = (await conversations.executeTool('brook_validate', {
      kind: 'agents',
      value: createdAgent,
    })) as { valid: boolean };
    expect(validated.valid).toBe(true);

    const updatedAgent = (await conversations.executeTool('brook_update', {
      kind: 'agents',
      id: createdAgent.id,
      revision: createdAgent.revision,
      value: { ...createdAgent, ai: { ...createdAgent.ai, prompt: 'Updated prompt.' } },
    })) as { revision: number; ai: { prompt: string } };
    expect(updatedAgent.revision).toBe(2);
    expect(updatedAgent.ai.prompt).toBe('Updated prompt.');
    await expect(
      conversations.executeTool('brook_update', {
        kind: 'agents',
        id: createdAgent.id,
        revision: 1,
        value: updatedAgent,
      }),
    ).rejects.toMatchObject({ code: 'revision_conflict' });

    const workflow = (await conversations.executeTool('brook_create', {
      kind: 'workflows',
      value: {
        schema: 'workflow-definition/v2',
        name: 'Agent Created Workflow',
        revision: 1,
        agents: [createdAgent.id],
        edges: [],
        coordinator: {
          agent: 'fake',
          prompt: 'Diagnose failures and decide whether to retry one agent.',
          timeout_seconds: 30,
          budget: { max_calls: 3 },
        },
      },
    })) as { id: string; revision: number };
    expect(workflow.id).toBe('agent-created-workflow');
    const workflowDetail = (await conversations.executeTool('brook_get', {
      kind: 'workflows',
      id: workflow.id,
    })) as { workflow: Record<string, unknown> };
    const updatedWorkflow = (await conversations.executeTool('brook_update', {
      kind: 'workflows',
      id: workflow.id,
      revision: workflow.revision,
      value: { ...workflowDetail.workflow, name: 'Agent Workflow Edited' },
    })) as { revision: number; name: string };
    expect(updatedWorkflow.name).toBe('Agent Workflow Edited');
    expect(updatedWorkflow.revision).toBe(2);

    const blueprint = (await conversations.executeTool('brook_create', {
      kind: 'blueprints',
      value: {
        schema: 'blueprint/v2',
        name: 'Agent Created Blueprint',
        revision: 1,
        segments: [{ key: 'main', workflow_id: workflow.id }],
        handoffs: [],
      },
    })) as { id: string; revision: number };
    expect(blueprint.id).toBe('agent-created-blueprint');
    const blueprintDetail = (await conversations.executeTool('brook_get', {
      kind: 'blueprints',
      id: blueprint.id,
    })) as { blueprint: Record<string, unknown> };
    const updatedBlueprint = (await conversations.executeTool('brook_update', {
      kind: 'blueprints',
      id: blueprint.id,
      revision: blueprint.revision,
      value: { ...blueprintDetail.blueprint, name: 'Agent Blueprint Edited' },
    })) as { revision: number; name: string };
    expect(updatedBlueprint.name).toBe('Agent Blueprint Edited');
    expect(updatedBlueprint.revision).toBe(2);

    await expect(
      conversations.executeTool('brook_delete', { kind: 'agents', id: createdAgent.id, revision: 2 }),
    ).rejects.toMatchObject({ code: 'business_precondition' });
  });

  it('exposes Brook tools through the turn-scoped internal API', async () => {
    const { app, conversations, service } = await setup(undefined, (config) => {
      const fake = config.agentRuntimes.fake;
      if (fake) fake.options = { ...fake.options, delayMs: 30_000 };
    });
    const conversation = await createConversation(app);
    await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { text: 'Work with tools' },
    });
    const credentials = conversations.activeTurnCredentials(conversation.id);
    expect(credentials).toBeTruthy();

    const headers = authHeaders(credentials!.token);
    const toolsRes = await app.inject({
      method: 'GET',
      url: `/internal/conversations/${conversation.id}/tools`,
      headers,
    });
    expect(toolsRes.statusCode).toBe(200);
    expect((toolsRes.json() as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name)).toContain(
      'brook_update',
    );
    const denied = await app.inject({
      method: 'GET',
      url: `/internal/conversations/${conversation.id}/tools`,
      headers: authHeaders('wrong-token'),
    });
    expect(denied.statusCode).toBe(403);

    const call = async (tool: string, args: Record<string, unknown>, turnId = credentials!.turnId) =>
      app.inject({
        method: 'POST',
        url: `/internal/conversations/${conversation.id}/tool`,
        headers,
        payload: { turnId, tool, args },
      });
    const wrongTurn = await call('brook_overview', {}, 'turn-wrong');
    expect(wrongTurn.statusCode).toBe(403);

    const createdSkillRes = await app.inject({
      method: 'POST',
      url: '/api/skills',
      payload: {
        skill: {
          schema: 'skill/v1',
          name: 'Agent Tool Test Skill',
          instructions: 'Original instruction.',
        },
      },
    });
    expect(createdSkillRes.statusCode).toBe(200);
    const skill = createdSkillRes.json() as Skill;
    const getResult = await call('brook_get', { kind: 'skills', id: skill.id });
    expect(getResult.statusCode).toBe(200);
    expect((getResult.json() as { ok: boolean; result: Skill }).ok).toBe(true);
    expect((getResult.json() as { result: Skill }).result.instructions).toBe('Original instruction.');

    const updateResult = await call('brook_update', {
      kind: 'skills',
      id: skill.id,
      revision: skill.revision,
      value: {
        ...skill,
        name: 'Agent Tool Test Skill Edited',
        instructions: 'Updated instruction.',
      },
    });
    expect(updateResult.statusCode).toBe(200);
    expect((updateResult.json() as { ok: boolean }).ok).toBe(true);
    const updatedSkill = (
      await app.inject({ method: 'GET', url: `/api/skills/${skill.id}` })
    ).json() as Skill;
    expect(updatedSkill.revision).toBe(skill.revision + 1);
    expect(updatedSkill.instructions).toBe('Updated instruction.');

    const overview = await call('brook_overview', {});
    expect((overview.json() as { ok: boolean; result: { counts: { skills: number } } }).result.counts.skills).toBeGreaterThanOrEqual(1);

    const projectResult = await call('brook_create_project', {
      name: 'Agent-created project',
      workflowId: 'requirements-development',
    });
    expect((projectResult.json() as { ok: boolean }).ok).toBe(true);
    const project = (projectResult.json() as { result: { project: { id: string; revision: number } } }).result.project;
    const startResult = await call('brook_project_action', {
      projectId: project.id,
      action: 'start',
      revision: project.revision,
    });
    expect((startResult.json() as { ok: boolean }).ok).toBe(true);

    const writeResult = await call('brook_file_write', {
      projectId: project.id,
      path: 'notes/agent.md',
      content: 'written by the agent tool',
    });
    expect((writeResult.json() as { ok: boolean }).ok).toBe(true);
    const fileRead = await call('brook_file_read', { projectId: project.id, path: 'notes/agent.md' });
    expect((fileRead.json() as { result: { content: string } }).result.content).toBe(
      'written by the agent tool',
    );

    await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/cancel`,
      payload: {},
    });
    await waitForDetail(app, conversation.id, (current) => !current.running);
    expect(service.getProjectSnapshot(project.id).project.name).toBe('Agent-created project');
  });

  it('rejects unknown or non-conversation runtimes', async () => {
    const { app } = await setup();
    const missing = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: { runtime: 'does-not-exist' },
    });
    expect(missing.statusCode).toBe(400);
    const script = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: { runtime: 'script' },
    });
    expect(script.statusCode).toBe(400);
  });

  it('starts new conversations with the Assistant defaults saved in Settings', async () => {
    const { app, service, appDataDir } = await setup();
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/assistant-settings',
      payload: {
        runtime: 'fake',
        model: 'fake-chat',
        provider: 'deepseek-official',
        reasoningEffort: 'high',
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      runtime: 'fake',
      model: 'fake-chat',
      provider: 'deepseek-official',
      reasoningEffort: 'high',
    });
    expect(service.getConfig().assistant.model).toBe('fake-chat');
    expect(await readFile(path.join(appDataDir, 'config.yaml'), 'utf8')).toContain(
      'fake-chat',
    );

    const created = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: {},
    });
    expect(created.statusCode).toBe(200);
    const conversation = created.json() as ConversationDetail;
    expect(conversation.runtime).toBe('fake');
    expect(conversation.model).toBe('fake-chat');
    expect(conversation.provider).toBe('deepseek-official');
    expect(conversation.reasoning_effort).toBe('high');
    expect(
      await readFile(path.join(appDataDir, 'conversations', conversation.id, 'conversation.yaml'), 'utf8'),
    ).toContain('model: fake-chat');
  });

  it('falls back to the first available conversation runtime when Settings leaves it blank', async () => {
    const { app } = await setup(undefined, (config) => {
      config.agentRuntimes = { 'fake-chat': { adapter: 'builtin:fake', options: {} } };
    });
    const created = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: {},
    });
    expect(created.statusCode).toBe(200);
    const conversation = created.json() as ConversationDetail;
    expect(conversation.runtime).toBe('fake-chat');
    expect(conversation.model).toBeUndefined();
  });

  it('does not apply the configured model to a conversation on another runtime', async () => {
    const { app } = await setup(undefined, (config) => {
      config.agentRuntimes['fake-2'] = { adapter: 'builtin:fake', options: {} };
    });
    await app.inject({
      method: 'PUT',
      url: '/api/assistant-settings',
      payload: { runtime: 'fake', model: 'fake-chat' },
    });
    const created = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: { runtime: 'fake-2' },
    });
    expect(created.statusCode).toBe(200);
    const conversation = created.json() as ConversationDetail;
    expect(conversation.runtime).toBe('fake-2');
    expect(conversation.model).toBeUndefined();
  });

  it('reports a missing runtime when Settings has no Assistant runtime', async () => {
    const { app } = await setup(undefined, (config) => {
      config.agentRuntimes = {};
    });
    const created = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: {},
    });
    expect(created.statusCode).toBe(400);
    expect(created.json().error.message).toMatch(/runtime/i);
  });
});

function metadataListFor(response: { json: () => unknown }): ConversationSummary[] {
  return ((response.json() as { conversations: ConversationSummary[] }).conversations ?? []);
}
