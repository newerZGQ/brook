import { promises as fs } from 'node:fs';
import { realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import type { ProductService, ProjectSnapshot } from '@brook/core';
import { SseHub } from '../src/sse.js';

interface Harness {
  app: FastifyInstance;
  service: ProductService;
  conversations: ConversationManager;
  hub: SseHub;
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
    hub,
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
    expect(systemPrompt).toContain('### Change code only through a workflow');
    expect(systemPrompt).toContain('quick-change');
    expect(systemPrompt).toContain('inputs/change-request.md');
    expect(systemPrompt).toContain('do not switch or create branches');
    expect(systemPrompt).toContain('do not create Git worktrees');
    expect(systemPrompt).toContain('do not run git commit, push, rebase');
    expect(systemPrompt).toContain('Never fix it yourself in the conversation');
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
    expect(systemPrompt).toContain('Operating a project from this conversation');
    expect(systemPrompt).toContain('## Reporting times');
    expect(systemPrompt).toContain("Report dates and times in the host's local timezone");
    expect(systemPrompt).toContain('You may NOT delete a project');
    expect(systemPrompt).toContain('## Trigger tools in this conversation');
    expect(systemPrompt).toContain('brook_trigger_list');
    expect(systemPrompt).toContain('brook_trigger_delete');
    // The Trigger section states the server-side confirmation gate for
    // brook_trigger_delete and still asks the owner before deleting or pausing.
    expect(systemPrompt).toContain('needs_confirmation: true');
    expect(systemPrompt).toContain(
      'brook_trigger_delete never applies without the owner’s confirmation',
    );
    expect(systemPrompt).toContain(
      'ask the owner in the conversation before deleting or pausing a Trigger',
    );
    expect(systemPrompt).not.toContain('no extra confirmation mechanism');
    // Temporary workflow variant guidance (FR-7 / AC-29): the seven criteria.
    expect(systemPrompt).toContain('### Temporary workflow variant vs. save as a new workflow');
    expect(systemPrompt).toContain('save it as a new workflow');
    expect(systemPrompt).toContain('Use a temporary variant');
    expect(systemPrompt).toContain('use a temporary variant first');
    expect(systemPrompt).toContain('If you are not sure, ask the owner once');
    expect(systemPrompt).toContain('give your default recommendation');
    expect(systemPrompt).toContain('confirmGateChange: true');
    expect(systemPrompt).toContain('Never loosen a gate silently');
    expect(systemPrompt).toContain(
      'your reply must state what changed relative to the base workflow',
    );
    expect(systemPrompt).toContain('brook_save_variant_as_workflow');
    expect(seen.at(-1)?.systemPrompt).toContain(
      `Brook's workspace directory is ${appDataDir}.`,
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

    // FR-8: a conversation-scoped project must use the bound target.
    const bound = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'requirements-development' },
    });
    expect(bound.statusCode).toBe(200);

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


function sampleWorkflow(id: string, name: string) {
  return {
    schema: 'workflow-definition/v2',
    id,
    name,
    revision: 1,
    agents: ['requirement-intake'],
    edges: [],
    coordinator: {
      agent: 'fake',
      prompt: 'Diagnose failures.',
      timeout_seconds: 30,
      budget: { max_calls: 3 },
    },
  };
}

async function createWorkflow(
  conversations: ConversationManager,
  id: string,
  name: string,
): Promise<void> {
  await conversations.executeTool('brook_create', {
    kind: 'workflows',
    value: sampleWorkflow(id, name),
  });
}

