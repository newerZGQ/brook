import { promises as fs } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type {
  AgentSummary,
  BlueprintSummary,
  ComponentDetail,
  ComponentList,
  McpServerSummary,
  SkillSummary,
  WorkerPreset,
} from '@brook/contracts';
import { loadAppConfig, type ProductService } from '@brook/core';
import { buildApp } from '../src/app.js';
import { createService } from '../src/bootstrap.js';
import type { ConversationManager } from '../src/conversations.js';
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
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined);
  }
});

async function setup(): Promise<Harness> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-components-test-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const config = await loadAppConfig(dir);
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

async function writeInvalidWorkflow(appDataDir: string, id: string): Promise<void> {
  await fs.writeFile(
    path.join(appDataDir, 'workflows', `${id}.yaml`),
    [
      'schema: workflow-definition/v2',
      `id: ${id}`,
      `name: Broken Review Flow`,
      'revision: 1',
      'agents:',
      '  - missing-agent',
      'edges: []',
      'coordinator:',
      '  agent: fake',
      '  prompt: Diagnose failures.',
      '  timeout_seconds: 30',
      '  budget:',
      '    max_calls: 3',
      '',
    ].join('\n'),
    'utf8',
  );
}

async function seedOneOfEach(harness: Harness): Promise<void> {
  const blueprint = await harness.conversations.executeTool('brook_create', {
    kind: 'blueprints',
    value: {
      schema: 'blueprint/v2',
      id: 'delivery-pipeline',
      name: 'Delivery Pipeline',
      revision: 1,
      description: 'Delivery pipeline for requirements',
      segments: [{ key: 'main', workflow_id: 'requirements-development' }],
      handoffs: [],
    },
  });
  expect(blueprint).toBeTruthy();
  const skillRes = await harness.app.inject({
    method: 'POST',
    url: '/api/skills',
    payload: {
      skill: {
        schema: 'skill/v1',
        name: 'Review Checklist',
        description: 'Checklist for PRD review',
        instructions: 'Check every requirement.',
      },
    },
  });
  expect(skillRes.statusCode).toBe(200);
  const mcpRes = await harness.app.inject({
    method: 'POST',
    url: '/api/mcp-servers',
    payload: {
      server: {
        schema: 'mcp-server/v1',
        id: 'github',
        name: 'GitHub MCP',
        description: 'GitHub tools',
        transport: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: { GITHUB_TOKEN: 'GITHUB_TOKEN' },
      },
    },
  });
  expect(mcpRes.statusCode).toBe(200);
  const presetRes = await harness.app.inject({
    method: 'POST',
    url: '/api/worker-presets',
    payload: { name: 'alpha' },
  });
  expect(presetRes.statusCode).toBe(200);
}

async function getComponents(app: FastifyInstance, query = ''): Promise<ComponentList> {
  const res = await app.inject({ method: 'GET', url: `/api/components${query}` });
  expect(res.statusCode).toBe(200);
  return res.json() as ComponentList;
}

async function snapshotDir(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out[`dir:${path.relative(root, full)}`] = '';
        await walk(full);
      } else {
        const stat = await fs.stat(full);
        out[`file:${path.relative(root, full)}`] = `${stat.size}:${stat.mtimeMs}`;
      }
    }
  };
  await walk(root);
  return out;
}

