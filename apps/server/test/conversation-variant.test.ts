import { mkdtemp, rm } from 'node:fs/promises';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';
import type { FastifyInstance } from 'fastify';
import type { AgentRuntimeRegistry } from '@brook/agent-runtime';
import { loadAppConfig, type ProductService } from '@brook/core';
import { buildApp } from '../src/app.js';
import { createService } from '../src/bootstrap.js';
import type { ConversationManager } from '../src/conversations.js';
import { SseHub } from '../src/sse.js';

interface Harness {
  app: FastifyInstance;
  service: ProductService;
  conversations: ConversationManager;
  runtimes: AgentRuntimeRegistry;
  appDataDir: string;
  close: () => Promise<void>;
}

interface VariantShape {
  id: string;
  status: 'draft' | 'saved';
  base: { id: string; name: string; revision: number };
  conversation_id: string;
  definition: { agents: string[]; edges: Array<{ from: string; to: string }> };
  agent_overrides: Array<Record<string, unknown>>;
  diff: {
    summary: string;
    added_agents: string[];
    gate_affected: boolean;
    cache_affected: boolean;
    added_agents_overrides: Array<{ agent_id: string; fields: string[] }>;
  };
  validation: { valid: boolean; errors: Array<{ code: string }> };
  content_sha256: string;
  base_agents: Array<{ id: string }>;
  saved_workflow?: { id: string; name: string; revision: number };
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined);
  }
});

const AGENTS = [
  {
    schema: 'agent/v1',
    id: 'intake',
    name: 'intake',
    revision: 2,
    pass_method: 'owner_submit',
    inputs: [{ path: 'inputs/brief.md', required: true, description: '' }],
    outputs: [],
    ai: { agent: 'fake', prompt: 'intake prompt', skills: [], mcp: [] },
  },
  {
    schema: 'agent/v1',
    id: 'draft',
    name: 'draft',
    revision: 1,
    pass_method: 'owner_submit',
    inputs: [],
    outputs: [],
    ai: { agent: 'fake', prompt: 'draft prompt', skills: [], mcp: [] },
  },
  {
    schema: 'agent/v1',
    id: 'prd-from-code',
    name: 'prd from code',
    revision: 1,
    pass_method: 'owner_submit',
    inputs: [{ path: 'inputs/prd-request.md', required: false, description: '' }],
    outputs: [],
    ai: { agent: 'fake', prompt: 'prd prompt', skills: [], mcp: [] },
  },
];

const QUICK_FEATURE = {
  schema: 'workflow-definition/v2',
  id: 'quick-feature',
  name: 'quick-feature',
  revision: 5,
  agents: ['intake', 'draft'],
  edges: [{ from: 'intake', to: 'draft' }],
  coordinator: { agent: 'fake', prompt: 'coordinator prompt', budget: { max_calls: 3 } },
};

const BUGFIX = {
  schema: 'workflow-definition/v2',
  id: 'bugfix',
  name: 'bugfix',
  revision: 11,
  agents: ['intake'],
  edges: [],
  coordinator: { agent: 'fake', prompt: 'bugfix coordinator' },
};

async function seedLibrary(appDataDir: string): Promise<void> {
  await fs.mkdir(path.join(appDataDir, 'agents'), { recursive: true });
  await fs.mkdir(path.join(appDataDir, 'workflows'), { recursive: true });
  for (const agent of AGENTS) {
    await fs.writeFile(
      path.join(appDataDir, 'agents', `${agent.id}.yaml`),
      YAML.stringify(agent),
    );
  }
  for (const workflow of [QUICK_FEATURE, BUGFIX]) {
    await fs.writeFile(
      path.join(appDataDir, 'workflows', `${workflow.id}.yaml`),
      YAML.stringify(workflow),
    );
  }
}

async function setup(existingDir?: string): Promise<Harness> {
  const dir = existingDir ?? (await mkdtemp(path.join(os.tmpdir(), 'brook-variant-test-')));
  if (!existingDir) {
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
  }
  const config = await loadAppConfig(dir);
  const hub = new SseHub();
  const { service, conversations, runtimes } = await createService({
    appDataDir: dir,
    config,
    hub,
    toolApiBase: 'http://127.0.0.1:1',
    log: () => undefined,
  });
  const { app } = await buildApp({ service, hub, conversations });
  if (!existingDir) await seedLibrary(dir);
  let closed = false;
  const harness: Harness = {
    app,
    service,
    conversations,
    runtimes,
    appDataDir: dir,
    close: async () => {
      if (closed) return;
      closed = true;
      await conversations.shutdown().catch(() => undefined);
      await app.close().catch(() => undefined);
      await service.shutdown().catch(() => undefined);
    },
  };
  cleanups.push(harness.close);
  return harness;
}

function call<T>(
  harness: Harness,
  name: string,
  args: Record<string, unknown>,
  conversationId: string,
): Promise<T> {
  return harness.conversations.executeTool(name, args, { conversationId }) as Promise<T>;
}

async function createConversation(harness: Harness): Promise<string> {
  const res = await harness.app.inject({
    method: 'POST',
    url: '/api/conversations',
    payload: { runtime: 'fake', model: 'fake-chat' },
  });
  expect(res.statusCode).toBe(200);
  return (res.json() as { id: string }).id;
}

async function bind(harness: Harness, conversationId: string, id: string): Promise<void> {
  await harness.conversations.setTarget(conversationId, {
    kind: 'workflow',
    id,
    source: 'manual',
  });
}

async function variantFile(harness: Harness, conversationId: string, variantId: string): Promise<string> {
  return path.join(
    harness.appDataDir,
    'conversations',
    conversationId,
    'variants',
    `${variantId}.yaml`,
  );
}

async function createVariant(
  harness: Harness,
  conversationId: string,
  patch?: Record<string, unknown>,
  baseWorkflowId = 'quick-feature',
): Promise<VariantShape> {
  const result = await call<{ variant: VariantShape }>(
    harness,
    'brook_workflow_variant',
    {
      action: 'create',
      baseWorkflowId,
      ...(patch ? { patch } : {}),
    },
    conversationId,
  );
  return result.variant;
}

async function librarySnapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const kind of ['workflows', 'agents']) {
    const names = (await fs.readdir(path.join(dir, kind))).sort();
    for (const name of names) {
      if (!name.endsWith('.yaml')) continue;
      out[`${kind}/${name}`] = await fs.readFile(path.join(dir, kind, name), 'utf8');
    }
  }
  return out;
}

