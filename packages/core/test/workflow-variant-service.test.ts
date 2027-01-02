import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { projectWorkflowSchema } from '@brook/contracts';
import type {
  AgentDefinition,
  WorkflowLibraryEntry,
  WorkflowVariantAgentOverride,
  WorkflowVariantPatch,
} from '@brook/contracts';
import { AgentRuntimeRegistry } from '@brook/agent-runtime';
import { loadAppConfig } from '../src/config.js';
import { ProductService, type VariantSnapshotInput } from '../src/service.js';
import {
  applyVariantPatch,
  mergeAgentSnapshot,
  variantAgentSnapshotOrder,
} from '../src/workflow-variant.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined);
  }
});

function agentDef(id: string, extra: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    schema: 'agent/v1',
    id,
    name: id,
    revision: 2,
    pass_method: 'owner_submit',
    inputs: [{ path: `inputs/${id}.md`, required: true, description: '' }],
    outputs: [],
    ai: { agent: 'fake', prompt: `${id} prompt`, skills: [], mcp: [] },
    ...extra,
  };
}

const AGENTS: AgentDefinition[] = [
  agentDef('intake', { revision: 3 }),
  agentDef('draft'),
  agentDef('prd-from-code', { revision: 4, name: 'prd from code' }),
];

const BASE_WORKFLOW: WorkflowLibraryEntry = {
  schema: 'workflow-definition/v2',
  id: 'quick-feature',
  name: 'quick-feature',
  revision: 5,
  agents: ['intake', 'draft'],
  edges: [{ from: 'intake', to: 'draft' }],
  coordinator: { agent: 'fake', prompt: 'coordinator prompt', budget: { max_calls: 3 } },
};

function patch(input: Partial<WorkflowVariantPatch>): WorkflowVariantPatch {
  return { add_agents: [], remove_agents: [], add_edges: [], remove_edges: [], ...input };
}

async function setup(): Promise<{ dir: string; service: ProductService }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'brook-variant-service-'));
  const config = await loadAppConfig(dir);
  await fs.mkdir(path.join(dir, 'agents'), { recursive: true });
  await fs.mkdir(path.join(dir, 'workflows'), { recursive: true });
  for (const agent of AGENTS) {
    await fs.writeFile(path.join(dir, 'agents', `${agent.id}.yaml`), YAML.stringify(agent));
  }
  await fs.writeFile(
    path.join(dir, 'workflows', 'quick-feature.yaml'),
    YAML.stringify(BASE_WORKFLOW),
  );
  const service = new ProductService({
    appDataDir: dir,
    workspaceId: config.workspaceId ?? 'ws_default',
    workspaceRoot: dir,
    config,
    runtimes: new AgentRuntimeRegistry(),
    emitSse: () => undefined,
    toolApiBase: 'http://127.0.0.1:1',
  });
  await service.initialize({ deferScheduling: true });
  cleanups.push(async () => {
    await service.shutdown().catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, service };
}

async function snapshotInput(
  service: ProductService,
  patchValue: WorkflowVariantPatch,
  overrides: WorkflowVariantAgentOverride[] = [],
): Promise<VariantSnapshotInput> {
  const base = await service.snapshotWorkflowBase('quick-feature');
  const definition = applyVariantPatch(base.entry, patchValue);
  const missing = variantAgentSnapshotOrder(definition, base.entry).filter(
    (id) => !base.agents.some((agent) => agent.id === id),
  );
  const extra = await service.snapshotAgents(missing);
  const baseAgents = mergeAgentSnapshot(base.agents, extra, definition, base.entry);
  return {
    base: { id: base.entry.id, name: base.entry.name, revision: base.entry.revision },
    base_definition: base.entry,
    base_agents: baseAgents,
    definition,
    agent_overrides: overrides,
  };
}