async function readJsonl<T = Record<string, unknown>>(file: string): Promise<T[]> {
  const raw = await readFile(file, 'utf8').catch(() => '');
  return raw
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

describe('Conversation execution target (FR-3)', () => {
  it('binds a valid workflow and persists it in conversation.yaml (AC-3.1)', async () => {
    const { app, appDataDir } = await setup();
    const conversation = await createConversation(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'requirements-development' },
    });
    expect(res.statusCode).toBe(200);
    const detail = (
      await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(detail.target).toMatchObject({
      kind: 'workflow',
      id: 'requirements-development',
      name: 'Requirements Development',
    });
    expect(detail.target?.revision).toBeGreaterThan(0);
    const yaml = await readFile(
      path.join(appDataDir, 'conversations', conversation.id, 'conversation.yaml'),
      'utf8',
    );
    expect(yaml).toContain('target:');
    expect(yaml).toContain('requirements-development');
    const history = await readJsonl(
      path.join(appDataDir, 'conversations', conversation.id, 'target_history.jsonl'),
    );
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      from: null,
      to: { kind: 'workflow', id: 'requirements-development' },
      source: 'manual',
    });
  });

  it('rejects unknown ids, unknown kinds and leaves conversation.yaml unchanged (AC-3.2)', async () => {
    const { app, conversations, appDataDir } = await setup();
    await createWorkflow(conversations, 'existing-flow', 'Existing Flow');
    const conversation = await createConversation(app);
    const yamlPath = path.join(appDataDir, 'conversations', conversation.id, 'conversation.yaml');
    const before = await readFile(yamlPath, 'utf8');

    const unknownId = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'ghost' },
    });
    expect(unknownId.statusCode).toBe(400);
    expect((unknownId.json() as { error: { code: string } }).error.code).toBe('bad_request');

    const unknownKind = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'agent', id: 'existing-flow' },
    });
    expect(unknownKind.statusCode).toBe(400);

    const missingConversation = await app.inject({
      method: 'POST',
      url: '/api/conversations/conv-doesnotexist/target',
      payload: { kind: 'workflow', id: 'existing-flow' },
    });
    expect(missingConversation.statusCode).toBe(404);

    expect(await readFile(yamlPath, 'utf8')).toBe(before);
  });

  it('rejects a target whose validation.valid is false without changing the target (AC-3.3)', async () => {
    const { app, appDataDir } = await setup();
    await fs.writeFile(
      path.join(appDataDir, 'workflows', 'broken-flow.yaml'),
      [
        'schema: workflow-definition/v2',
        'id: broken-flow',
        'name: Broken Flow',
        'revision: 1',
        'agents:',
        '  - missing-agent',
        'edges: []',
        'coordinator:',
        '  agent: fake',
        '  prompt: Diagnose.',
        '  timeout_seconds: 30',
        '  budget:',
        '    max_calls: 3',
        '',
      ].join('\n'),
      'utf8',
    );
    const conversation = await createConversation(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'broken-flow' },
    });
    expect([400, 409]).toContain(res.statusCode);
    expect((res.json() as { error: { code: string } }).error.code).toBe('state_conflict');
    const detail = (
      await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(detail.target).toBeNull();
  });

  it('appends history on rebinding and skips duplicates (AC-3.4)', async () => {
    const { app, conversations, appDataDir } = await setup();
    await createWorkflow(conversations, 'flow-one', 'Flow One');
    await createWorkflow(conversations, 'flow-two', 'Flow Two');
    const conversation = await createConversation(app);
    const historyPath = path.join(
      appDataDir,
      'conversations',
      conversation.id,
      'target_history.jsonl',
    );
    await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'flow-one' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'flow-two' },
    });
    const detail = (
      await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(detail.target?.id).toBe('flow-two');
    let history = await readJsonl<{
      from: { id: string } | null;
      to: { id: string } | null;
      source: string;
    }>(historyPath);
    expect(history).toHaveLength(2);
    expect(history[1].from?.id).toBe('flow-one');
    expect(history[1].to?.id).toBe('flow-two');

    // Binding the same target again writes no history line.
    await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'flow-two' },
    });
    history = await readJsonl<{ from: { id: string } | null; to: { id: string } | null }>(
      historyPath,
    );
    expect(history).toHaveLength(2);
  });

  it('keeps the stored target readable after the target is deleted (AC-3.5)', async () => {
    const { app, conversations } = await setup();
    const created = (await conversations.executeTool('brook_create', {
      kind: 'workflows',
      value: sampleWorkflow('temp-flow', 'Temp Flow'),
    })) as { id: string; revision: number };
    const conversation = await createConversation(app);
    await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: created.id },
    });
    await conversations.executeTool('brook_delete', {
      kind: 'workflows',
      id: created.id,
      revision: created.revision,
    });
    const res = await app.inject({
      method: 'GET',
      url: `/api/conversations/${conversation.id}`,
    });
    expect(res.statusCode).toBe(200);
    const detail = res.json() as ConversationDetail;
    expect(detail.target).toMatchObject({ kind: 'workflow', id: 'temp-flow' });
  });

  it('returns target: null for legacy conversation files (AC-3.6)', async () => {
    const { app, appDataDir } = await setup();
    const conversation = await createConversation(app);
    const id = conversation.id;
    await fs.writeFile(
      path.join(appDataDir, 'conversations', id, 'conversation.yaml'),
      [
        'schema: agent-conversation/v1',
        `id: ${id}`,
        'runtime: fake',
        'model: fake-chat',
        'created_at: 2026-01-01T00:00:00.000Z',
        'updated_at: 2026-01-01T00:00:00.000Z',
        '',
      ].join('\n'),
      'utf8',
    );
    const list = (
      await app.inject({ method: 'GET', url: '/api/conversations' })
    ).json() as { conversations: ConversationSummary[] };
    expect(list.conversations[0].target).toBeNull();
    expect(list.conversations[0].projects).toEqual([]);
    const detail = (
      await app.inject({ method: 'GET', url: `/api/conversations/${id}` })
    ).json() as ConversationDetail;
    expect(detail.target).toBeNull();
    expect(detail.open_recommendation).toBeNull();
  });

  it('broadcasts conversation.changed after a binding change (AC-3.7)', async () => {
    const { app, hub } = await setup();
    const conversation = await createConversation(app);
    const broadcast = vi.spyOn(hub, 'broadcast');
    const res = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'requirements-development' },
    });
    expect(res.statusCode).toBe(200);
    expect(broadcast.mock.calls.some(([event]) =>
      event.type === 'conversation.changed' &&
      'conversationId' in event &&
      event.conversationId === conversation.id,
    )).toBe(true);
  });

  it('restores the target from disk after a restart (AC-3.8)', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'brook-target-restart-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const first = await setup(root);
    const conversation = await createConversation(first.app);
    await first.app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'requirements-development' },
    });
    await first.close();
    const second = await setup(root);
    const detail = (
      await second.app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(detail.target).toMatchObject({
      kind: 'workflow',
      id: 'requirements-development',
    });
  });

  it('clears a binding and records it in history (DELETE target)', async () => {
    const { app, appDataDir } = await setup();
    const conversation = await createConversation(app);
    await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'requirements-development' },
    });
    const cleared = await app.inject({
      method: 'DELETE',
      url: `/api/conversations/${conversation.id}/target`,
      payload: {},
    });
    expect(cleared.statusCode).toBe(200);
    expect((cleared.json() as ConversationDetail).target).toBeNull();
    const history = await readJsonl(
      path.join(appDataDir, 'conversations', conversation.id, 'target_history.jsonl'),
    );
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({ to: null });
  });

  it('serializes concurrent bindings without corrupting state', async () => {
    const { app, conversations } = await setup();
    await createWorkflow(conversations, 'flow-a', 'Flow A');
    await createWorkflow(conversations, 'flow-b', 'Flow B');
    const conversation = await createConversation(app);
    const results = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/conversations/${conversation.id}/target`,
        payload: { kind: 'workflow', id: 'flow-a' },
      }),
      app.inject({
        method: 'POST',
        url: `/api/conversations/${conversation.id}/target`,
        payload: { kind: 'workflow', id: 'flow-b' },
      }),
    ]);
    for (const res of results) expect(res.statusCode).toBe(200);
    const detail = (
      await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(['flow-a', 'flow-b']).toContain(detail.target?.id);
  });
});

describe('Conversation recommendations (FR-6)', () => {
  it('stores an open recommendation filled from the library (AC-6.1)', async () => {
    const { app, conversations, appDataDir } = await setup();
    const conversation = await createConversation(app);
    const candidates = (await conversations.executeTool(
      'brook_workflow_candidates',
      {},
      { conversationId: conversation.id },
    )) as { candidates: Array<{ kind: string; id: string; name: string; revision: number }> };
    const target = candidates.candidates.find((item) => item.id === 'requirements-development')!;
    const result = (await conversations.executeTool(
      'brook_recommend_workflow',
      {
        candidates: [
          { kind: 'workflow', id: 'requirements-development', reason: 'Matches the request.' },
        ],
      },
      { conversationId: conversation.id },
    )) as { recommendation: { id: string; status: string; candidates: Array<Record<string, unknown>> } };
    expect(result.recommendation.status).toBe('open');
    expect(result.recommendation.id).toMatch(/^rec-[a-f0-9]{12}$/);
    expect(result.recommendation.candidates[0]).toMatchObject({
      kind: 'workflow',
      id: target.id,
      name: target.name,
      revision: target.revision,
      reason: 'Matches the request.',
    });
    expect(Array.isArray(result.recommendation.candidates[0].entry_inputs)).toBe(true);

    const lines = await readJsonl(
      path.join(appDataDir, 'conversations', conversation.id, 'recommendations.jsonl'),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ id: result.recommendation.id, status: 'open' });
    const detail = (
      await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(detail.open_recommendation?.id).toBe(result.recommendation.id);
  });

  it('rejects unknown or invalid recommendation targets without writing (AC-6.2)', async () => {
    const { app, conversations, appDataDir } = await setup();
    await fs.writeFile(
      path.join(appDataDir, 'workflows', 'broken-flow.yaml'),
      [
        'schema: workflow-definition/v2',
        'id: broken-flow',
        'name: Broken Flow',
        'revision: 1',
        'agents:',
        '  - missing-agent',
        'edges: []',
        'coordinator:',
        '  agent: fake',
        '  prompt: Diagnose.',
        '  timeout_seconds: 30',
        '  budget:',
        '    max_calls: 3',
        '',
      ].join('\n'),
      'utf8',
    );
    const conversation = await createConversation(app);
    const file = path.join(appDataDir, 'conversations', conversation.id, 'recommendations.jsonl');
    await expect(
      conversations.executeTool(
        'brook_recommend_workflow',
        { candidates: [{ kind: 'workflow', id: 'ghost', reason: 'nope' }] },
        { conversationId: conversation.id },
      ),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      conversations.executeTool(
        'brook_recommend_workflow',
        { candidates: [{ kind: 'workflow', id: 'broken-flow', reason: 'nope' }] },
        { conversationId: conversation.id },
      ),
    ).rejects.toMatchObject({ code: 'state_conflict' });
    expect(await readJsonl(file)).toHaveLength(0);
    const detail = (
      await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(detail.open_recommendation).toBeNull();
  });

  it('accepts a recommendation with Use and preserves candidate order (AC-6.3)', async () => {
    const { app, conversations, appDataDir } = await setup();
    await createWorkflow(conversations, 'aaaa-first', 'Zeta Flow');
    const conversation = await createConversation(app);
    // Intentionally pass a name-later candidate first so the server's
    // alphabetical re-sort cannot be mistaken for the caller's order.
    const result = (await conversations.executeTool(
      'brook_recommend_workflow',
      {
        candidates: [
          { kind: 'workflow', id: 'aaaa-first', reason: 'Primary choice.' },
          { kind: 'workflow', id: 'requirements-development', reason: 'Alternative.' },
        ],
      },
      { conversationId: conversation.id },
    )) as { recommendation: { id: string; candidates: Array<{ id: string }> } };
    expect(result.recommendation.candidates.map((item) => item.id)).toEqual([
      'aaaa-first',
      'requirements-development',
    ]);

    const bound = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: {
        kind: 'workflow',
        id: 'requirements-development',
        recommendationId: result.recommendation.id,
      },
    });
    expect(bound.statusCode).toBe(200);
    const detail = bound.json() as ConversationDetail;
    expect(detail.target?.id).toBe('requirements-development');
    expect(detail.open_recommendation).toBeNull();
    const lines = await readJsonl<{ status: string; decided_at?: string }>(
      path.join(appDataDir, 'conversations', conversation.id, 'recommendations.jsonl'),
    );
    expect(lines).toHaveLength(2);
    expect(lines[1].status).toBe('accepted');
    expect(lines[1].decided_at).toBeTruthy();
  });

  it('dismisses a recommendation without binding or creating projects (AC-6.4)', async () => {
    const { app, conversations, appDataDir } = await setup();
    const conversation = await createConversation(app);
    const result = (await conversations.executeTool(
      'brook_recommend_workflow',
      {
        candidates: [
          { kind: 'workflow', id: 'requirements-development', reason: 'Fits.' },
        ],
      },
      { conversationId: conversation.id },
    )) as { recommendation: { id: string } };
    const projectsBefore = (await conversations.executeTool('brook_list', { kind: 'projects' })) as unknown[];
    const res = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/recommendations/${result.recommendation.id}/dismiss`,
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const detail = res.json() as ConversationDetail;
    expect(detail.target).toBeNull();
    expect(detail.open_recommendation).toBeNull();
    const lines = await readJsonl<{ status: string }>(
      path.join(appDataDir, 'conversations', conversation.id, 'recommendations.jsonl'),
    );
    expect(lines[lines.length - 1].status).toBe('dismissed');
    const projectsAfter = (await conversations.executeTool('brook_list', { kind: 'projects' })) as unknown[];
    expect(projectsAfter.length).toBe(projectsBefore.length);

    // A dismissed recommendation cannot be dismissed again.
    const again = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/recommendations/${result.recommendation.id}/dismiss`,
      payload: {},
    });
    expect(again.statusCode).toBe(409);
    const missing = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/recommendations/rec-000000000000/dismiss`,
      payload: {},
    });
    expect(missing.statusCode).toBe(404);
  });

  it('keeps at most one open recommendation, superseding the previous one (AC-6.6)', async () => {
    const { app, conversations, appDataDir } = await setup();
    await createWorkflow(conversations, 'flow-one', 'Flow One');
    const conversation = await createConversation(app);
    const first = (await conversations.executeTool(
      'brook_recommend_workflow',
      { candidates: [{ kind: 'workflow', id: 'flow-one', reason: 'First.' }] },
      { conversationId: conversation.id },
    )) as { recommendation: { id: string } };
    const second = (await conversations.executeTool(
      'brook_recommend_workflow',
      {
        candidates: [
          { kind: 'workflow', id: 'requirements-development', reason: 'Second.' },
        ],
      },
      { conversationId: conversation.id },
    )) as { recommendation: { id: string } };
    const lines = await readJsonl<{ id: string; status: string }>(
      path.join(appDataDir, 'conversations', conversation.id, 'recommendations.jsonl'),
    );
    expect(lines.map((line) => `${line.id}:${line.status}`)).toEqual([
      `${first.recommendation.id}:open`,
      `${first.recommendation.id}:superseded`,
      `${second.recommendation.id}:open`,
    ]);
    const detail = (
      await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(detail.open_recommendation?.id).toBe(second.recommendation.id);
    const folded = new Map(lines.map((line) => [line.id, line.status]));
    expect([...folded.values()].filter((status) => status === 'open')).toHaveLength(1);
  });

  it('supersedes an open recommendation when a different target is bound manually', async () => {
    const { app, conversations, appDataDir } = await setup();
    const conversation = await createConversation(app);
    const result = (await conversations.executeTool(
      'brook_recommend_workflow',
      {
        candidates: [
          { kind: 'workflow', id: 'requirements-development', reason: 'Fits.' },
        ],
      },
      { conversationId: conversation.id },
    )) as { recommendation: { id: string } };
    await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/target`,
      payload: { kind: 'workflow', id: 'requirements-development', source: 'manual' },
    });
    const lines = await readJsonl<{ id: string; status: string }>(
      path.join(appDataDir, 'conversations', conversation.id, 'recommendations.jsonl'),
    );
    expect(lines[lines.length - 1]).toMatchObject({
      id: result.recommendation.id,
      status: 'superseded',
    });
    const detail = (
      await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(detail.open_recommendation).toBeNull();
  });
});

describe('Conversation project references (FR-10)', () => {
  it('records each project once and survives restart (AC-10.1 / AC-10.2)', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'brook-conv-projects-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const first = await setup(root);
    const conversation = await createConversation(first.app);
    await first.conversations.addProjectRef(conversation.id, 'prj_one');
    await first.conversations.addProjectRef(conversation.id, 'prj_two');
    await first.conversations.addProjectRef(conversation.id, 'prj_two');
    const detail = (
      await first.app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(detail.projects).toEqual(['prj_one', 'prj_two']);
    await first.close();

    const second = await setup(root);
    const reloaded = (
      await second.app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(reloaded.projects).toEqual(['prj_one', 'prj_two']);
  });

  it('returns every recorded project in record order without truncation (AC-10.2 / AC-10.4)', async () => {
    const { app, conversations } = await setup();
    const conversation = await createConversation(app);
    const ids = ['prj_one', 'prj_two', 'prj_three', 'prj_fourth'];
    for (const id of ids) {
      await conversations.addProjectRef(conversation.id, id);
    }
    // Re-adding an existing project is ignored; all four entries stay in order.
    await conversations.addProjectRef(conversation.id, 'prj_two');
    const detail = (
      await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(detail.projects).toEqual(ids);
    const list = (
      await app.inject({ method: 'GET', url: '/api/conversations' })
    ).json() as { conversations: ConversationSummary[] };
    expect(list.conversations.find((item) => item.id === conversation.id)?.projects).toEqual(ids);
  });
});

async function waitForProject(
  service: ProductService,
  projectId: string,
  predicate: (snapshot: ProjectSnapshot) => boolean,
  timeoutMs = 10000,
): Promise<ProjectSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let snapshot = service.getProjectSnapshot(projectId);
  while (Date.now() < deadline) {
    snapshot = service.getProjectSnapshot(projectId);
    if (predicate(snapshot)) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `timed out waiting for project ${projectId}: ${JSON.stringify({
      status: snapshot.status,
      agents: Object.fromEntries(
        Object.entries(snapshot.agents).map(([id, agent]) => [
          id,
          { status: agent.status, phase: agent.phase, attempt: agent.ai.attempt },
        ]),
      ),
    })}`,
  );
}

async function createPausableWorkflow(
  conversations: ConversationManager,
  workflowId: string,
): Promise<{ agentId: string; workflowId: string }> {
  const agent = (await conversations.executeTool('brook_create', {
    kind: 'agents',
    value: {
      schema: 'agent/v1',
      name: 'Pause Writer',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [{ path: 'artifacts/out.md', description: 'Agent output' }],
      ai: { agent: 'fake', prompt: 'Write the output to artifacts/out.md.', skills: [] },
    },
  })) as { id: string };
  await conversations.executeTool('brook_create', {
    kind: 'workflows',
    value: {
      schema: 'workflow-definition/v2',
      id: workflowId,
      name: 'Tool Pause Flow',
      revision: 1,
      agents: [agent.id],
      edges: [],
      coordinator: {
        agent: 'fake',
        prompt: 'Diagnose failures and decide whether to retry one agent.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
      },
    },
  });
  return { agentId: agent.id, workflowId };
}

describe('Conversation project operations (pause / resume, never delete)', () => {
  it('pauses and resumes a project from a conversation and refuses to delete it', async () => {
    const { app, conversations, service } = await setup(undefined, (config) => {
      const fake = config.agentRuntimes.fake;
      if (fake) fake.options = { ...fake.options, delayMs: 1200 };
    });
    const { agentId, workflowId } = await createPausableWorkflow(conversations, 'tool-pause-flow');
    const conversation = await createConversation(app);
    const scope = { conversationId: conversation.id };
    const created = await service.createProject({
      name: 'Tool Pause Project',
      workflowId,
    });
    const projectId = created.project.id;
    await conversations.addProjectRef(conversation.id, projectId);
    await service.startProject(projectId, created.project.revision);
    const running = await waitForProject(
      service,
      projectId,
      (s) =>
        s.agents[agentId]?.phase === 'ai_drafting' &&
        Boolean(s.agents[agentId].ai.active_attempt_id),
    );

    // The conversation pauses the project: the running agent is interrupted.
    const paused = (await conversations.executeTool(
      'brook_project_action',
      { projectId, action: 'pause', revision: running.project.revision },
      scope,
    )) as {
      status: string;
      paused: boolean;
      paused_at: string | null;
      project_revision: number;
      agents: Record<string, { status: string; failure_reason: string | null }>;
    };
    expect(paused.status).toBe('paused');
    expect(paused.paused).toBe(true);
    expect(paused.paused_at).not.toBeNull();
    expect(paused.agents[agentId].status).toBe('paused');
    expect(paused.agents[agentId].failure_reason).toBeNull();

    // Pausing again is idempotent and returns the same state.
    const pausedAgain = (await conversations.executeTool(
      'brook_project_action',
      { projectId, action: 'pause', revision: paused.project_revision },
      scope,
    )) as { status: string; paused: boolean; paused_at: string | null };
    expect(pausedAgain.status).toBe('paused');
    expect(pausedAgain.paused_at).toBe(paused.paused_at);

    // Nothing advances while the project is paused.
    await new Promise((resolve) => setTimeout(resolve, 1400));
    const stillPaused = service.getProjectSnapshot(projectId);
    expect(stillPaused.status).toBe('paused');
    expect(stillPaused.agents[agentId].round).toBe(1);

    // Resuming continues the same round and finishes the project.
    const resumed = (await conversations.executeTool(
      'brook_project_action',
      { projectId, action: 'resume', revision: pausedAgain.project_revision },
      scope,
    )) as { status: string; paused: boolean };
    expect(resumed.paused).toBe(false);
    expect(resumed.status).toBe('running');
    const finished = await waitForProject(
      service,
      projectId,
      (s) => s.agents[agentId]?.status === 'passed',
    );
    expect(finished.status).toBe('passed');
    expect(finished.agents[agentId].round).toBe(1);
    expect(finished.agents[agentId].ai.attempt).toBe(2);

    // Resuming a running project is idempotent.
    const resumedAgain = (await conversations.executeTool(
      'brook_project_action',
      { projectId, action: 'resume', revision: finished.project.revision },
      scope,
    )) as { status: string; paused: boolean };
    expect(resumedAgain.status).toBe('passed');
    expect(resumedAgain.paused).toBe(false);

    // No delete permission: the delete tool refuses projects ...
    await expect(
      conversations.executeTool(
        'brook_delete',
        { kind: 'projects', id: projectId, revision: finished.project.revision },
        scope,
      ),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'project_delete_forbidden' },
    });
    // ... and no project action deletes a project either.
    await expect(
      conversations.executeTool(
        'brook_project_action',
        { projectId, action: 'delete', revision: finished.project.revision },
        scope,
      ),
    ).rejects.toMatchObject({ code: 'bad_request' });
    expect((await service.listProjects()).some((project) => project.id === projectId)).toBe(true);
    expect(service.getProjectSnapshot(projectId).status).toBe('passed');

    // Unknown projects fail loudly instead of silently doing nothing.
    await expect(
      conversations.executeTool(
        'brook_project_action',
        { projectId: 'prj_missing', action: 'pause', revision: 0 },
        scope,
      ),
    ).rejects.toMatchObject({ code: 'not_found', details: { reason: 'project_not_found' } });

    // The tool catalog exposes pause/resume and never a delete-project tool.
    const definitions = conversations.toolDefinitions();
    const actionTool = definitions.find((tool) => tool.name === 'brook_project_action')!;
    expect((actionTool.inputSchema.properties.action as { enum: string[] }).enum).toEqual(
      expect.arrayContaining(['pause', 'resume']),
    );
    expect(actionTool.description).toContain('Deleting a project is NOT permitted');
    expect(
      definitions.find((tool) => tool.name === 'brook_delete')!.description,
    ).toContain('Projects cannot be deleted');
    expect(definitions.some((tool) => /delete.*project|project.*delete/i.test(tool.name))).toBe(
      false,
    );
  });
});

describe('Conversation deletion', () => {
  it('deletes only the conversation and keeps its projects available and operable', async () => {
    const { app, conversations, service, appDataDir } = await setup(undefined, (config) => {
      const fake = config.agentRuntimes.fake;
      if (fake) fake.options = { ...fake.options, delayMs: 800 };
    });
    const { agentId, workflowId } = await createPausableWorkflow(conversations, 'delete-conv-flow');
    const conversation = await createConversation(app);
    const created = await service.createProject({
      name: 'Kept Project',
      workflowId,
    });
    const projectId = created.project.id;
    await conversations.addProjectRef(conversation.id, projectId);
    const before = (
      await app.inject({ method: 'GET', url: `/api/conversations/${conversation.id}` })
    ).json() as ConversationDetail;
    expect(before.projects).toEqual([projectId]);
    const conversationDir = path.join(appDataDir, 'conversations', conversation.id);
    expect((await fs.readdir(conversationDir)).length).toBeGreaterThan(0);

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/conversations/${conversation.id}`,
      payload: {},
    });
    expect(deleted.statusCode, deleted.body).toBe(200);
    expect(deleted.json()).toEqual({
      deleted: true,
      conversationId: conversation.id,
      projects: [projectId],
    });

    // The conversation and its own files are gone.
    await expect(fs.stat(conversationDir)).rejects.toThrow();
    const missing = await app.inject({
      method: 'GET',
      url: `/api/conversations/${conversation.id}`,
    });
    expect(missing.statusCode).toBe(404);
    const list = (
      await app.inject({ method: 'GET', url: '/api/conversations' })
    ).json() as { conversations: ConversationSummary[] };
    expect(list.conversations.some((item) => item.id === conversation.id)).toBe(false);
    // Deleting an already deleted conversation reports not-found, never a 500.
    const again = await app.inject({
      method: 'DELETE',
      url: `/api/conversations/${conversation.id}`,
      payload: {},
    });
    expect(again.statusCode).toBe(404);

    // The project is still there: it can be read, started, paused and resumed.
    const projectRes = await app.inject({ method: 'GET', url: `/api/projects/${projectId}` });
    expect(projectRes.statusCode).toBe(200);
    expect((projectRes.json() as ProjectSnapshot).project.name).toBe('Kept Project');
    await service.startProject(projectId, created.project.revision);
    const running = await waitForProject(
      service,
      projectId,
      (s) =>
        s.agents[agentId]?.status === 'running' &&
        Boolean(s.agents[agentId].ai.active_attempt_id),
    );
    const paused = await service.pauseProject(projectId, running.project.revision);
    expect(paused.status).toBe('paused');
    const resumed = await service.resumeProject(projectId, paused.project.revision);
    expect(resumed.project.paused_at).toBeNull();
    const finished = await waitForProject(
      service,
      projectId,
      (s) => s.agents[agentId]?.status === 'passed',
    );
    expect(finished.status).toBe('passed');
  });

  it('deletes a conversation while its reply is being generated and recreates nothing', async () => {
    const { app, appDataDir } = await setup(undefined, (config) => {
      const fake = config.agentRuntimes.fake;
      if (fake) fake.options = { ...fake.options, delayMs: 600 };
    });
    const conversation = await createConversation(app);
    const sent = await app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { text: 'Slow reply' },
    });
    expect(sent.statusCode).toBe(202);

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/conversations/${conversation.id}`,
      payload: {},
    });
    expect(deleted.statusCode).toBe(200);

    // The aborted turn must not recreate the deleted conversation directory.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await expect(
      fs.stat(path.join(appDataDir, 'conversations', conversation.id)),
    ).rejects.toThrow();
    const list = (
      await app.inject({ method: 'GET', url: '/api/conversations' })
    ).json() as { conversations: ConversationSummary[] };
    expect(list.conversations.some((item) => item.id === conversation.id)).toBe(false);
  });
});

function metadataListFor(response: { json: () => unknown }): ConversationSummary[] {
  return ((response.json() as { conversations: ConversationSummary[] }).conversations ?? []);
}