async function projectDirs(harness: Harness): Promise<string[]> {
  return (await harness.service.listProjects()).map((project) => project.id).sort();
}

describe('temporary workflow variants (FR-1 / FR-5)', () => {
  it('creates a variant without touching the library (AC-1 / AC-3)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    const before = await librarySnapshot(h.appDataDir);

    const { variant, base_status } = await call<{
      variant: VariantShape;
      base_status: { outdated: boolean; base_revision: number };
    }>(
      h,
      'brook_workflow_variant',
      {
        action: 'create',
        baseWorkflowId: 'quick-feature',
        baseRevision: 5,
        patch: {
          add_agents: ['prd-from-code'],
          add_edges: [{ from: 'draft', to: 'prd-from-code' }],
          coordinator: { prompt: 'variant coordinator prompt' },
        },
      },
      conv,
    );
    expect(variant.base).toEqual({ id: 'quick-feature', name: 'quick-feature', revision: 5 });
    expect(variant.validation.valid).toBe(true);
    expect(variant.diff.added_agents).toEqual(['prd-from-code']);
    expect(variant.diff.summary).toContain('+1 节点 prd-from-code');
    expect(variant.diff.summary).toContain('coordinator.prompt 已改');
    expect(variant.diff.gate_affected).toBe(false);
    expect(variant.base_agents.map((agent) => agent.id)).toEqual([
      'intake',
      'draft',
      'prd-from-code',
    ]);
    expect(base_status.base_revision).toBe(5);
    expect(base_status.outdated).toBe(false);

    // The library is byte-identical and the variant file lives in the conversation directory.
    expect(await librarySnapshot(h.appDataDir)).toEqual(before);
    const file = await variantFile(h, conv, variant.id);
    const onDisk = YAML.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
    expect(onDisk.schema).toBe('workflow-variant/v1');

    const listed = await call<{ variants: Array<{ id: string; summary: string }> }>(
      h,
      'brook_workflow_variant',
      { action: 'list' },
      conv,
    );
    expect(listed.variants.map((v) => v.id)).toEqual([variant.id]);
    expect(listed.variants[0].summary).toBe(variant.diff.summary);

    const fetched = await call<{ variant: VariantShape }>(
      h,
      'brook_workflow_variant',
      { action: 'get', variantId: variant.id },
      conv,
    );
    expect(fetched.variant.diff).toEqual(variant.diff);
    expect(fetched.variant.validation).toEqual(variant.validation);
  });

  it('rejects invalid variants with the library error codes and writes nothing (AC-2)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await expect(
      call(
        h,
        'brook_workflow_variant',
        {
          action: 'create',
          baseWorkflowId: 'quick-feature',
          patch: { add_edges: [{ from: 'draft', to: 'intake' }] },
        },
        conv,
      ),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: {
        reason: 'variant_invalid',
        errors: expect.arrayContaining([expect.objectContaining({ code: 'cycle_or_invalid_graph' })]),
      },
    });
    await expect(
      call(
        h,
        'brook_workflow_variant',
        {
          action: 'create',
          baseWorkflowId: 'quick-feature',
          patch: { add_agents: ['ghost-agent'] },
        },
        conv,
      ),
    ).rejects.toMatchObject({
      details: {
        reason: 'variant_invalid',
        errors: expect.arrayContaining([expect.objectContaining({ code: 'agent_ref_missing' })]),
      },
    });
    const variantsDir = path.join(h.appDataDir, 'conversations', conv, 'variants');
    const files = await fs.readdir(variantsDir).catch(() => []);
    expect(files).toEqual([]);

    await expect(
      call(
        h,
        'brook_workflow_variant',
        { action: 'create', baseWorkflowId: 'quick-feature', baseRevision: 4 },
        conv,
      ),
    ).rejects.toMatchObject({ code: 'state_conflict', details: { reason: 'variant_base_revision_mismatch' } });
  });

  it('applies override prune-on-update rules (R-15)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    const variant = await createVariant(h, conv, {
      agent_overrides: [{ agent_id: 'intake', pass_method: 'ai_ready' }],
    });
    expect(variant.agent_overrides).toHaveLength(1);
    // Update with remove_agents but no explicit agent_overrides: inherited override is pruned.
    const updated = await call<{ variant: VariantShape }>(
      h,
      'brook_workflow_variant',
      {
        action: 'update',
        variantId: variant.id,
        patch: { remove_agents: ['intake'] },
      },
      conv,
    );
    expect(updated.variant.agent_overrides).toEqual([]);
    expect(updated.variant.definition.agents).toEqual(['draft']);

    // The same patch with an explicit override for a removed agent still fails.
    await expect(
      call(
        h,
        'brook_workflow_variant',
        {
          action: 'update',
          variantId: variant.id,
          patch: {
            remove_agents: ['draft'],
            agent_overrides: [{ agent_id: 'draft', pass_method: 'ai_ready' }],
          },
        },
        conv,
      ),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: {
        reason: 'variant_invalid',
        errors: expect.arrayContaining([
          expect.objectContaining({ code: 'variant_override_unknown_agent' }),
        ]),
      },
    });
  });

  it('treats another conversation’s variant as not found (AC-14)', async () => {
    const h = await setup();
    const a = await createConversation(h);
    const b = await createConversation(h);
    const variant = await createVariant(h, a, { add_agents: ['prd-from-code'] });
    await expect(
      call(h, 'brook_workflow_variant', { action: 'get', variantId: variant.id }, b),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'variant_not_found' },
    });
    await bind(h, b, 'quick-feature');
    await expect(
      call(
        h,
        'brook_project_start',
        { variantId: variant.id, name: 'cross', files: [] },
        b,
      ),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'variant_not_found' },
    });
    expect(await projectDirs(h)).toEqual([]);
  });
});