async function listLibraryFiles(dir: string): Promise<Record<string, string>> {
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

describe('variant resolution (same validator as the library)', () => {
  it('resolves an added library agent and computes the diff', async () => {
    const { service } = await setup();
    const input = await snapshotInput(
      service,
      patch({ add_agents: ['prd-from-code'], add_edges: [{ from: 'draft', to: 'prd-from-code' }] }),
    );
    const resolution = await service.resolveWorkflowVariant(input);
    expect(resolution.validation.valid).toBe(true);
    expect(resolution.diff?.added_agents).toEqual(['prd-from-code']);
    expect(resolution.diff?.gate_affected).toBe(false);
    expect(resolution.diff?.summary).toContain('+1 节点 prd-from-code');
    expect(resolution.agents.map((agent) => agent.id)).toEqual([
      'intake',
      'draft',
      'prd-from-code',
    ]);
  });

  it('uses the library validator error codes for invalid variants', async () => {
    const { service } = await setup();

    const cycle = await snapshotInput(
      service,
      patch({
        add_edges: [
          { from: 'draft', to: 'intake' },
          { from: 'intake', to: 'draft' },
        ],
      }),
    );
    const cycleResolution = await service.resolveWorkflowVariant(cycle);
    expect(cycleResolution.validation.valid).toBe(false);
    expect(cycleResolution.diff).toBeUndefined();
    expect(cycleResolution.validation.errors.map((issue) => issue.code)).toContain(
      'cycle_or_invalid_graph',
    );

    const ghost = await snapshotInput(service, patch({ add_agents: ['ghost-agent'] }));
    const ghostResolution = await service.resolveWorkflowVariant(ghost);
    expect(ghostResolution.validation.errors.map((issue) => issue.code)).toContain(
      'agent_ref_missing',
    );

    const noAgents = await snapshotInput(
      service,
      patch({ remove_agents: ['intake', 'draft'] }),
    );
    const noAgentsResolution = await service.resolveWorkflowVariant(noAgents);
    expect(noAgentsResolution.validation.valid).toBe(false);
    expect(noAgentsResolution.validation.errors.length).toBeGreaterThan(0);
    expect(noAgentsResolution.diff).toBeUndefined();

    const badGate = await snapshotInput(
      service,
      patch({ coordinator: { gate: { enabled: true, max_returns: 99 } } }),
    );
    const badGateResolution = await service.resolveWorkflowVariant(badGate);
    expect(badGateResolution.validation.errors.map((issue) => issue.code)).toContain(
      'gate_max_returns_invalid',
    );
  });

  it('merges base-side errors into validation and flags base_invalid', async () => {
    const { service } = await setup();
    const input = await snapshotInput(service, patch({ add_agents: ['prd-from-code'] }));
    const broken = {
      ...input,
      base_agents: input.base_agents.filter((agent) => agent.id !== 'draft'),
    };
    const resolution = await service.resolveWorkflowVariant(broken);
    expect(resolution.validation.valid).toBe(false);
    expect(resolution.base_validation.valid).toBe(false);
    expect(resolution.validation.errors.map((issue) => issue.code)).toContain('agent_ref_missing');
  });

  it('counts an override on an added agent as gate affected', async () => {
    const { service } = await setup();
    const input = await snapshotInput(
      service,
      patch({ add_agents: ['prd-from-code'] }),
      [{ agent_id: 'prd-from-code', pass_method: 'ai_ready' }],
    );
    const resolution = await service.resolveWorkflowVariant(input);
    expect(resolution.validation.valid).toBe(true);
    expect(resolution.diff?.added_agents_overrides).toEqual([
      { agent_id: 'prd-from-code', fields: ['pass_method'], base_revision: 4 },
    ]);
    expect(resolution.diff?.gate_affected).toBe(true);
  });
});

describe('createProjectFromVariant', () => {
  it('freezes a project snapshot from the variant without writing the library', async () => {
    const { dir, service } = await setup();
    const before = await listLibraryFiles(dir);
    const input = await snapshotInput(
      service,
      patch({
        add_agents: ['prd-from-code'],
        add_edges: [{ from: 'draft', to: 'prd-from-code' }],
        coordinator: { prompt: 'variant coordinator' },
      }),
    );
    const resolution = await service.resolveWorkflowVariant(input);
    const snapshot = await service.createProjectFromVariant({
      name: 'variant project',
      variant: {
        ...input,
        conversation_id: 'conv-abcdef12',
        variant_id: 'var-abcdef12',
        diff: resolution.diff!,
        validation: resolution.validation,
        owner_confirmed: false,
        created_at: '2026-01-02T00:00:00.000Z',
      },
    });
    expect(snapshot.project.source.segments[0].workflow).toEqual({
      id: 'quick-feature',
      name: 'quick-feature',
      revision: 5,
    });
    const sourceVariant = snapshot.project.source.segments[0].variant;
    expect(sourceVariant?.id).toBe('var-abcdef12');
    expect(sourceVariant?.conversation_id).toBe('conv-abcdef12');
    expect(sourceVariant?.gate_affected).toBe(false);
    expect(sourceVariant?.owner_confirmed).toBe(false);
    expect(sourceVariant?.diff.summary).toContain('+1 节点 prd-from-code');

    const projectDir = path.join(dir, 'projects', snapshot.project.id);
    const workflowRaw = await fs.readFile(path.join(projectDir, 'progress', 'workflow.yaml'), 'utf8');
    const parsed = projectWorkflowSchema.parse(YAML.parse(workflowRaw));
    expect(parsed.agents.map((agent) => agent.id)).toEqual([
      'intake',
      'draft',
      'prd-from-code',
    ]);
    expect(parsed.coordinators[0].prompt).toBe('variant coordinator');

    const meta = YAML.parse(await fs.readFile(path.join(projectDir, 'progress', 'project.yaml'), 'utf8'));
    expect(meta.workflow_sha256).toBeTruthy();
    expect(meta.source.segments[0].variant.id).toBe('var-abcdef12');
    expect(snapshot.corrupt).toBe(false);

    const events = (
      await fs.readFile(path.join(projectDir, 'progress', 'events.jsonl'), 'utf8')
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; data?: { source?: unknown } });
    expect(events[0].type).toBe('project.created');
    expect(JSON.stringify(events[0].data?.source)).toContain('var-abcdef12');

    // Library files are byte-identical after creating the variant project.
    expect(await listLibraryFiles(dir)).toEqual(before);
  });

  it('rejects an invalid variant without creating a project directory', async () => {
    const { dir, service } = await setup();
    const input = await snapshotInput(
      service,
      patch({ add_edges: [{ from: 'draft', to: 'intake' }] }),
    );
    const resolution = await service.resolveWorkflowVariant(input);
    await expect(
      service.createProjectFromVariant({
        name: 'broken',
        variant: {
          ...input,
          conversation_id: 'conv-abcdef12',
          variant_id: 'var-abcdef12',
          diff: {
            summary: '',
            added_agents: [],
            removed_agents: [],
            added_edges: [],
            removed_edges: [],
            changed_agents: [],
            added_agents_overrides: [],
            coordinator_fields: [],
            loop_fields: [],
            worker_changed: false,
            description_changed: false,
            gate_affected: false,
            cache_affected: false,
          },
          validation: resolution.validation,
          owner_confirmed: false,
          created_at: '2026-01-02T00:00:00.000Z',
        },
      }),
    ).rejects.toMatchObject({ code: 'business_precondition', details: { reason: 'variant_invalid' } });
    const projectsDir = path.join(dir, 'projects');
    const entries = await fs.readdir(projectsDir).catch(() => []);
    expect(entries).toEqual([]);
  });
});

