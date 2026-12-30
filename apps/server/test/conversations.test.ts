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
import { AGENT_PROTOCOL_VERSION } from '@brook/agent-runtime';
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
  const { service, conversations } = await createService({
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

  it('saves DSH conversation writable roots and rejects invalid ones', async () => {
    const { app, appDataDir } = await setup();
    const allowed = path.join(appDataDir, 'allowed-extra');
    await fs.mkdir(allowed, { recursive: true });
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [{ id: 'dsh', conversationWritableRoots: [allowed] }],
        profiles: [],
      },
    });
    expect(saved.statusCode).toBe(200);
    const settings = saved.json() as {
      runtimes: Array<{ id: string; options: Record<string, unknown> }>;
    };
    const dsh = settings.runtimes.find((runtime) => runtime.id === 'dsh');
    expect(dsh?.options.conversationWritableRoots).toEqual([realpathSync(allowed)]);

    const relative = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [{ id: 'dsh', conversationWritableRoots: ['relative/path'] }],
        profiles: [],
      },
    });
    expect(relative.statusCode).toBe(400);
    const missing = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [
          { id: 'dsh', conversationWritableRoots: [path.join(appDataDir, 'does-not-exist')] },
        ],
        profiles: [],
      },
    });
    expect(missing.statusCode).toBe(400);
  });

  it('saves node writable roots with descriptions and rejects invalid ones', async () => {
    const { app, service, appDataDir } = await setup();
    const allowed = path.join(appDataDir, 'repo');
    await fs.mkdir(allowed, { recursive: true });
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [],
        profiles: [],
        nodeWritableRoots: [{ path: allowed, desc: 'Payments repo' }],
      },
    });
    expect(saved.statusCode).toBe(200);
    const settings = saved.json() as {
      nodeWritableRoots: Array<{ path: string; desc: string }>;
    };
    const expected = { path: realpathSync(allowed), desc: 'Payments repo' };
    expect(settings.nodeWritableRoots).toEqual([expected]);
    expect(service.getConfig().nodeWritableRoots).toEqual([expected]);
    expect(await readFile(path.join(appDataDir, 'config.yaml'), 'utf8')).toContain(
      realpathSync(allowed),
    );

    const relative = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [],
        profiles: [],
        nodeWritableRoots: [{ path: 'relative/path', desc: '' }],
      },
    });
    expect(relative.statusCode).toBe(400);

    const missing = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [],
        profiles: [],
        nodeWritableRoots: [{ path: path.join(appDataDir, 'does-not-exist'), desc: '' }],
      },
    });
    expect(missing.statusCode).toBe(400);

    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: { runtimes: [], profiles: [], nodeWritableRoots: [] },
    });
    expect(cleared.statusCode).toBe(200);
    expect(
      (cleared.json() as { nodeWritableRoots: Array<{ path: string; desc: string }> })
        .nodeWritableRoots,
    ).toEqual([]);
    expect(service.getConfig().nodeWritableRoots).toEqual([]);
  });

  it('covers Node, Workflow and Blueprint CRUD through the generic library tools', async () => {
    const { conversations } = await setup();
    const createdNode = (await conversations.executeTool('brook_create', {
      kind: 'nodes',
      value: {
        schema: 'node/v1',
        name: 'Agent Created Node',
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
    expect(createdNode.id).toBe('agent-created-node');
    expect(createdNode.revision).toBe(1);
    expect(createdNode.outputs).toEqual([
      { path: 'artifacts/agent.md', description: 'Agent draft' },
    ]);

    const validated = (await conversations.executeTool('brook_validate', {
      kind: 'nodes',
      value: createdNode,
    })) as { valid: boolean };
    expect(validated.valid).toBe(true);

    const updatedNode = (await conversations.executeTool('brook_update', {
      kind: 'nodes',
      id: createdNode.id,
      revision: createdNode.revision,
      value: { ...createdNode, ai: { ...createdNode.ai, prompt: 'Updated prompt.' } },
    })) as { revision: number; ai: { prompt: string } };
    expect(updatedNode.revision).toBe(2);
    expect(updatedNode.ai.prompt).toBe('Updated prompt.');
    await expect(
      conversations.executeTool('brook_update', {
        kind: 'nodes',
        id: createdNode.id,
        revision: 1,
        value: updatedNode,
      }),
    ).rejects.toMatchObject({ code: 'revision_conflict' });

    const workflow = (await conversations.executeTool('brook_create', {
      kind: 'workflows',
      value: {
        schema: 'workflow-definition/v2',
        name: 'Agent Created Workflow',
        revision: 1,
        nodes: [createdNode.id],
        edges: [],
        coordinator: {
          agent: 'fake',
          prompt: 'Diagnose failures and decide whether to retry one node.',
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
      conversations.executeTool('brook_delete', { kind: 'nodes', id: createdNode.id, revision: 2 }),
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
});

function metadataListFor(response: { json: () => unknown }): ConversationSummary[] {
  return ((response.json() as { conversations: ConversationSummary[] }).conversations ?? []);
}