describe('project creation from a variant (FR-2 / FR-3 / FR-4 / FR-9)', () => {
  it('starts a project from the variant and freezes the snapshot (AC-4 / AC-16 / AC-18)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const before = await librarySnapshot(h.appDataDir);
    const variant = await createVariant(h, conv, {
      add_agents: ['prd-from-code'],
      add_edges: [{ from: 'draft', to: 'prd-from-code' }],
      coordinator: { prompt: 'variant coordinator prompt' },
    });

    const started = await call<{ project_id: string; created: boolean; action: string }>(
      h,
      'brook_project_start',
      {
        variantId: variant.id,
        name: 'Variant project',
        files: [{ path: 'inputs/brief.md', content: 'the brief' }],
      },
      conv,
    );
    expect(started.created).toBe(true);
    expect(started.action).toBe('created_and_started');

    const projectDir = path.join(h.appDataDir, 'projects', started.project_id);
    const workflow = YAML.parse(
      await fs.readFile(path.join(projectDir, 'progress', 'workflow.yaml'), 'utf8'),
    ) as { agents: Array<{ id: string }>; coordinators: Array<{ prompt: string }> };
    expect(workflow.agents.map((agent) => agent.id)).toEqual(['intake', 'draft', 'prd-from-code']);
    expect(workflow.coordinators[0].prompt).toBe('variant coordinator prompt');

    const meta = YAML.parse(
      await fs.readFile(path.join(projectDir, 'progress', 'project.yaml'), 'utf8'),
    ) as {
      source: {
        segments: Array<{
          workflow: { id: string; name: string; revision: number };
          variant?: { id: string; conversation_id: string; gate_affected: boolean; diff: { summary: string } };
        }>;
      };
    };
    expect(meta.source.segments[0].workflow).toEqual({
      id: 'quick-feature',
      name: 'quick-feature',
      revision: 5,
    });
    expect(meta.source.segments[0].variant?.id).toBe(variant.id);
    expect(meta.source.segments[0].variant?.conversation_id).toBe(conv);
    expect(meta.source.segments[0].variant?.gate_affected).toBe(false);
    expect(meta.source.segments[0].variant?.diff.summary).toContain('+1 节点 prd-from-code');

    // project.created event carries the same source block.
    const eventsRaw = await fs.readFile(path.join(projectDir, 'progress', 'events.jsonl'), 'utf8');
    const firstEvent = JSON.parse(eventsRaw.split('\n')[0]) as {
      type: string;
      data: { source: { segments: Array<{ variant?: { id: string } }> } };
    };
    expect(firstEvent.type).toBe('project.created');
    expect(firstEvent.data.source.segments[0].variant?.id).toBe(variant.id);

    // HTTP project endpoints expose the same variant block.
    const detail = await h.app.inject({ method: 'GET', url: `/api/projects/${started.project_id}` });
    expect(detail.statusCode).toBe(200);
    const detailJson = detail.json() as {
      project: { source: { segments: Array<{ variant?: { id: string } }> } };
      variant_base_status?: Record<string, Array<{ outdated: boolean }>>;
    };
    expect(detailJson.project.source.segments[0].variant?.id).toBe(variant.id);
    expect(detailJson.variant_base_status?.[started.project_id]?.[0]?.outdated).toBe(false);
    const list = await h.app.inject({ method: 'GET', url: '/api/projects' });
    const listJson = list.json() as {
      projects: Array<{ id: string }>;
      variant_base_status?: Record<string, Array<{ outdated: boolean }>>;
    };
    expect(listJson.variant_base_status?.[started.project_id]).toHaveLength(1);

    // The library stays byte-identical and the variant stays draft.
    expect(await librarySnapshot(h.appDataDir)).toEqual(before);
  });

  it('requires entry inputs computed from the variant-resolved agents (AC-5)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, {
      agent_overrides: [
        {
          agent_id: 'intake',
          inputs: [{ path: 'inputs/prd-request.md', required: true, description: '' }],
        },
      ],
    });
    const before = await projectDirs(h);
    await expect(
      call(
        h,
        'brook_project_start',
        {
          variantId: variant.id,
          name: 'Missing input',
          files: [{ path: 'inputs/brief.md', content: 'brief only' }],
        },
        conv,
      ),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'input_missing' },
    });
    expect(await projectDirs(h)).toEqual(before);
  });

  it('rejects a corrupted (invalid) variant at start without creating a project (AC-7)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const file = await variantFile(h, conv, variant.id);
    const raw = YAML.parse(await fs.readFile(file, 'utf8')) as {
      definition: { edges: Array<{ from: string; to: string }> };
    };
    raw.definition.edges.push({ from: 'draft', to: 'intake' });
    await fs.writeFile(file, YAML.stringify(raw));
    const before = await projectDirs(h);
    await expect(
      call(
        h,
        'brook_project_start',
        { variantId: variant.id, name: 'Broken', files: [{ path: 'inputs/brief.md', content: 'x' }] },
        conv,
      ),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'variant_invalid' },
    });
    expect(await projectDirs(h)).toEqual(before);
  });

  it('replays the same project for repeated identical calls and creates new ones for new variants (AC-9 / AC-10)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variantA = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const variantB = await createVariant(h, conv, { add_agents: ['prd-from-code'], description: 'second' });
    const args = {
      variantId: variantA.id,
      name: 'Replay project',
      files: [{ path: 'inputs/brief.md', content: 'x' }],
    };
    const first = await call<{ project_id: string }>(h, 'brook_project_start', args, conv);
    const replay = await call<{ project_id: string }>(h, 'brook_project_start', args, conv);
    expect(replay.project_id).toBe(first.project_id);
    expect(await projectDirs(h)).toHaveLength(1);

    const second = await call<{ project_id: string }>(
      h,
      'brook_project_start',
      { ...args, variantId: variantB.id },
      conv,
    );
    expect(second.project_id).not.toBe(first.project_id);
    expect(await projectDirs(h)).toHaveLength(2);
  });

  it('enforces the conversation target rules (AC-11 / AC-12 / AC-13)', async () => {
    const h = await setup();
    const unbound = await createConversation(h);
    const unboundVariant = await createVariant(h, unbound, { add_agents: ['prd-from-code'] });
    await expect(
      call(
        h,
        'brook_project_start',
        { variantId: unboundVariant.id, name: 'x', files: [{ path: 'inputs/brief.md', content: 'x' }] },
        unbound,
      ),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'target_unbound' },
    });

    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const bugfixVariant = await createVariant(h, conv, undefined, 'bugfix');
    await expect(
      call(
        h,
        'brook_project_start',
        { variantId: bugfixVariant.id, name: 'x', files: [{ path: 'inputs/brief.md', content: 'x' }] },
        conv,
      ),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'target_mismatch' },
    });

    const quickVariant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    await h.service.deleteWorkflow('quick-feature');
    await expect(
      call(
        h,
        'brook_project_start',
        { variantId: quickVariant.id, name: 'x', files: [{ path: 'inputs/brief.md', content: 'x' }] },
        conv,
      ),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'target_unavailable' },
    });
    expect(await projectDirs(h)).toEqual([]);
  });

  it('requires confirmGateChange for gate-affecting variants (AC-37 / AC-38 / AC-39)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const promptOnly = await createVariant(h, conv, {
      coordinator: { prompt: 'only prompt' },
    });
    expect(promptOnly.diff.gate_affected).toBe(false);

    const gateVariant = await createVariant(h, conv, {
      add_agents: ['prd-from-code'],
      agent_overrides: [{ agent_id: 'prd-from-code', pass_method: 'ai_ready' }],
    });
    expect(gateVariant.diff.gate_affected).toBe(true);
    expect(gateVariant.diff.added_agents_overrides).toEqual([
      { agent_id: 'prd-from-code', fields: ['pass_method'], base_revision: 1 },
    ]);

    const args = {
      variantId: gateVariant.id,
      name: 'Gate project',
      files: [{ path: 'inputs/brief.md', content: 'x' }],
    };
    await expect(call(h, 'brook_project_start', args, conv)).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'variant_gate_change_unconfirmed' },
    });
    expect(await projectDirs(h)).toEqual([]);

    const created = await call<{ project_id: string }>(
      h,
      'brook_project_start',
      { ...args, confirmGateChange: true },
      conv,
    );
    const meta = YAML.parse(
      await fs.readFile(
        path.join(h.appDataDir, 'projects', created.project_id, 'progress', 'project.yaml'),
        'utf8',
      ),
    ) as {
      source: { segments: Array<{ variant?: { gate_affected: boolean; owner_confirmed: boolean } }> };
    };
    expect(meta.source.segments[0].variant?.gate_affected).toBe(true);
    expect(meta.source.segments[0].variant?.owner_confirmed).toBe(true);

    // A non gate-affecting variant needs no confirmation.
    const simple = await call<{ project_id: string }>(
      h,
      'brook_project_start',
      { variantId: promptOnly.id, name: 'Prompt project', files: [{ path: 'inputs/brief.md', content: 'x' }] },
      conv,
    );
    expect(simple.project_id).toBeTruthy();
  });

  it('never touches an existing library project when creating a variant project (AC-6)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const baseProject = await h.app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Base project', workflowId: 'quick-feature' },
    });
    expect(baseProject.statusCode).toBe(200);
    const baseId = (baseProject.json() as { project: { id: string } }).project.id;
    const dir = path.join(h.appDataDir, 'projects', baseId);
    const before = {
      workflow: await fs.readFile(path.join(dir, 'progress', 'workflow.yaml'), 'utf8'),
      meta: YAML.parse(await fs.readFile(path.join(dir, 'progress', 'project.yaml'), 'utf8')) as {
        source: unknown;
        workflow_sha256: string;
      },
    };
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    await call(
      h,
      'brook_project_start',
      { variantId: variant.id, name: 'Variant project', files: [{ path: 'inputs/brief.md', content: 'x' }] },
      conv,
    );
    await h.service.updateWorkflow('quick-feature', { ...QUICK_FEATURE, revision: 5 });
    expect(await fs.readFile(path.join(dir, 'progress', 'workflow.yaml'), 'utf8')).toBe(before.workflow);
    const after = YAML.parse(
      await fs.readFile(path.join(dir, 'progress', 'project.yaml'), 'utf8'),
    ) as { source: unknown; workflow_sha256: string; corrupt?: boolean };
    expect(after.source).toEqual(before.meta.source);
    expect(after.workflow_sha256).toBe(before.meta.workflow_sha256);
    const detail = await h.app.inject({ method: 'GET', url: `/api/projects/${baseId}` });
    expect((detail.json() as { corrupt: boolean }).corrupt).toBe(false);
  });
});

