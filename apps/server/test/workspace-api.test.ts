import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import YAML from 'yaml';
import { WORKER_PROTOCOL_VERSION } from '@brook/core';
import { SseHub } from '../src/sse.js';
import { WorkspaceManager } from '../src/workspace-manager.js';
import { buildApp } from '../src/app.js';

interface WorkspaceHarness {
  app: FastifyInstance;
  hub: SseHub;
  manager: WorkspaceManager;
  appDataDir: string;
  logs: Array<{ message: string; details?: Record<string, unknown> }>;
  close: () => Promise<void>;
}

const harnesses: WorkspaceHarness[] = [];

async function setup(): Promise<WorkspaceHarness> {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-workspace-test-'));
  const hub = new SseHub();
  const logs: Array<{ message: string; details?: Record<string, unknown> }> = [];
  const manager = new WorkspaceManager({
    appDataDir,
    launchDir: appDataDir,
    hub,
    toolApiBase: 'http://127.0.0.1:1',
    log: (message, details) => {
      logs.push({ message, ...(details ? { details } : {}) });
    },
  });
  await manager.initialize();
  // Mirrors `main.ts`: scheduling starts after the initial workspace load; any
  // workspace assembled later must start its own scheduler.
  await manager.startScheduling();
  const { app } = await buildApp({ workspaceManager: manager, hub });
  const harness: WorkspaceHarness = {
    app,
    hub,
    manager,
    appDataDir,
    logs,
    close: async () => {
      await manager.shutdown().catch(() => undefined);
      await app.close().catch(() => undefined);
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

async function createWorkspace(app: FastifyInstance, name: string): Promise<{ id: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/deployment/workspaces',
    payload: { name },
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { workspace: { id: string } }).workspace;
}

async function switchTo(app: FastifyInstance, workspaceId: string): Promise<void> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/deployment/current-workspace',
    payload: { workspaceId },
  });
  expect(res.statusCode).toBe(200);
}

async function createSkill(app: FastifyInstance, id: string, instructions = 'Do it'): Promise<void> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/skills',
    payload: { skill: { schema: 'skill/v1', id, name: `Skill ${id}`, instructions } },
  });
  expect(res.statusCode).toBe(200);
}

async function createProjectTemplate(app: FastifyInstance): Promise<void> {
  const agent = await app.inject({
    method: 'POST',
    url: '/api/agents',
    payload: {
      agent: {
        schema: 'agent/v1',
        id: 'draft',
        name: 'Draft',
        revision: 1,
        pass_method: 'ai_ready',
        inputs: [],
        outputs: [],
        ai: { agent: 'fake', prompt: 'Write the draft', skills: [] },
      },
    },
  });
  expect(agent.statusCode).toBe(200);
  const workflow = await app.inject({
    method: 'POST',
    url: '/api/workflows',
    payload: {
      workflow: {
        schema: 'workflow-definition/v2',
        id: 'wf-basic',
        name: 'Basic workflow',
        revision: 1,
        agents: ['draft'],
        edges: [],
        coordinator: { agent: 'fake', prompt: 'Coordinate', timeout_seconds: 30 },
      },
    },
  });
  expect(workflow.statusCode).toBe(200);
}