describe('GET /api/components', () => {
  it('projects all 7 component types without duplicates (AC-1.1)', async () => {
    const harness = await setup();
    await seedOneOfEach(harness);
    const list = await getComponents(harness.app);
    const types = list.components.map((component) => component.type);
    expect(new Set(types)).toEqual(
      new Set(['blueprint', 'workflow', 'agent', 'skill', 'mcp', 'context', 'worker']),
    );
    expect(list.components.length).toBe(types.length);
    expect(list.total).toBe(list.components.length);
    expect(list.truncated).toBe(false);

    const [workflows, blueprints, agents, skills, servers, context, presets] =
      await Promise.all([
        harness.service.listWorkflows(),
        harness.service.listBlueprints(),
        harness.service.listAgents(),
        harness.service.listSkills(),
        harness.service.listMcpServers(),
        harness.service.getContext(),
        harness.service.listWorkerPresets(),
      ]);
    const count = (type: string) =>
      list.components.filter((component) => component.type === type).length;
    expect(count('workflow')).toBe(workflows.length);
    expect(count('blueprint')).toBe(blueprints.length);
    expect(count('agent')).toBe(agents.length);
    expect(count('skill')).toBe(skills.length);
    expect(count('mcp')).toBe(servers.length);
    expect(count('context')).toBe(1);
    expect(count('worker')).toBe(presets.length);
    expect(context.prompt).toBe('');
  });

  it('keeps workflow valid consistent with /api/workflows and sorts per type (AC-1.2)', async () => {
    const harness = await setup();
    await writeInvalidWorkflow(harness.appDataDir, 'broken-review-flow');
    const list = await getComponents(harness.app, '?type=workflow');
    expect(list.components.every((component) => component.type === 'workflow')).toBe(true);
    const workflows = (
      (await harness.app.inject({ method: 'GET', url: '/api/workflows' })).json() as {
        workflows: Array<{ id: string; validation: { valid: boolean }; name: string }>;
      }
    ).workflows;
    const validById = new Map(workflows.map((item) => [item.id, item.validation.valid]));
    for (const component of list.components) {
      if (component.type !== 'workflow') continue;
      expect(component.valid).toBe(validById.get(component.id));
    }
    const broken = list.components.find((item) => item.id === 'broken-review-flow');
    expect(broken).toBeTruthy();
    if (broken?.type === 'workflow') expect(broken.valid).toBe(false);
    // valid first, then name/id order within the same valid bucket.
    const sorted = list.components.slice().sort((a, b) => {
      const aValid = a.type === 'workflow' ? Number(a.valid) : 0;
      const bValid = b.type === 'workflow' ? Number(b.valid) : 0;
      return (
        bValid - aValid ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id)
      );
    });
    expect(list.components.map((item) => item.id)).toEqual(
      sorted.map((item) => item.id),
    );
  });

  it('rejects an unknown type with 400 bad_request (AC-1.3)', async () => {
    const harness = await setup();
    const res = await harness.app.inject({
      method: 'GET',
      url: '/api/components?type=unknown',
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe('bad_request');
  });

  it('filters by all whitespace-separated terms and returns an empty 200 (AC-1.4)', async () => {
    const harness = await setup();
    await seedOneOfEach(harness);
    const list = await getComponents(harness.app, '?q=delivery%20pipeline');
    expect(list.components.map((item) => item.id)).toEqual(['delivery-pipeline']);
    const none = await getComponents(harness.app, '?q=delivery%20nonexistent');
    expect(none).toEqual({ components: [], total: 0, truncated: false });
  });

  it('returns the Context singleton with empty prompt and paths (AC-1.5)', async () => {
    const harness = await setup();
    const list = await getComponents(harness.app, '?type=context');
    expect(list.components).toEqual([
      {
        type: 'context',
        id: 'context',
        name: 'Context',
        prompt: '',
        paths: [],
        appDataDir: harness.appDataDir,
      },
    ]);
    const detail = await harness.app.inject({
      method: 'GET',
      url: '/api/components/context/context',
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      type: 'context',
      id: 'context',
      name: 'Context',
      prompt: '',
      paths: [],
    });
  });

  it('agent detail matches /api/agents/:id and MCP never leaks secrets (AC-1.6)', async () => {
    const harness = await setup();
    await seedOneOfEach(harness);
    const secretRes = await harness.app.inject({
      method: 'POST',
      url: '/api/mcp-servers',
      payload: {
        server: {
          schema: 'mcp-server/v1',
          id: 'secret-mcp',
          name: 'Secret MCP',
          transport: 'streamable-http',
          url: 'https://example.com/mcp',
          headers: { 'X-Custom-Header': 'static-header-value' },
          credentials: { Authorization: { env: 'MCP_TOKEN', prefix: 'Bearer ' } },
        },
      },
    });
    expect(secretRes.statusCode).toBe(200);

    const agents = (
      (await harness.app.inject({ method: 'GET', url: '/api/agents' })).json() as {
        agents: AgentSummary[];
      }
    ).agents;
    const agent = agents[0];
    const detailRes = await harness.app.inject({
      method: 'GET',
      url: `/api/components/agent/${agent.id}`,
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json() as Record<string, unknown>;
    const raw = (
      (await harness.app.inject({ method: 'GET', url: `/api/agents/${agent.id}` })).json()
    ) as Record<string, unknown>;
    // AgentSummary omits the on-disk `schema` literal; every other definition
    // field is carried over with the same value.
    for (const [key, value] of Object.entries(raw)) {
      if (key === 'schema') continue;
      expect(detail[key]).toEqual(value);
    }
    expect(detail.usedByWorkflows).toBe(agent.usedByWorkflows);
    expect(detail.valid).toBe(agent.validation.valid);
    expect(detail).toHaveProperty('ai');
    expect(detail).toHaveProperty('validation');

    const mcpRes = await harness.app.inject({
      method: 'GET',
      url: '/api/components/mcp/secret-mcp',
    });
    expect(mcpRes.statusCode).toBe(200);
    const mcpText = mcpRes.body;
    expect(mcpText).not.toContain('static-header-value');
    expect(mcpText).not.toContain('credentials');
    expect(mcpText).not.toContain('headers');
    expect(mcpText).not.toContain('"env"');
    expect(mcpRes.json()).toMatchObject({
      type: 'mcp',
      id: 'secret-mcp',
      transport: 'streamable-http',
      envKeys: ['MCP_TOKEN'],
    });

    const listRes = await harness.app.inject({
      method: 'GET',
      url: '/api/components?type=mcp',
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body).not.toContain('static-header-value');
  });

  it('is read-only: no files are created or modified (AC-1.7)', async () => {
    const harness = await setup();
    await seedOneOfEach(harness);
    const before = await snapshotDir(harness.appDataDir);
    const res = await harness.app.inject({ method: 'GET', url: '/api/components' });
    expect(res.statusCode).toBe(200);
    const detail = await harness.app.inject({
      method: 'GET',
      url: '/api/components/workflow/requirements-development',
    });
    expect(detail.statusCode).toBe(200);
    const after = await snapshotDir(harness.appDataDir);
    expect(after).toEqual(before);
  });

  it('keeps a single invalid object in the list with valid=false (AC-1.8)', async () => {
    const harness = await setup();
    await writeInvalidWorkflow(harness.appDataDir, 'broken-review-flow');
    const list = await getComponents(harness.app, '?type=workflow');
    const broken = list.components.find((item) => item.id === 'broken-review-flow');
    expect(broken).toBeTruthy();
    if (broken?.type === 'workflow') expect(broken.valid).toBe(false);
    const detail = await harness.app.inject({
      method: 'GET',
      url: '/api/components/workflow/broken-review-flow',
    });
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as ComponentDetail).type).toBe('workflow');
    expect((detail.json() as { validation: { valid: boolean } }).validation.valid).toBe(false);
  });

  it('reads each library list method at most once per request', async () => {
    const harness = await setup();
    await seedOneOfEach(harness);
    const spies = [
      vi.spyOn(harness.service, 'listWorkflows'),
      vi.spyOn(harness.service, 'listBlueprints'),
      vi.spyOn(harness.service, 'listAgents'),
      vi.spyOn(harness.service, 'listSkills'),
      vi.spyOn(harness.service, 'listMcpServers'),
      vi.spyOn(harness.service, 'listWorkerPresets'),
      vi.spyOn(harness.service, 'getContext'),
    ];
    const res = await harness.app.inject({ method: 'GET', url: '/api/components' });
    expect(res.statusCode).toBe(200);
    for (const spy of spies) expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('applies limit, total and truncated, and validates limit bounds', async () => {
    const harness = await setup();
    await seedOneOfEach(harness);
    const all = await getComponents(harness.app);
    const limited = await getComponents(harness.app, '?limit=2');
    expect(limited.components).toHaveLength(2);
    expect(limited.total).toBe(all.total);
    expect(limited.truncated).toBe(true);

    for (const limit of ['0', '501']) {
      const res = await harness.app.inject({
        method: 'GET',
        url: `/api/components?limit=${limit}`,
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe('bad_request');
    }
  });

  it('returns detail per type, 404 for unknown ids and 400 for unknown types', async () => {
    const harness = await setup();
    await seedOneOfEach(harness);

    const blueprint = (await harness.service.listBlueprints()) as BlueprintSummary[];
    const bpRes = await harness.app.inject({
      method: 'GET',
      url: `/api/components/blueprint/${blueprint[0].id}`,
    });
    expect(bpRes.statusCode).toBe(200);
    expect(bpRes.json()).toMatchObject({
      type: 'blueprint',
      id: blueprint[0].id,
      workflowCount: 1,
      validation: { valid: true },
    });

    const skill = (await harness.service.listSkills()) as SkillSummary[];
    const skillRes = await harness.app.inject({
      method: 'GET',
      url: `/api/components/skill/${skill[0].id}`,
    });
    expect(skillRes.statusCode).toBe(200);
    expect(skillRes.json()).toMatchObject({
      type: 'skill',
      id: skill[0].id,
      usedByAgents: 0,
    });

    const mcp = (await harness.service.listMcpServers()) as McpServerSummary[];
    const mcpRes = await harness.app.inject({
      method: 'GET',
      url: `/api/components/mcp/${mcp[0].id}`,
    });
    expect(mcpRes.statusCode).toBe(200);
    expect(mcpRes.json()).toMatchObject({ type: 'mcp', envKeys: ['GITHUB_TOKEN'] });

    const presets = (await harness.service.listWorkerPresets()) as WorkerPreset[];
    const workerRes = await harness.app.inject({
      method: 'GET',
      url: `/api/components/worker/${presets[0].name}`,
    });
    expect(workerRes.statusCode).toBe(200);
    expect(workerRes.json()).toMatchObject({
      type: 'worker',
      id: presets[0].name,
      name: presets[0].name,
      online: false,
      instances: [],
    });

    const missing = await harness.app.inject({
      method: 'GET',
      url: '/api/components/workflow/ghost',
    });
    expect(missing.statusCode).toBe(404);
    expect((missing.json() as { error: { code: string } }).error.code).toBe('not_found');

    const contextMissing = await harness.app.inject({
      method: 'GET',
      url: '/api/components/context/other',
    });
    expect(contextMissing.statusCode).toBe(404);

    const badType = await harness.app.inject({
      method: 'GET',
      url: '/api/components/unknown/x',
    });
    expect(badType.statusCode).toBe(400);
    expect((badType.json() as { error: { code: string } }).error.code).toBe('bad_request');
  });
});