describe('variant persistence and listing (FR-5 / FR-4 AC-19..AC-23)', () => {
  it('keeps variants and project source across a restart (AC-19 / AC-21)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const started = await call<{ project_id: string }>(
      h,
      'brook_project_start',
      { variantId: variant.id, name: 'Restart project', files: [{ path: 'inputs/brief.md', content: 'x' }] },
      conv,
    );
    await h.close();

    const h2 = await setup(h.appDataDir);
    const list = await h2.app.inject({ method: 'GET', url: `/api/conversations/${conv}/variants` });
    expect(list.statusCode).toBe(200);
    const listJson = list.json() as { variants: Array<{ id: string; base: unknown; summary: string }> };
    expect(listJson.variants[0].id).toBe(variant.id);
    expect(listJson.variants[0].base).toEqual(variant.base);
    expect(listJson.variants[0].summary).toBe(variant.diff.summary);

    const detail = await h2.app.inject({ method: 'GET', url: `/api/projects/${started.project_id}` });
    expect(detail.statusCode).toBe(200);
    const detailJson = detail.json() as {
      project: { source: { segments: Array<{ variant?: { id: string } }> } };
    };
    expect(detailJson.project.source.segments[0].variant?.id).toBe(variant.id);
  });

  it('exposes variants in the conversation detail and list (AC-23)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const detail = await h.app.inject({ method: 'GET', url: `/api/conversations/${conv}` });
    const detailJson = detail.json() as {
      variants?: Array<{ id: string; base: { id: string; revision: number }; summary: string }>;
    };
    expect(detailJson.variants?.[0].id).toBe(variant.id);
    expect(detailJson.variants?.[0].base.revision).toBe(5);
    expect(detailJson.variants?.[0].summary).toBe(variant.diff.summary);

    const list = await h.app.inject({ method: 'GET', url: '/api/conversations' });
    const listJson = list.json() as {
      conversations: Array<{ id: string; variants?: Array<{ id: string; base: { name: string; revision: number } }> }>;
    };
    const row = listJson.conversations.find((item) => item.id === conv);
    expect(row?.variants?.[0]?.id).toBe(variant.id);
    expect(row?.variants?.[0]?.base.name).toBe('quick-feature');
    expect(row?.variants?.[0]?.base.revision).toBe(5);
  });

  it('reports base drift when the library workflow is updated (AC-20)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const started = await call<{ project_id: string }>(
      h,
      'brook_project_start',
      { variantId: variant.id, name: 'Drift project', files: [{ path: 'inputs/brief.md', content: 'x' }] },
      conv,
    );
    const updated = await h.service.updateWorkflow('quick-feature', { ...QUICK_FEATURE, revision: 5 });
    expect(updated.revision).toBe(6);

    const fetched = await call<{ variant: VariantShape; base_status: { outdated: boolean; current_revision: number } }>(
      h,
      'brook_workflow_variant',
      { action: 'get', variantId: variant.id },
      conv,
    );
    expect(fetched.base_status.outdated).toBe(true);
    expect(fetched.base_status.current_revision).toBe(6);
    expect(fetched.variant.diff.summary).toBe(variant.diff.summary);

    const project = await h.app.inject({ method: 'GET', url: `/api/projects/${started.project_id}` });
    const projectJson = project.json() as {
      variant_base_status?: Record<string, Array<{ outdated: boolean; current_revision: number }>>;
    };
    expect(projectJson.variant_base_status?.[started.project_id]?.[0]?.outdated).toBe(true);
    expect(projectJson.variant_base_status?.[started.project_id]?.[0]?.current_revision).toBe(6);
  });

  it('keeps the project readable and running after its conversation is deleted (AC-22)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const started = await call<{ project_id: string }>(
      h,
      'brook_project_start',
      { variantId: variant.id, name: 'Orphan project', files: [{ path: 'inputs/brief.md', content: 'x' }] },
      conv,
    );
    const deleted = await h.app.inject({
      method: 'DELETE',
      url: `/api/conversations/${conv}`,
      payload: {},
    });
    expect(deleted.statusCode).toBe(200);
    const variantsDir = path.join(h.appDataDir, 'conversations', conv, 'variants');
    expect(await fs.readdir(variantsDir).catch(() => [])).toEqual([]);

    const detail = await h.app.inject({ method: 'GET', url: `/api/projects/${started.project_id}` });
    expect(detail.statusCode).toBe(200);
    const detailJson = detail.json() as {
      project: { source: { segments: Array<{ variant?: { id: string } }> } };
    };
    expect(detailJson.project.source.segments[0].variant?.id).toBe(variant.id);
  });
});