describe('workspace deployment API', () => {
  it('AC-4 / AC-52: lists workspace metadata without paths and reports the current workspace', async () => {
    const { app, appDataDir } = await setup();
    const list = await app.inject({ method: 'GET', url: '/api/deployment/workspaces' });
    expect(list.statusCode).toBe(200);
    const body = list.json() as {
      current: string;
      workspaces: Array<Record<string, unknown>>;
    };
    expect(body.current).toBe('ws_default');
    expect(body.workspaces).toHaveLength(1);
    const summary = body.workspaces[0]!;
    expect(Object.keys(summary).sort()).toEqual(
      ['createdAt', 'current', 'id', 'name', 'status'].sort(),
    );
    expect(JSON.stringify(body)).not.toContain(appDataDir);

    const current = await app.inject({ method: 'GET', url: '/api/deployment/current-workspace' });
    expect(current.statusCode).toBe(200);
    expect((current.json() as { workspace: { id: string } }).workspace.id).toBe('ws_default');

    const system = await app.inject({ method: 'GET', url: '/api/system' });
    const info = system.json() as {
      currentWorkspace: { id: string; name: string; dir: string };
      configFile: string;
      workspaces: number;
      workspaceBoundary: { denied: number };
      appDataDir: string;
    };
    expect(info.currentWorkspace.id).toBe('ws_default');
    expect(info.currentWorkspace.name).toBe('默认工作区');
    expect(info.currentWorkspace.dir).toBe(path.join(appDataDir, 'workspaces', 'ws_default'));
    expect(info.configFile).toBe(path.join(info.currentWorkspace.dir, 'config.yaml'));
    expect(info.workspaces).toBe(1);
    expect(info.appDataDir).toBe(appDataDir);
  });

  it('AC-6 / AC-40: creates a workspace, validates names and switches automatically', async () => {
    const { app } = await setup();
    const blank = await app.inject({
      method: 'POST',
      url: '/api/deployment/workspaces',
      payload: { name: '   ' },
    });
    expect(blank.statusCode).toBe(400);
    const tooLong = await app.inject({
      method: 'POST',
      url: '/api/deployment/workspaces',
      payload: { name: 'x'.repeat(61) },
    });
    expect(tooLong.statusCode).toBe(400);

    const created = await createWorkspace(app, 'Second workspace');
    expect(created.id).toMatch(/^ws_[a-z0-9]+$/);
    const state = await app.inject({ method: 'GET', url: '/api/deployment/current-workspace' });
    expect((state.json() as { workspace: { id: string } }).workspace.id).toBe(created.id);
    expect((state.json() as { workspaces: unknown[] }).workspaces).toHaveLength(2);

    // Unknown workspace cannot be switched to.
    const missing = await app.inject({
      method: 'POST',
      url: '/api/deployment/current-workspace',
      payload: { workspaceId: 'ws_missing' },
    });
    expect(missing.statusCode).toBe(404);

    // Duplicate names are allowed (id distinguishes them).
    const duplicate = await createWorkspace(app, 'Second workspace');
    expect(duplicate.id).not.toBe(created.id);
  });

  it('AC-7 / AC-8: context writes only touch the current workspace config', async () => {
    const { app, appDataDir } = await setup();
    const b = await createWorkspace(app, 'B');
    const aId = 'ws_default';
    const aConfig = path.join(appDataDir, 'workspaces', aId, 'config.yaml');
    const bConfig = path.join(appDataDir, 'workspaces', b.id, 'config.yaml');
    const deploymentConfig = path.join(appDataDir, 'config.yaml');

    await switchTo(app, aId);
    const beforeB = await stat(bConfig);
    const beforeDeployment = await readFile(deploymentConfig, 'utf8');
    const putA = await app.inject({
      method: 'PUT',
      url: '/api/context',
      payload: { prompt: 'PA', paths: [] },
    });
    expect(putA.statusCode).toBe(200);
    expect((putA.json() as { prompt: string }).prompt).toBe('PA');
    expect(await readFile(aConfig, 'utf8')).toContain('PA');
    expect(await readFile(bConfig, 'utf8')).not.toContain('PA');
    expect((await stat(bConfig)).mtimeMs).toBe(beforeB.mtimeMs);
    expect(await readFile(deploymentConfig, 'utf8')).toBe(beforeDeployment);

    await switchTo(app, b.id);
    const putB = await app.inject({
      method: 'PUT',
      url: '/api/context',
      payload: { prompt: 'PB', paths: [] },
    });
    expect(putB.statusCode).toBe(200);
    const getB = await app.inject({ method: 'GET', url: '/api/context' });
    expect((getB.json() as { prompt: string }).prompt).toBe('PB');
    await switchTo(app, aId);
    const getA = await app.inject({ method: 'GET', url: '/api/context' });
    expect((getA.json() as { prompt: string }).prompt).toBe('PA');

    expect(await readFile(aConfig, 'utf8')).toContain('PA');
    expect(await readFile(aConfig, 'utf8')).not.toContain('PB');
    expect(await readFile(bConfig, 'utf8')).toContain('PB');
    const schema = YAML.parse(await readFile(aConfig, 'utf8')) as { schema: string };
    expect(schema.schema).toBe('workspace-config/v1');
  });

  it('FR-13 / AC-43: deletes a non-current workspace, its runtime and its directory', async () => {
    const { app, appDataDir, manager } = await setup();
    const b = await createWorkspace(app, 'Delete me');
    // The new workspace is current; switch back so it becomes deletable.
    await switchTo(app, 'ws_default');
    const bRoot = path.join(appDataDir, 'workspaces', b.id);
    await expect(stat(path.join(bRoot, 'workspace.yaml'))).resolves.toBeTruthy();

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/deployment/workspaces/${b.id}`,
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      current: string;
      workspaces: Array<{ id: string; current: boolean }>;
    };
    expect(body.current).toBe('ws_default');
    expect(body.workspaces.map((item) => item.id)).toEqual(['ws_default']);
    expect(body.workspaces[0]?.current).toBe(true);

    // A second delete of the same id is a 404, never a 500.
    const repeated = await app.inject({
      method: 'DELETE',
      url: `/api/deployment/workspaces/${b.id}`,
      payload: {},
    });
    expect(repeated.statusCode).toBe(404);

    // The workspace directory is gone and the registry no longer lists it.
    await expect(stat(bRoot)).rejects.toThrow();
    const index = YAML.parse(
      await readFile(path.join(appDataDir, 'workspaces-index.yaml'), 'utf8'),
    ) as { current: string; workspaces: Array<{ id: string }> };
    expect(index.current).toBe('ws_default');
    expect(index.workspaces.map((entry) => entry.id)).toEqual(['ws_default']);
    // The resident runtime was unloaded and the id cannot be addressed anymore.
    expect(manager.loaded().map((runtime) => runtime.workspaceId)).toEqual(['ws_default']);
    await expect(manager.get(b.id)).rejects.toThrow(/workspace not found/);
    const switched = await app.inject({
      method: 'POST',
      url: '/api/deployment/current-workspace',
      payload: { workspaceId: b.id },
    });
    expect(switched.statusCode).toBe(404);
    const currentWorkspace = await app.inject({
      method: 'GET',
      url: '/api/deployment/current-workspace',
    });
    expect((currentWorkspace.json() as { workspace: { id: string } }).workspace.id).toBe(
      'ws_default',
    );
  });

  it('FR-13 / AC-44: refuses to delete the current workspace or an unknown workspace', async () => {
    const { app } = await setup();
    const current = await app.inject({
      method: 'DELETE',
      url: '/api/deployment/workspaces/ws_default',
      payload: {},
    });
    expect(current.statusCode).toBe(400);
    expect((current.json() as { error: { message: string } }).error.message).toMatch(
      /current workspace/,
    );

    const missing = await app.inject({
      method: 'DELETE',
      url: '/api/deployment/workspaces/ws_missing',
      payload: {},
    });
    expect(missing.statusCode).toBe(404);

    // Even with more workspaces the current one stays protected.
    const b = await createWorkspace(app, 'B');
    const stillCurrent = await app.inject({
      method: 'DELETE',
      url: `/api/deployment/workspaces/${b.id}`,
      payload: {},
    });
    expect(stillCurrent.statusCode).toBe(400);
    const list = await app.inject({ method: 'GET', url: '/api/deployment/workspaces' });
    expect((list.json() as { workspaces: unknown[] }).workspaces).toHaveLength(2);
  });

  it('FR-13: deleting the default workspace moves the default pointer to the current workspace', async () => {
    const { app, appDataDir } = await setup();
    const b = await createWorkspace(app, 'B');
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/deployment/workspaces/ws_default',
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { current: string; workspaces: Array<{ id: string }> };
    expect(body.current).toBe(b.id);
    expect(body.workspaces.map((item) => item.id)).toEqual([b.id]);
    const index = YAML.parse(
      await readFile(path.join(appDataDir, 'workspaces-index.yaml'), 'utf8'),
    ) as { defaultWorkspace: string; current: string; workspaces: unknown[] };
    expect(index.defaultWorkspace).toBe(b.id);
    expect(index.current).toBe(b.id);
    await expect(stat(path.join(appDataDir, 'workspaces', 'ws_default'))).rejects.toThrow();
    const listed = await app.inject({ method: 'GET', url: '/api/deployment/workspaces' });
    expect(listed.statusCode).toBe(200);
    expect(
      (listed.json() as { workspaces: Array<{ id: string; current: boolean }> }).workspaces,
    ).toEqual([expect.objectContaining({ id: b.id, current: true })]);
  });

  it('AC-9: rejects context paths inside the workspaces directory or the deployment root', async () => {
    const { app, appDataDir } = await setup();
    const b = await createWorkspace(app, 'B');
    const forbidden = [
      path.join(appDataDir, 'workspaces', b.id),
      path.join(appDataDir, 'workspaces'),
      appDataDir,
      path.dirname(appDataDir),
    ];
    for (const candidate of forbidden) {
      const res = await app.inject({
        method: 'PUT',
        url: '/api/context',
        payload: { prompt: 'x', paths: [{ path: candidate, access: 'read', desc: '' }] },
      });
      expect(res.statusCode).toBe(400);
    }
    const context = await app.inject({ method: 'GET', url: '/api/context' });
    expect((context.json() as { prompt: string }).prompt).toBe('');
  });

  it('AC-10: each workspace keeps its own ai.concurrency', async () => {
    const { app, appDataDir } = await setup();
    const b = await createWorkspace(app, 'B');
    await switchTo(app, 'ws_default');
    const putA = await app.inject({
      method: 'PUT',
      url: '/api/ai-settings',
      payload: { concurrency: 2 },
    });
    expect(putA.statusCode).toBe(200);
    await switchTo(app, b.id);
    const putB = await app.inject({
      method: 'PUT',
      url: '/api/ai-settings',
      payload: { concurrency: 3 },
    });
    expect(putB.statusCode).toBe(200);
    const configA = YAML.parse(
      await readFile(path.join(appDataDir, 'workspaces', 'ws_default', 'config.yaml'), 'utf8'),
    ) as { ai: { concurrency: number } };
    const configB = YAML.parse(
      await readFile(path.join(appDataDir, 'workspaces', b.id, 'config.yaml'), 'utf8'),
    ) as { ai: { concurrency: number } };
    expect(configA.ai.concurrency).toBe(2);
    expect(configB.ai.concurrency).toBe(3);
    await switchTo(app, 'ws_default');
    const getA = await app.inject({ method: 'GET', url: '/api/ai-settings' });
    expect((getA.json() as { concurrency: number }).concurrency).toBe(2);
  });

  it('AC-11: assets of one workspace are invisible in another', async () => {
    const { app } = await setup();
    await createSkill(app, 's1');
    const b = await createWorkspace(app, 'B');
    const listB = await app.inject({ method: 'GET', url: '/api/skills' });
    expect((listB.json() as { skills: Array<{ id: string }> }).skills).toHaveLength(0);
    const getB = await app.inject({ method: 'GET', url: '/api/skills/s1' });
    expect(getB.statusCode).toBe(404);
    const listBPath = await app.inject({ method: 'GET', url: '/api/skills' });
    expect(listBPath.statusCode).toBe(200);
    // Back in the original workspace the skill still exists.
    await switchTo(app, 'ws_default');
    const getA = await app.inject({ method: 'GET', url: '/api/skills/s1' });
    expect(getA.statusCode).toBe(200);
    expect(b.id).not.toBe('ws_default');
  });

  it('AC-15 / AC-27: projects are resolved in the current workspace only and extra fields are ignored', async () => {
    const { app, logs } = await setup();
    await createProjectTemplate(app);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Project A', workflowId: 'wf-basic' },
    });
    expect(created.statusCode).toBe(200);
    const projectId = (created.json() as { project: { id: string } }).project.id;

    const b = await createWorkspace(app, 'B');
    const listB = await app.inject({ method: 'GET', url: '/api/projects' });
    expect((listB.json() as { projects: unknown[] }).projects).toHaveLength(0);
    const getB = await app.inject({ method: 'GET', url: `/api/projects/${projectId}` });
    expect(getB.statusCode).toBe(404);

    // Extra workspace identifiers are ignored (request stays in workspace B).
    const spoofedBody = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}`,
      headers: { 'x-brook-workspace': 'ws_default' },
      query: { workspaceId: 'ws_default' } as never,
    });
    expect(spoofedBody.statusCode).toBe(404);
    const spoofedCreate = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Ignored spoof', workflowId: 'wf-basic', workspaceId: 'ws_default' },
    });
    // The workflow does not exist in B, and the spoofed workspace field is not honoured.
    expect(spoofedCreate.statusCode).toBeGreaterThanOrEqual(400);
    expect(spoofedCreate.json().project).toBeUndefined();
    expect(logs.some((entry) => entry.message === 'workspace-boundary denied')).toBe(true);
    expect(logs.some((entry) => entry.message !== 'workspace-boundary denied')).toBe(true);

    // The audit records the cross-workspace object lookup as well.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      logs.some(
        (entry) =>
          entry.message === 'workspace-boundary denied' &&
          entry.details?.action === 'object_lookup' &&
          entry.details?.requestWorkspaceId === b.id,
      ),
    ).toBe(true);
    expect(JSON.stringify(logs)).not.toContain('secret');
  });

  it('AC-18: conversations are isolated per workspace', async () => {
    const { app } = await setup();
    await switchTo(app, 'ws_default');
    const created = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: { runtime: 'fake' },
    });
    expect(created.statusCode).toBe(200);
    const conversationId = (created.json() as { id: string }).id;
    const b = await createWorkspace(app, 'B');
    const listB = await app.inject({ method: 'GET', url: '/api/conversations' });
    expect((listB.json() as { conversations: unknown[] }).conversations).toHaveLength(0);
    const getB = await app.inject({ method: 'GET', url: `/api/conversations/${conversationId}` });
    expect(getB.statusCode).toBe(404);
    expect(b.id).not.toBe('ws_default');
    await switchTo(app, 'ws_default');
    const getA = await app.inject({ method: 'GET', url: `/api/conversations/${conversationId}` });
    expect(getA.statusCode).toBe(200);
  });

  it('AC-20: a conversation copied into another workspace is refused', async () => {
    const { app, appDataDir } = await setup();
    const created = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: { runtime: 'fake' },
    });
    expect(created.statusCode).toBe(200);
    const conversationId = (created.json() as { id: string }).id;
    const b = await createWorkspace(app, 'B');
    // Copy the conversation directory from ws_default into B.
    const source = path.join(appDataDir, 'workspaces', 'ws_default', 'conversations', conversationId);
    const targetDir = path.join(appDataDir, 'workspaces', b.id, 'conversations', conversationId);
    const { cp } = await import('node:fs/promises');
    await cp(source, targetDir, { recursive: true });
    const listB = await app.inject({ method: 'GET', url: '/api/conversations' });
    expect((listB.json() as { conversations: unknown[] }).conversations).toHaveLength(0);
    const getB = await app.inject({ method: 'GET', url: `/api/conversations/${conversationId}` });
    expect(getB.statusCode).toBe(404);
  });

  it('AC-24 / AC-26: environment variables stay workspace-scoped and secrets stay masked', async () => {
    const { app } = await setup();
    const putA = await app.inject({
      method: 'PUT',
      url: '/api/environment',
      payload: { env: { FOO: '1', GITHUB_TOKEN: 'secret-token' } },
    });
    expect(putA.statusCode).toBe(200);
    const getA = await app.inject({ method: 'GET', url: '/api/environment' });
    expect((getA.json() as { env: Record<string, string> }).env.FOO).toBe('1');
    expect((getA.json() as { env: Record<string, string> }).env.GITHUB_TOKEN).not.toBe('secret-token');
    await createWorkspace(app, 'B');
    const getB = await app.inject({ method: 'GET', url: '/api/environment' });
    expect((getB.json() as { env: Record<string, string> }).env).toEqual({});
  });

  it('AC-22: agent settings reject a profileHome outside the workspace', async () => {
    const { app, appDataDir } = await setup();
    const res = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [
          { id: 'dsh', profileHome: path.join(appDataDir, 'dsh-home') },
        ],
        profiles: [],
      },
    });
    expect(res.statusCode).toBe(400);
    const homeRes = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [{ id: 'dsh', home: '/tmp/deployment-dsh-home' }],
        profiles: [],
      },
    });
    expect(homeRes.statusCode).toBe(400);
  });

  it('AC-25 / AC-47: workspace credential overrides apply to one workspace only', async () => {
    const { app } = await setup();
    const putA = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [{ id: 'dsh', apiKey: 'keyA' }],
        profiles: [],
      },
    });
    expect(putA.statusCode).toBe(200);
    const settingsA = await app.inject({ method: 'GET', url: '/api/agent-settings' });
    const dshA = (settingsA.json() as { runtimes: Array<{ id: string; optionsSource?: string; overriddenKeys?: string[] }> }).runtimes.find(
      (runtime) => runtime.id === 'dsh',
    );
    expect(dshA?.optionsSource).toBe('workspace');
    expect(dshA?.overriddenKeys).toContain('env');

    await createWorkspace(app, 'B');
    const settingsB = await app.inject({ method: 'GET', url: '/api/agent-settings' });
    const dshB = (settingsB.json() as { runtimes: Array<{ id: string; optionsSource?: string; overriddenKeys?: string[] }> }).runtimes.find(
      (runtime) => runtime.id === 'dsh',
    );
    expect(dshB?.optionsSource).toBe('deployment');
    expect(dshB?.overriddenKeys).toEqual([]);
  });

  it('runs attempts in a workspace created after startup (scheduler starts per workspace)', async () => {
    const { app, manager } = await setup();
    const created = await createWorkspace(app, 'Scheduling B');
    await createProjectTemplate(app);
    const project = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Project B', workflowId: 'wf-basic' },
    });
    expect(project.statusCode).toBe(200);
    const snapshot = project.json() as { project: { id: string; revision: number } };
    const started = await app.inject({
      method: 'POST',
      url: `/api/projects/${snapshot.project.id}/start`,
      headers: { 'if-match': `"${snapshot.project.revision}"` },
      payload: {},
    });
    expect(started.statusCode).toBe(200);

    const runtime = await manager.get(created.id);
    const deadline = Date.now() + 5000;
    let status = '';
    while (Date.now() < deadline) {
      status = runtime.service.getProjectSnapshot(snapshot.project.id).agents.draft?.status ?? '';
      if (status === 'passed' || status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(status).toBe('passed');
  });

  it('coordinator gate actions stay inside the current workspace', async () => {
    const { app } = await setup();
    await createProjectTemplate(app);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Gate project', workflowId: 'wf-basic' },
    });
    expect(created.statusCode).toBe(200);
    const projectId = (created.json() as { project: { id: string } }).project.id;
    const detail = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/agents/draft`,
    });
    expect(detail.statusCode).toBe(200);
    const revision = (detail.json() as { state: { revision: number } }).state.revision;

    // In the owning workspace the gate action reaches the project actor: the
    // agent is not blocked at a gate, so the domain layer answers 409.
    const inOwner = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/agents/draft/accept-gate`,
      headers: { 'if-match': `"${revision}"` },
      payload: {},
    });
    expect(inOwner.statusCode).toBe(409);
    expect((inOwner.json() as { error: { code: string } }).error.code).toBe('state_conflict');

    // From another workspace every gate action is a 404: the route resolves the
    // current workspace, so the project of ws_default does not exist.
    await createWorkspace(app, 'Gate B');
    for (const action of ['accept-gate', 'reopen-gate', 'stop-gate']) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/agents/draft/${action}`,
        headers: { 'if-match': `"${revision}"` },
        payload: {},
      });
      expect(res.statusCode).toBe(404);
    }
  });

  it('FR-14 / AC-48: worker registrations are bound to the workspace they belong to', async () => {
    const { app } = await setup();
    const b = await createWorkspace(app, 'Workers B');
    const payload = {
      name: 'worker-b',
      protocolVersion: WORKER_PROTOCOL_VERSION,
      runtimes: ['fake'],
      concurrency: 1,
      workspaceId: b.id,
    };
    const bound = await app.inject({
      method: 'POST',
      url: '/internal/workers/register',
      headers: { 'x-brook-workspace-id': b.id },
      payload,
    });
    expect(bound.statusCode).toBe(200);

    // A worker bound to another workspace (or to none) is rejected.
    const mismatch = await app.inject({
      method: 'POST',
      url: '/internal/workers/register',
      headers: { 'x-brook-workspace-id': b.id },
      payload: { ...payload, name: 'worker-other', workspaceId: 'ws_default' },
    });
    expect(mismatch.statusCode).toBe(400);
    const unbound = await app.inject({
      method: 'POST',
      url: '/internal/workers/register',
      headers: { 'x-brook-workspace-id': b.id },
      payload: { name: 'worker-unbound', protocolVersion: WORKER_PROTOCOL_VERSION, runtimes: ['fake'], concurrency: 1 },
    });
    expect(unbound.statusCode).toBe(400);
  });
});

describe('SSE workspace isolation (AC-30)', () => {
  it('never writes an event to a connection bound to another workspace', () => {
    const hub = new SseHub();
    const writeA: string[] = [];
    const writeB: string[] = [];
    const resA = { write: (chunk: string) => writeA.push(chunk), end: () => undefined } as never;
    const resB = { write: (chunk: string) => writeB.push(chunk), end: () => undefined } as never;
    hub.add({ workspaceId: 'ws_a' }, resA);
    hub.add({ workspaceId: 'ws_b' }, resB);
    hub.add({ workspaceId: 'ws_a', projectId: 'prj_1' }, resA);
    hub.add({ workspaceId: 'ws_b', projectId: 'prj_1' }, resB);

    // A response subscribed to both the workspace stream and one project stream
    // receives the event once (targets is a set), and never from another workspace.
    hub.broadcast({ type: 'project.changed', projectId: 'prj_1', at: 'now' }, 'ws_b');
    expect(writeA).toHaveLength(0);
    expect(writeB).toHaveLength(1);

    hub.broadcast({ type: 'context.changed', at: 'now' }, 'ws_a');
    expect(writeA).toHaveLength(1);
    expect(writeB).toHaveLength(1);
    expect(hub.clientCount()).toBe(4);
    hub.closeAll();
    expect(hub.clientCount()).toBe(0);
  });
});