describe('saveVariantAsWorkflow', () => {
  it('creates a new library workflow r1 with the default variant name and leaves the base untouched', async () => {
    const { dir, service } = await setup();
    const before = await listLibraryFiles(dir);
    const input = await snapshotInput(
      service,
      patch({ add_agents: ['prd-from-code'], coordinator: { prompt: 'p2' } }),
    );
    const result = await service.saveVariantAsWorkflow(input);
    expect(result.workflow.name).toBe('quick-feature (variant)');
    expect(result.workflow.id).toBe('quick-feature-variant');
    expect(result.workflow.revision).toBe(1);
    expect(result.new_agents).toEqual([]);
    expect(result.workflow.agents).toEqual(['intake', 'draft', 'prd-from-code']);
    const after = await listLibraryFiles(dir);
    expect(after['workflows/quick-feature.yaml']).toBe(before['workflows/quick-feature.yaml']);
    expect(after['agents/intake.yaml']).toBe(before['agents/intake.yaml']);
  });

  it('materializes an overridden agent as a new library agent (revision 1)', async () => {
    const { dir, service } = await setup();
    const before = await listLibraryFiles(dir);
    const input = await snapshotInput(service, patch({}), [
      {
        agent_id: 'intake',
        inputs: [{ path: 'inputs/prd-request.md', required: true, description: 'brief' }],
        pass_method: 'ai_ready',
      },
    ]);
    const result = await service.saveVariantAsWorkflow(input);
    expect(result.agent_id_map).toEqual({ intake: 'intake-variant' });
    expect(result.new_agents).toHaveLength(1);
    const created = result.new_agents[0];
    expect(created.id).toBe('intake-variant');
    expect(created.name).toBe('intake (variant)');
    expect(created.revision).toBe(1);
    expect(created.pass_method).toBe('ai_ready');
    expect(created.inputs).toEqual([
      { path: 'inputs/prd-request.md', required: true, description: 'brief' },
    ]);
    expect(result.workflow.agents).toEqual(['intake-variant', 'draft']);
    const after = await listLibraryFiles(dir);
    expect(after['agents/intake.yaml']).toBe(before['agents/intake.yaml']);
    expect(after['workflows/quick-feature.yaml']).toBe(before['workflows/quick-feature.yaml']);
    expect(after['agents/intake-variant.yaml']).toBeTruthy();
  });

  it('rejects a colliding explicit name and writes nothing; onBeforeWrite runs before writes', async () => {
    const { dir, service } = await setup();
    const before = await listLibraryFiles(dir);
    const input = await snapshotInput(service, patch({}));
    await expect(
      service.saveVariantAsWorkflow({ ...input, name: 'quick-feature' }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    expect(await listLibraryFiles(dir)).toEqual(before);

    let libraryDuringHook: Record<string, string> | undefined;
    let called = false;
    const result = await service.saveVariantAsWorkflow({
      ...input,
      onBeforeWrite: async (plan) => {
        called = true;
        libraryDuringHook = await listLibraryFiles(dir);
        expect(plan).toEqual({ workflow_name: 'quick-feature (variant)', agent_names: [] });
      },
    });
    expect(called).toBe(true);
    expect(libraryDuringHook).toEqual(before);
    expect(result.workflow.name).toBe('quick-feature (variant)');

    const beforeThrow = await listLibraryFiles(dir);
    await expect(
      service.saveVariantAsWorkflow({
        ...input,
        name: 'another name',
        onBeforeWrite: async () => {
          throw new Error('intent write failed');
        },
      }),
    ).rejects.toThrow('intent write failed');
    expect(await listLibraryFiles(dir)).toEqual(beforeThrow);
  });

  it('refuses an invalid variant before any write', async () => {
    const { dir, service } = await setup();
    const before = await listLibraryFiles(dir);
    const input = await snapshotInput(
      service,
      patch({ add_agents: ['missing-agent'] }),
    );
    await expect(service.saveVariantAsWorkflow(input)).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'variant_invalid' },
    });
    expect(await listLibraryFiles(dir)).toEqual(before);
  });
});