describe('save variant as a new workflow (FR-6)', () => {
  it('creates a new workflow r1, keeps the base intact and rebinds the conversation (AC-24)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const before = await librarySnapshot(h.appDataDir);
    const variant = await createVariant(h, conv, {
      add_agents: ['prd-from-code'],
      add_edges: [{ from: 'draft', to: 'prd-from-code' }],
      coordinator: { prompt: 'variant coordinator prompt' },
    });

    const saved = await call<{
      workflow: { id: string; name: string; revision: number; agents: string[] };
      new_agents: unknown[];
      already_saved: boolean;
      variant: VariantShape;
    }>(h, 'brook_save_variant_as_workflow', { variantId: variant.id, name: 'quick-feature (variant)' }, conv);
    expect(saved.already_saved).toBe(false);
    expect(saved.workflow.name).toBe('quick-feature (variant)');
    expect(saved.workflow.id).toBe('quick-feature-variant');
    expect(saved.workflow.revision).toBe(1);
    expect(saved.workflow.agents).toEqual(['intake', 'draft', 'prd-from-code']);
    expect(saved.new_agents).toEqual([]);
    expect(saved.variant.status).toBe('saved');
    expect(saved.variant.saved_workflow).toEqual({
      id: 'quick-feature-variant',
      name: 'quick-feature (variant)',
      revision: 1,
    });

    const after = await librarySnapshot(h.appDataDir);
    expect(after['workflows/quick-feature.yaml']).toBe(before['workflows/quick-feature.yaml']);
    expect(after['workflows/quick-feature-variant.yaml']).toBeTruthy();

    const detail = await h.app.inject({ method: 'GET', url: `/api/conversations/${conv}` });
    const detailJson = detail.json() as {
      target?: { kind: string; id: string; name: string };
    };
    expect(detailJson.target?.id).toBe('quick-feature-variant');
    const history = await fs.readFile(
      path.join(h.appDataDir, 'conversations', conv, 'target_history.jsonl'),
      'utf8',
    );
    const last = JSON.parse(history.trim().split('\n').at(-1)!) as {
      to: { id: string };
      source: string;
    };
    expect(last.to.id).toBe('quick-feature-variant');
    expect(last.source).toBe('generated');
  });

  it('creates a new library agent for an overridden agent without touching the original (AC-25)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const before = await librarySnapshot(h.appDataDir);
    const variant = await createVariant(h, conv, {
      agent_overrides: [
        {
          agent_id: 'intake',
          inputs: [{ path: 'inputs/prd-request.md', required: true, description: 'brief' }],
          pass_method: 'ai_ready',
          ai: { prompt: 'overridden prompt' },
        },
      ],
    });
    const saved = await call<{
      workflow: { agents: string[] };
      new_agents: Array<{ id: string; name: string; revision: number; pass_method: string; ai: { prompt: string } }>;
    }>(h, 'brook_save_variant_as_workflow', { variantId: variant.id }, conv);
    expect(saved.new_agents).toHaveLength(1);
    const created = saved.new_agents[0];
    expect(created.id).toBe('intake-variant');
    expect(created.name).toBe('intake (variant)');
    expect(created.revision).toBe(1);
    expect(created.pass_method).toBe('ai_ready');
    expect(created.ai.prompt).toBe('overridden prompt');
    expect(saved.workflow.agents).toEqual(['intake-variant', 'draft']);
    const after = await librarySnapshot(h.appDataDir);
    expect(after['agents/intake.yaml']).toBe(before['agents/intake.yaml']);
    expect(after['agents/intake-variant.yaml']).toBeTruthy();
    // The default workflow name is derived from the base name.
    expect(after['workflows/quick-feature-variant.yaml']).toBeTruthy();
  });

  it('is idempotent and reports a deleted saved workflow (AC-26 / R-19)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const first = await call<{ workflow: { id: string } }>(
      h,
      'brook_save_variant_as_workflow',
      { variantId: variant.id },
      conv,
    );
    const countBefore = Object.keys(await librarySnapshot(h.appDataDir)).length;
    const second = await call<{
      already_saved: boolean;
      workflow: { id: string };
      saved_workflow_missing?: boolean;
      new_agents: unknown[];
    }>(h, 'brook_save_variant_as_workflow', { variantId: variant.id }, conv);
    expect(second.already_saved).toBe(true);
    expect(second.workflow.id).toBe(first.workflow.id);
    expect(second.new_agents).toEqual([]);
    expect(Object.keys(await librarySnapshot(h.appDataDir)).length).toBe(countBefore);

    await h.service.deleteWorkflow(first.workflow.id);
    const third = await call<{
      already_saved: boolean;
      workflow: unknown;
      saved_workflow_missing?: boolean;
    }>(h, 'brook_save_variant_as_workflow', { variantId: variant.id }, conv);
    expect(third.already_saved).toBe(true);
    expect(third.workflow).toBeNull();
    expect(third.saved_workflow_missing).toBe(true);
  });

  it('rejects a colliding name without side effects (AC-27)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const before = await librarySnapshot(h.appDataDir);
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/conversations/${conv}/variants/${variant.id}/save-as-workflow`,
      payload: { name: 'bugfix' },
    });
    expect(res.statusCode).toBe(400);
    expect(await librarySnapshot(h.appDataDir)).toEqual(before);
    const detail = await h.app.inject({ method: 'GET', url: `/api/conversations/${conv}` });
    expect((detail.json() as { target?: { id: string } }).target?.id).toBe('quick-feature');
    const got = await call<{ variant: VariantShape }>(
      h,
      'brook_workflow_variant',
      { action: 'get', variantId: variant.id },
      conv,
    );
    expect(got.variant.status).toBe('draft');
  });

  it('does not rewrite an existing project when the variant is saved (AC-28)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const created = await call<{ project: { id: string } }>(
      h,
      'brook_create_project',
      { variantId: variant.id, name: 'Frozen project' },
      conv,
    );
    const projectMetaPath = path.join(
      h.appDataDir,
      'projects',
      created.project.id,
      'progress',
      'project.yaml',
    );
    const before = YAML.parse(await fs.readFile(projectMetaPath, 'utf8')) as {
      source: unknown;
      workflow_sha256: string;
      revision: number;
    };
    await call(h, 'brook_save_variant_as_workflow', { variantId: variant.id }, conv);
    const after = YAML.parse(await fs.readFile(projectMetaPath, 'utf8')) as {
      source: unknown;
      workflow_sha256: string;
      revision: number;
    };
    expect(after.source).toEqual(before.source);
    expect(after.workflow_sha256).toBe(before.workflow_sha256);
    expect(after.revision).toBe(before.revision);
    const detail = await h.app.inject({ method: 'GET', url: `/api/conversations/${conv}` });
    const detailJson = detail.json() as {
      variants?: Array<{ status: string; saved_workflow?: { name: string; revision: number } }>;
    };
    expect(detailJson.variants?.[0]?.status).toBe('saved');
    expect(detailJson.variants?.[0]?.saved_workflow?.revision).toBe(1);
  });

  it('recovers from a pending_save intent and refuses ambiguous recovery (R-17)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const file = await variantFile(h, conv, variant.id);
    const raw = YAML.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
    raw.pending_save = {
      workflow_name: 'quick-feature (variant)',
      agent_names: [],
      at: new Date().toISOString(),
    };
    await fs.writeFile(file, YAML.stringify(raw));

    // 1) Nothing in the library yet -> intent cleared, normal save.
    const normal = await call<{ already_saved: boolean; recovered?: boolean }>(
      h,
      'brook_save_variant_as_workflow',
      { variantId: variant.id },
      conv,
    );
    expect(normal.already_saved).toBe(false);
    expect(normal.recovered).toBeUndefined();

    // Build a fresh variant and simulate "library write finished, saved not recorded".
    const variant2 = await createVariant(h, conv, { add_agents: ['prd-from-code'], description: 'two' });
    const created = await h.service.createWorkflow({
      schema: 'workflow-definition/v2',
      name: 'quick-feature (variant 2)',
      revision: 1,
      agents: ['intake', 'draft'],
      edges: [{ from: 'intake', to: 'draft' }],
      coordinator: { agent: 'fake', prompt: 'x' },
    });
    const file2 = await variantFile(h, conv, variant2.id);
    const raw2 = YAML.parse(await fs.readFile(file2, 'utf8')) as Record<string, unknown>;
    raw2.pending_save = {
      workflow_name: created.name,
      agent_names: [],
      at: new Date().toISOString(),
    };
    await fs.writeFile(file2, YAML.stringify(raw2));
    const before = Object.keys(await librarySnapshot(h.appDataDir)).length;
    const recovered = await call<{
      already_saved: boolean;
      recovered?: boolean;
      workflow: { id: string } | null;
    }>(h, 'brook_save_variant_as_workflow', { variantId: variant2.id }, conv);
    expect(recovered.already_saved).toBe(true);
    expect(recovered.recovered).toBe(true);
    expect(recovered.workflow?.id).toBe(created.id);
    expect(Object.keys(await librarySnapshot(h.appDataDir)).length).toBe(before);

    // 2) Ambiguous: two library workflows share the pending name.
    const variant3 = await createVariant(h, conv, { add_agents: ['prd-from-code'], description: 'three' });
    await h.service.createWorkflow({
      schema: 'workflow-definition/v2',
      name: 'ambiguous-name',
      revision: 1,
      agents: ['intake', 'draft'],
      edges: [{ from: 'intake', to: 'draft' }],
      coordinator: { agent: 'fake', prompt: 'x' },
    });
    await fs.writeFile(
      path.join(h.appDataDir, 'workflows', 'ambiguous-2.yaml'),
      YAML.stringify({
        schema: 'workflow-definition/v2',
        id: 'ambiguous-2',
        name: 'ambiguous-name',
        revision: 1,
        agents: ['intake', 'draft'],
        edges: [{ from: 'intake', to: 'draft' }],
        coordinator: { agent: 'fake', prompt: 'x' },
      }),
    );
    const file3 = await variantFile(h, conv, variant3.id);
    const raw3 = YAML.parse(await fs.readFile(file3, 'utf8')) as Record<string, unknown>;
    raw3.pending_save = { workflow_name: 'ambiguous-name', agent_names: [], at: new Date().toISOString() };
    await fs.writeFile(file3, YAML.stringify(raw3));
    await expect(
      call(h, 'brook_save_variant_as_workflow', { variantId: variant3.id }, conv),
    ).rejects.toMatchObject({
      code: 'state_conflict',
      details: { reason: 'variant_save_recovery_ambiguous' },
    });
  });

  it('compensates a failed record of the saved status and leaves no library leftovers (R-17)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const before = await librarySnapshot(h.appDataDir);
    const variant = await createVariant(h, conv, {
      add_agents: ['prd-from-code'],
      agent_overrides: [{ agent_id: 'intake', pass_method: 'ai_ready' }],
    });
    const file = await variantFile(h, conv, variant.id);

    // Make the atomicWrite that records `status: saved` (the second write of
    // this variant file) fail. The `pending_save` write (first) and the
    // compensation write (third) still succeed.
    const realOpen = fs.open.bind(fs);
    let variantFileOpens = 0;
    const openSpy = vi.spyOn(fs, 'open').mockImplementation(((
      target: unknown,
      ...rest: unknown[]
    ) => {
      if (
        typeof target === 'string' &&
        path.basename(target).startsWith(`.tmp-${variant.id}.yaml-`)
      ) {
        variantFileOpens += 1;
        if (variantFileOpens === 2) {
          throw new Error('simulated atomic write failure');
        }
      }
      return (realOpen as (...args: unknown[]) => Promise<unknown>)(target, ...rest);
    }) as unknown as typeof fs.open);
    try {
      await expect(
        call(h, 'brook_save_variant_as_workflow', { variantId: variant.id }, conv),
      ).rejects.toThrow('simulated atomic write failure');
    } finally {
      openSpy.mockRestore();
    }
    expect(variantFileOpens).toBe(3);

    // The compensation deleted the freshly written workflow and agent: the
    // library is byte-identical to the snapshot taken before the save.
    expect(await librarySnapshot(h.appDataDir)).toEqual(before);
    // The variant stayed a draft; the failure cleared the pending_save intent.
    const onDisk = YAML.parse(await fs.readFile(file, 'utf8')) as {
      status: string;
      pending_save?: unknown;
    };
    expect(onDisk.status).toBe('draft');
    expect(onDisk.pending_save).toBeUndefined();
    const detail = await h.app.inject({ method: 'GET', url: `/api/conversations/${conv}` });
    expect((detail.json() as { target?: { id: string } }).target?.id).toBe('quick-feature');

    // Retrying succeeds and the library gains exactly one new workflow and one new agent.
    const retried = await call<{
      already_saved: boolean;
      workflow: { id: string; name: string; revision: number };
      new_agents: Array<{ id: string }>;
    }>(h, 'brook_save_variant_as_workflow', { variantId: variant.id }, conv);
    expect(retried.already_saved).toBe(false);
    expect(retried.workflow.name).toBe('quick-feature (variant)');
    expect(retried.new_agents.map((agent) => agent.id)).toEqual(['intake-variant']);
    const after = await librarySnapshot(h.appDataDir);
    const added = Object.keys(after)
      .filter((key) => !(key in before))
      .sort();
    expect(added).toEqual(['agents/intake-variant.yaml', 'workflows/quick-feature-variant.yaml']);
    for (const key of Object.keys(before)) {
      expect(after[key]).toBe(before[key]);
    }
    const savedOnDisk = YAML.parse(await fs.readFile(file, 'utf8')) as {
      status: string;
      saved_workflow?: { id: string };
    };
    expect(savedOnDisk.status).toBe('saved');
    expect(savedOnDisk.saved_workflow?.id).toBe(retried.workflow.id);
  });

  it('serializes concurrent saves into a single library workflow and one rebind (R-2 / AC-24)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const before = await librarySnapshot(h.appDataDir);
    const variant = await createVariant(h, conv, {
      add_agents: ['prd-from-code'],
      agent_overrides: [{ agent_id: 'intake', pass_method: 'ai_ready' }],
    });
    const historyPath = path.join(h.appDataDir, 'conversations', conv, 'target_history.jsonl');
    const historyBefore = (await fs.readFile(historyPath, 'utf8')).trim().split('\n');
    expect(historyBefore).toHaveLength(1);

    const results = await Promise.all([
      call<{ already_saved: boolean; workflow: { id: string } }>(
        h,
        'brook_save_variant_as_workflow',
        { variantId: variant.id },
        conv,
      ),
      call<{ already_saved: boolean; workflow: { id: string } }>(
        h,
        'brook_save_variant_as_workflow',
        { variantId: variant.id },
        conv,
      ),
    ]);

    // One call performs the save, the other short-circuits to the same workflow.
    const saved = results.filter((result) => !result.already_saved);
    const skipped = results.filter((result) => result.already_saved);
    expect(saved).toHaveLength(1);
    expect(skipped).toHaveLength(1);
    expect(skipped[0].workflow.id).toBe(saved[0].workflow.id);

    // Exactly one new workflow and one new agent exist in the library.
    const after = await librarySnapshot(h.appDataDir);
    const added = Object.keys(after)
      .filter((key) => !(key in before))
      .sort();
    expect(added).toEqual(['agents/intake-variant.yaml', 'workflows/quick-feature-variant.yaml']);
    for (const key of Object.keys(before)) {
      expect(after[key]).toBe(before[key]);
    }

    // target_history.jsonl gained exactly one generated rebind record.
    const history = (await fs.readFile(historyPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { to: { id: string }; source: string });
    expect(history).toHaveLength(2);
    expect(history.filter((entry) => entry.source === 'generated')).toHaveLength(1);
    expect(history.filter((entry) => entry.source === 'generated')[0].to.id).toBe(
      saved[0].workflow.id,
    );

    const detail = await h.app.inject({ method: 'GET', url: `/api/conversations/${conv}` });
    expect((detail.json() as { target?: { id: string } }).target?.id).toBe(
      saved[0].workflow.id,
    );
  });

  it('refuses to create a variant when the base workflow itself is invalid (variant_base_unavailable)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    // A library workflow referencing a missing agent fails the library validator.
    await fs.writeFile(
      path.join(h.appDataDir, 'workflows', 'broken.yaml'),
      YAML.stringify({
        schema: 'workflow-definition/v2',
        id: 'broken',
        name: 'broken',
        revision: 1,
        agents: ['ghost-agent'],
        edges: [],
        coordinator: { agent: 'fake', prompt: 'broken coordinator' },
      }),
    );
    await expect(
      call(h, 'brook_workflow_variant', { action: 'create', baseWorkflowId: 'broken' }, conv),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      httpStatus: 422,
      details: { reason: 'variant_base_unavailable' },
    });
    const variantsDir = path.join(h.appDataDir, 'conversations', conv, 'variants');
    expect(await fs.readdir(variantsDir).catch(() => [])).toEqual([]);
  });

  it('refuses to update a saved variant and a variant with a pending save', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');

    // status: saved -> 409 variant_already_saved, file untouched.
    const savedVariant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    await call(h, 'brook_save_variant_as_workflow', { variantId: savedVariant.id }, conv);
    const savedFile = await variantFile(h, conv, savedVariant.id);
    const savedBefore = await fs.readFile(savedFile, 'utf8');
    await expect(
      call(
        h,
        'brook_workflow_variant',
        { action: 'update', variantId: savedVariant.id, patch: { description: 'changed' } },
        conv,
      ),
    ).rejects.toMatchObject({
      code: 'state_conflict',
      httpStatus: 409,
      details: { reason: 'variant_already_saved' },
    });
    expect(await fs.readFile(savedFile, 'utf8')).toBe(savedBefore);

    // pending_save present on a draft -> 409 variant_save_incomplete, file untouched.
    const pendingVariant = await createVariant(h, conv, {
      add_agents: ['prd-from-code'],
      description: 'pending',
    });
    const pendingFile = await variantFile(h, conv, pendingVariant.id);
    const pendingRaw = YAML.parse(await fs.readFile(pendingFile, 'utf8')) as Record<
      string,
      unknown
    >;
    pendingRaw.pending_save = {
      workflow_name: 'quick-feature (variant)',
      agent_names: [],
      at: new Date().toISOString(),
    };
    await fs.writeFile(pendingFile, YAML.stringify(pendingRaw));
    const pendingBefore = await fs.readFile(pendingFile, 'utf8');
    await expect(
      call(
        h,
        'brook_workflow_variant',
        { action: 'update', variantId: pendingVariant.id, patch: { description: 'blocked' } },
        conv,
      ),
    ).rejects.toMatchObject({
      code: 'state_conflict',
      httpStatus: 409,
      details: { reason: 'variant_save_incomplete' },
    });
    expect(await fs.readFile(pendingFile, 'utf8')).toBe(pendingBefore);
  });
});

describe('variant events (FR-10) and discard (FR-11)', () => {
  it('records variant project creation and save events and lists them (AC-40 / AC-41)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variantA = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const variantB = await createVariant(h, conv, { add_agents: ['prd-from-code'], description: 'b' });
    const p1 = await call<{ project_id: string }>(
      h,
      'brook_project_start',
      { variantId: variantA.id, name: 'E1', files: [{ path: 'inputs/brief.md', content: 'x' }] },
      conv,
    );
    await call(
      h,
      'brook_project_start',
      { variantId: variantB.id, name: 'E2', files: [{ path: 'inputs/brief.md', content: 'x' }] },
      conv,
    );
    await call(h, 'brook_save_variant_as_workflow', { variantId: variantA.id }, conv);

    const res = await h.app.inject({ method: 'GET', url: '/api/variant-events?baseId=quick-feature' });
    expect(res.statusCode).toBe(200);
    const events = (res.json() as {
      events: Array<{
        type: string;
        base: { id: string; revision: number };
        variant_id: string;
        conversation_id: string;
        project_id?: string;
        summary: string;
        gate_affected: boolean;
      }>;
    }).events;
    const created = events.filter((event) => event.type === 'variant_project_created');
    expect(created).toHaveLength(2);
    expect(created.map((event) => event.project_id)).toContain(p1.project_id);
    expect(created[0].base).toEqual({ id: 'quick-feature', name: 'quick-feature', revision: 5 });
    expect(created[0].conversation_id).toBe(conv);
    expect(created[0].summary).toContain('+1 节点 prd-from-code');
    expect(events.some((event) => event.type === 'variant_saved')).toBe(true);

    const tool = await call<{ events: unknown[] }>(h, 'brook_variant_events', { baseWorkflowId: 'quick-feature' }, conv);
    expect(tool.events).toHaveLength(3);
  });

  it('discards a variant without touching the library or projects (AC-42)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const started = await call<{ project_id: string }>(
      h,
      'brook_project_start',
      { variantId: variant.id, name: 'Discard project', files: [{ path: 'inputs/brief.md', content: 'x' }] },
      conv,
    );
    const metaPath = path.join(h.appDataDir, 'projects', started.project_id, 'progress', 'project.yaml');
    const metaBefore = await fs.readFile(metaPath, 'utf8');
    const discarded = await call<{ deleted: boolean }>(
      h,
      'brook_workflow_variant',
      { action: 'discard', variantId: variant.id },
      conv,
    );
    expect(discarded.deleted).toBe(true);
    const list = await h.app.inject({ method: 'GET', url: `/api/conversations/${conv}/variants` });
    expect((list.json() as { variants: unknown[] }).variants).toEqual([]);
    expect(await fs.readFile(metaPath, 'utf8')).toBe(metaBefore);
    await expect(
      call(h, 'brook_workflow_variant', { action: 'get', variantId: variant.id }, conv),
    ).rejects.toMatchObject({ details: { reason: 'variant_not_found' } });
  });
});

describe('variant path and workspace safety (R-3 / R-16)', () => {
  it('returns 404 for malformed conversation ids and path traversal attempts', async () => {
    const h = await setup();
    const traversal = await h.app.inject({
      method: 'GET',
      url: '/api/conversations/conv-x%2F..%2F..%2Fworkflows/variants',
    });
    expect(traversal.statusCode).toBe(404);
    const bogus = await h.app.inject({ method: 'GET', url: '/api/conversations/not-a-conv/variants' });
    expect(bogus.statusCode).toBe(404);
  });

  it('refuses variants of a conversation owned by another workspace (R-16)', async () => {
    const h = await setup();
    const conv = await createConversation(h);
    await bind(h, conv, 'quick-feature');
    const variant = await createVariant(h, conv, { add_agents: ['prd-from-code'] });
    const file = await variantFile(h, conv, variant.id);
    const before = await fs.readFile(file, 'utf8');

    const metaPath = path.join(h.appDataDir, 'conversations', conv, 'conversation.yaml');
    const meta = YAML.parse(await fs.readFile(metaPath, 'utf8')) as Record<string, unknown>;
    meta.workspaceId = 'ws_other';
    await fs.writeFile(metaPath, YAML.stringify(meta));

    const res = await h.app.inject({ method: 'GET', url: `/api/conversations/${conv}/variants` });
    expect(res.statusCode).toBe(404);
    await expect(
      call(h, 'brook_workflow_variant', { action: 'list' }, conv),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'variant_not_found' },
    });
    await expect(
      call(h, 'brook_workflow_variant', { action: 'get', variantId: variant.id }, conv),
    ).rejects.toMatchObject({ details: { reason: 'variant_not_found' } });
    await expect(
      call(h, 'brook_save_variant_as_workflow', { variantId: variant.id }, conv),
    ).rejects.toMatchObject({ details: { reason: 'variant_not_found' } });
    expect(await fs.readFile(file, 'utf8')).toBe(before);
  });
});
