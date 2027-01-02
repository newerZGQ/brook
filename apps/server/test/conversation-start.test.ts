import { mkdtemp, rm } from 'node:fs/promises';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  AGENT_PROTOCOL_VERSION,
  type AgentRuntimeRegistry,
} from '@brook/agent-runtime';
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

interface Candidate {
  kind: 'workflow' | 'blueprint';
  id: string;
  name: string;
  revision: number;
  description?: string;
  valid: boolean;
  validation: {
    valid: boolean;
    errors: Array<{ code: string; message: string }>;
    warnings: Array<{ code: string; message: string }>;
    error_count: number;
    truncated: boolean;
  };
  entry_agents: Array<{
    agent_id: string;
    agent_title: string;
    pass_method: string;
    segment?: string;
    source_agent_id?: string;
  }>;
  entry_inputs: Array<{
    agent_id: string;
    agent_title: string;
    path: string;
    type: 'file' | 'directory' | 'string_param';
    required: boolean;
    description: string;
    param_name?: string;
  }>;
  entry_inputs_status: 'ok' | 'unavailable_invalid';
  segments?: Array<{
    key: string;
    workflow_id: string;
    workflow_name: string;
    is_entry_segment: boolean;
  }>;
}

interface CandidatesResult {
  candidates: Candidate[];
  total: number;
  truncated: boolean;
}

interface StartResult {
  action: 'created_and_started' | 'appended_and_started' | 'appended_and_retried';
  project_id: string;
  project_revision: number;
  route: string;
  created: boolean;
  written: Array<{ path: string; bytes: number; kind: 'file' | 'param' }>;
  status: string;
  agents: Record<
    string,
    {
      status: string;
      phase: string | null;
      waiting_reason: string | null;
      failure_reason: string | null;
      revision: number;
    }
  >;
  pending: Array<{
    kind: string;
    agent_id: string;
    agent_title: string;
    agent_revision: number;
    question_id?: string;
    question_preview?: string;
  }>;
  missing_inputs: Array<{
    agent_id: string;
    agent_title: string;
    path: string;
    type: string;
    required: boolean;
    param_name?: string;
  }>;
  warnings: Array<{ agent_id: string; agent_title: string; failure_reason: string }>;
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
  const dir = appDataDir ?? (await mkdtemp(path.join(os.tmpdir(), 'brook-start-test-')));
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

function call<T>(
  harness: Harness,
  name: string,
  args: Record<string, unknown>,
  conversationId = 'conv-start-test',
): Promise<T> {
  return harness.conversations.executeTool(name, args, { conversationId }) as Promise<T>;
}

async function candidates(
  harness: Harness,
  args: Record<string, unknown> = {},
): Promise<CandidatesResult> {
  return call<CandidatesResult>(harness, 'brook_workflow_candidates', args);
}

async function startProject(
  harness: Harness,
  args: Record<string, unknown>,
  conversationId = 'conv-start-test',
): Promise<StartResult> {
  return call<StartResult>(harness, 'brook_project_start', args, conversationId);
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

async function createNotesWorkflow(harness: Harness): Promise<void> {
  await call(harness, 'brook_create', {
    kind: 'agents',
    value: {
      schema: 'agent/v1',
      id: 'notes-intake',
      name: 'Notes Intake',
      revision: 1,
      pass_method: 'owner_submit',
      inputs: [
        { path: 'inputs/notes.md', required: true, description: 'Owner notes' },
        { path: 'inputs/', required: false, description: 'Extra context' },
      ],
      outputs: [],
      string_params: {
        path: 'inputs/params.json',
        entries: [
          { name: 'tone', value: 'formal', description: 'Writing tone', required: true },
          { name: 'audience', value: '', description: 'Audience', required: false },
        ],
      },
    },
  });
  await call(harness, 'brook_create', {
    kind: 'workflows',
    value: {
      schema: 'workflow-definition/v2',
      id: 'notes-flow',
      name: 'Notes Flow',
      revision: 1,
      agents: ['notes-intake'],
      edges: [],
      coordinator: {
        agent: 'fake',
        prompt: 'Diagnose failures and decide whether to retry.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
      },
    },
  });
}

describe('brook_workflow_candidates', () => {
  it('returns validation state and entry inputs for workflows and blueprints', async () => {
    const harness = await setup();
    await writeInvalidWorkflow(harness.appDataDir, 'broken-review-flow');
    await call(harness, 'brook_create', {
      kind: 'blueprints',
      value: {
        schema: 'blueprint/v2',
        id: 'delivery-pipeline',
        name: 'Delivery Pipeline',
        revision: 1,
        segments: [{ key: 'main', workflow_id: 'requirements-development' }],
        handoffs: [],
      },
    });

    const result = await candidates(harness);
    expect(result.total).toBe(3);
    expect(result.truncated).toBe(false);
    const builtin = result.candidates.find((item) => item.id === 'requirements-development')!;
    expect(builtin.kind).toBe('workflow');
    expect(builtin.valid).toBe(true);
    expect(builtin.validation).toMatchObject({ valid: true, error_count: 0, truncated: false });
    expect(builtin.entry_agents).toEqual([
      {
        agent_id: 'requirement-intake',
        agent_title: 'Requirement Intake',
        pass_method: 'owner_submit',
      },
    ]);
    expect(builtin.entry_inputs.map((item) => item.path)).toEqual([
      'inputs/requirement-notes.md',
      'inputs/',
    ]);
    expect(builtin.entry_inputs[0]).toMatchObject({
      agent_id: 'requirement-intake',
      path: 'inputs/requirement-notes.md',
      type: 'file',
      required: true,
      description: 'Requirement notes describing users, goals, and constraints',
    });
    expect(builtin.entry_inputs_status).toBe('ok');

    const blueprintCandidate = result.candidates.find((item) => item.id === 'delivery-pipeline')!;
    expect(blueprintCandidate.kind).toBe('blueprint');
    expect(blueprintCandidate.valid).toBe(true);
    expect(blueprintCandidate.segments).toEqual([
      {
        key: 'main',
        workflow_id: 'requirements-development',
        workflow_name: 'Requirements Development',
        is_entry_segment: true,
      },
    ]);
    expect(blueprintCandidate.entry_agents).toEqual([
      {
        agent_id: 'seg-1-requirement-intake',
        agent_title: 'Requirement Intake',
        pass_method: 'owner_submit',
        segment: 'main',
        source_agent_id: 'requirement-intake',
      },
    ]);
    expect(blueprintCandidate.entry_inputs.map((item) => item.path)).toEqual([
      'inputs/requirement-notes.md',
      'inputs/',
    ]);

    const broken = result.candidates.find((item) => item.id === 'broken-review-flow')!;
    expect(broken.kind).toBe('workflow');
    expect(broken.valid).toBe(false);
    expect(broken.validation.valid).toBe(false);
    expect(broken.validation.errors[0].code).toBe('agent_ref_missing');
    expect(broken.validation.error_count).toBeGreaterThan(0);
    expect(broken.entry_agents).toEqual([]);
    expect(broken.entry_inputs).toEqual([]);
    expect(broken.entry_inputs_status).toBe('unavailable_invalid');
    // Valid candidates sort before invalid ones.
    expect(result.candidates[result.candidates.length - 1].id).toBe('broken-review-flow');
  });

  it('filters by query, truncates with limit and rejects an out-of-range limit', async () => {
    const harness = await setup();
    await writeInvalidWorkflow(harness.appDataDir, 'broken-review-flow');
    await call(harness, 'brook_create', {
      kind: 'blueprints',
      value: {
        schema: 'blueprint/v2',
        id: 'delivery-pipeline',
        name: 'Delivery Pipeline',
        revision: 1,
        segments: [{ key: 'main', workflow_id: 'requirements-development' }],
        handoffs: [],
      },
    });
    const filtered = await candidates(harness, { query: 'delivery' });
    expect(filtered.total).toBe(1);
    expect(filtered.candidates.map((item) => item.id)).toEqual(['delivery-pipeline']);

    const none = await candidates(harness, { query: 'does-not-exist' });
    expect(none).toEqual({ candidates: [], total: 0, truncated: false });

    const limited = await candidates(harness, { limit: 1 });
    expect(limited.candidates).toHaveLength(1);
    expect(limited.total).toBe(3);
    expect(limited.truncated).toBe(true);
    expect(limited.candidates[0].valid).toBe(true);

    await expect(
      call(harness, 'brook_workflow_candidates', { limit: 50 }),
    ).rejects.toMatchObject({ code: 'bad_request' });
  });
});

describe('brook_project_start — create mode', () => {
  it('rejects invalid argument combinations and oversized file payloads', async () => {
    const harness = await setup();
    await expect(startProject(harness, { name: 'No Target' })).rejects.toMatchObject({
      code: 'bad_request',
    });
    await expect(
      startProject(harness, {
        workflowId: 'requirements-development',
        projectId: 'prj_x',
        name: 'Two Targets',
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      startProject(harness, { workflowId: 'requirements-development' }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      startProject(harness, {
        projectId: 'prj_x',
        name: 'Name With Project',
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      startProject(harness, {
        workflowId: 'requirements-development',
        name: 'Retry In Create',
        mode: 'retry',
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    const tooMany = Array.from({ length: 21 }, (_, index) => ({
      path: `inputs/file-${index}.md`,
      content: 'x',
    }));
    await expect(
      startProject(harness, {
        workflowId: 'requirements-development',
        name: 'Too Many Files',
        files: tooMany,
      }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      details: { reason: 'too_many_files' },
    });
    await expect(
      startProject(harness, {
        workflowId: 'requirements-development',
        name: 'Huge File',
        files: [
          { path: 'inputs/requirement-notes.md', content: 'x'.repeat(1024 * 1024 + 1) },
        ],
      }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      details: { reason: 'file_too_large' },
    });
    await expect(
      startProject(harness, {
        workflowId: 'requirements-development',
        name: 'Long Key',
        idempotencyKey: 'k'.repeat(201),
        files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    expect(await harness.service.listProjects()).toHaveLength(0);
  });

  it('creates the snapshot, writes inputs, starts once and reports pending/missing', async () => {
    const harness = await setup();
    const before = await harness.service.listProjects();
    expect(before).toHaveLength(0);

    const result = await startProject(harness, {
      workflowId: 'requirements-development',
      name: 'Session Start Project',
      files: [
        {
          path: 'inputs/requirement-notes.md',
          content: '# Requirements\nBuild a session-started project.\n',
        },
        { path: 'inputs/context.md', content: 'Extra owner context.' },
      ],
    });

    expect(result.action).toBe('created_and_started');
    expect(result.created).toBe(true);
    expect(result.project_id).toMatch(/^prj_/);
    expect(result.route).toBe(`/projects/${result.project_id}`);
    expect(result.status).toBe('running');
    expect(result.written).toEqual([
      {
        path: 'inputs/requirement-notes.md',
        bytes: Buffer.byteLength('# Requirements\nBuild a session-started project.\n'),
        kind: 'file',
      },
      {
        path: 'inputs/context.md',
        bytes: Buffer.byteLength('Extra owner context.'),
        kind: 'file',
      },
    ]);
    expect(result.agents['requirement-intake']).toMatchObject({
      status: 'running',
      phase: 'human_work',
      failure_reason: null,
    });
    expect(result.agents['requirement-intake'].status).not.toBe('not_run');
    expect(result.agents['prd-draft'].status).toBe('not_run');
    expect(result.pending).toContainEqual({
      kind: 'submit_required',
      agent_id: 'requirement-intake',
      agent_title: 'Requirement Intake',
      agent_revision: result.agents['requirement-intake'].revision,
    });
    expect(result.missing_inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          agent_id: 'prd-draft',
          agent_title: 'PRD Draft',
          path: 'artifacts/requirement-brief.md',
          type: 'file',
          required: true,
        }),
      ]),
    );
    expect(result.warnings).toEqual([]);

    const projects = await harness.service.listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].id).toBe(result.project_id);
    const snapshot = harness.service.getProjectSnapshot(result.project_id);
    expect(snapshot.project.started_at).not.toBeNull();
    expect(snapshot.agents['requirement-intake'].status).not.toBe('not_run');
    const workflowYaml = await fs.readFile(
      path.join(projects[0].path, 'progress', 'workflow.yaml'),
      'utf8',
    );
    expect(workflowYaml).toContain('requirement-intake');
    const projectYaml = await fs.readFile(
      path.join(projects[0].path, 'progress', 'project.yaml'),
      'utf8',
    );
    expect(projectYaml).toMatch(/started_at: '?20/);
    expect(projectYaml).not.toContain('started_at: null');

    const files = harness.service.getProjectFiles(result.project_id);
    expect((await files.read('inputs/requirement-notes.md')).content).toBe(
      '# Requirements\nBuild a session-started project.\n',
    );
    expect((await files.read('inputs/context.md')).content).toBe('Extra owner context.');
    // Downstream required inputs are never generated for the owner.
    await expect(files.read('artifacts/requirement-brief.md')).rejects.toMatchObject({
      code: 'not_found',
    });

    const projectView = (await call<{
      pending: Array<{ kind: string; agent_id: string }>;
      missing_inputs: Array<{ agent_id: string; path: string }>;
      status: string;
    }>(harness, 'brook_get', { kind: 'projects', id: result.project_id }));
    expect(projectView.status).toBe('running');
    expect(projectView.pending).toContainEqual(
      expect.objectContaining({ kind: 'submit_required', agent_id: 'requirement-intake' }),
    );
    expect(projectView.missing_inputs).toContainEqual(
      expect.objectContaining({ agent_id: 'prd-draft', path: 'artifacts/requirement-brief.md' }),
    );
  });

  it('starts a blueprint project with the compiled entry agent ids', async () => {
    const harness = await setup();
    await call(harness, 'brook_create', {
      kind: 'blueprints',
      value: {
        schema: 'blueprint/v2',
        id: 'req-bp',
        name: 'Requirements Blueprint',
        revision: 1,
        segments: [{ key: 'main', workflow_id: 'requirements-development' }],
        handoffs: [],
      },
    });
    const candidateResult = await candidates(harness, { query: 'req-bp' });
    expect(candidateResult.candidates[0].entry_agents[0].agent_id).toBe(
      'seg-1-requirement-intake',
    );

    const result = await startProject(harness, {
      blueprintId: 'req-bp',
      name: 'Blueprint Project',
      files: [{ path: 'inputs/requirement-notes.md', content: 'Blueprint requirements.' }],
    });
    expect(result.action).toBe('created_and_started');
    expect(result.agents['seg-1-requirement-intake']).toMatchObject({
      status: 'running',
      phase: 'human_work',
    });
    expect(result.pending).toContainEqual(
      expect.objectContaining({
        kind: 'submit_required',
        agent_id: 'seg-1-requirement-intake',
      }),
    );
    const snapshot = harness.service.getProjectSnapshot(result.project_id);
    expect(snapshot.project.source.blueprint?.id).toBe('req-bp');
    expect(snapshot.workflow.agents.map((agent) => agent.id)).toContain(
      'seg-1-requirement-intake',
    );
    expect(await harness.service.listProjects()).toHaveLength(1);
  });

  it('rejects missing required inputs before creating anything', async () => {
    const harness = await setup();
    await expect(
      startProject(harness, { workflowId: 'requirements-development', name: 'Missing Inputs' }),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: {
        reason: 'input_missing',
        stage: 'precheck',
        missing: [
          expect.objectContaining({
            path: 'inputs/requirement-notes.md',
            required: true,
            type: 'file',
          }),
        ],
      },
    });
    expect(await harness.service.listProjects()).toHaveLength(0);
  });

  it('rejects invalid targets before creating anything and reports server errors', async () => {
    const harness = await setup();
    await writeInvalidWorkflow(harness.appDataDir, 'broken-review-flow');
    await expect(
      startProject(harness, {
        workflowId: 'broken-review-flow',
        name: 'Broken Project',
        files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
      }),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: {
        reason: 'workflow_invalid',
        kind: 'workflow',
        id: 'broken-review-flow',
        errors: [expect.objectContaining({ code: 'agent_ref_missing' })],
      },
    });
    expect(await harness.service.listProjects()).toHaveLength(0);
    expect(
      (await harness.service.listWorkflows()).find((item) => item.id === 'broken-review-flow')
        ?.validation.valid,
    ).toBe(false);
  });

  it('enforces declared paths and reserved records/ before creating a project', async () => {
    const harness = await setup();
    const base = {
      workflowId: 'requirements-development',
      name: 'Path Rules',
      files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
    };
    await expect(
      startProject(harness, {
        ...base,
        files: [...base.files, { path: 'notes/extra.md', content: 'extra' }],
      }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      details: { reason: 'input_path_not_declared', paths: ['notes/extra.md'] },
    });
    // Even a downstream declared path (artifacts/requirement-brief.md) is not
    // silently writable without the explicit owner switch.
    await expect(
      startProject(harness, {
        ...base,
        files: [...base.files, { path: 'artifacts/requirement-brief.md', content: 'brief' }],
      }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      details: { reason: 'input_path_not_declared' },
    });
    await expect(
      startProject(harness, {
        ...base,
        files: [...base.files, { path: 'records/hack.md', content: 'x' }],
      }),
    ).rejects.toMatchObject({ code: 'state_conflict' });
    await expect(
      startProject(harness, {
        ...base,
        files: [...base.files, { path: '../escape.md', content: 'x' }],
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      startProject(harness, {
        ...base,
        files: [...base.files, { path: 'inputs/dir/', content: 'x' }],
      }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      details: { reason: 'file_path_is_directory' },
    });
    expect(await harness.service.listProjects()).toHaveLength(0);

    const allowed = await startProject(harness, {
      ...base,
      acceptUndeclaredPaths: true,
      files: [
        ...base.files,
        { path: 'notes/extra.md', content: 'extra' },
        { path: 'artifacts/requirement-brief.md', content: 'brief' },
      ],
    });
    expect(allowed.action).toBe('created_and_started');
    const allowedFiles = harness.service.getProjectFiles(allowed.project_id);
    expect((await allowedFiles.read('notes/extra.md')).content).toBe('extra');
    expect((await allowedFiles.read('artifacts/requirement-brief.md')).content).toBe('brief');
    expect(await harness.service.listProjects()).toHaveLength(1);
  });

  it('validates and merges declared string_params, rejecting param file writes', async () => {
    const harness = await setup();
    await createNotesWorkflow(harness);
    await expect(
      startProject(harness, {
        workflowId: 'notes-flow',
        name: 'Param Project',
        files: [{ path: 'inputs/notes.md', content: 'notes' }],
        params: [{ path: 'inputs/params.json', name: 'unknown', value: 'x' }],
      }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      details: { reason: 'param_not_declared' },
    });
    await expect(
      startProject(harness, {
        workflowId: 'notes-flow',
        name: 'Param Project',
        files: [
          { path: 'inputs/notes.md', content: 'notes' },
          { path: 'inputs/params.json', content: '{}' },
        ],
      }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      details: { reason: 'param_file_conflict' },
    });
    expect(await harness.service.listProjects()).toHaveLength(0);

    const result = await startProject(harness, {
      workflowId: 'notes-flow',
      name: 'Param Project',
      files: [{ path: 'inputs/notes.md', content: 'notes' }],
      params: [{ path: 'inputs/params.json', name: 'tone', value: 'casual' }],
    });
    expect(result.written).toContainEqual(
      expect.objectContaining({ path: 'inputs/params.json', kind: 'param' }),
    );
    const params = await harness.service
      .getProjectFiles(result.project_id)
      .read('inputs/params.json');
    expect(JSON.parse(params.content ?? '')).toMatchObject({ tone: 'casual', audience: '' });
  });
});

describe('brook_project_start — existing project mode', () => {
  it('appends inputs and starts the same project without creating another', async () => {
    const harness = await setup();
    const created = (await call<{ project: { id: string; revision: number } }>(
      harness,
      'brook_create_project',
      { name: 'Existing Project', workflowId: 'requirements-development' },
    )).project;
    await call(harness, 'brook_file_write', {
      projectId: created.id,
      path: 'inputs/requirement-notes.md',
      content: 'old draft',
    });

    await expect(
      startProject(harness, {
        projectId: created.id,
        files: [{ path: 'inputs/requirement-notes.md', content: 'new owner notes' }],
      }),
    ).rejects.toMatchObject({
      code: 'state_conflict',
      details: {
        reason: 'file_conflict',
        conflicts: [expect.objectContaining({ path: 'inputs/requirement-notes.md' })],
      },
    });
    expect(harness.service.getProjectSnapshot(created.id).project.started_at).toBeNull();

    const result = await startProject(harness, {
      projectId: created.id,
      overwrite: true,
      files: [{ path: 'inputs/requirement-notes.md', content: 'new owner notes' }],
    });
    expect(result.action).toBe('appended_and_started');
    expect(result.created).toBe(false);
    expect(result.project_id).toBe(created.id);
    expect(await harness.service.listProjects()).toHaveLength(1);
    const snapshot = harness.service.getProjectSnapshot(created.id);
    expect(snapshot.project.started_at).not.toBeNull();
    expect(snapshot.agents['requirement-intake'].status).not.toBe('not_run');
    expect(
      (await harness.service.getProjectFiles(created.id).read('inputs/requirement-notes.md')).content,
    ).toBe('new owner notes');
  });

  it('refuses to start an already started project and does not write files', async () => {
    const harness = await setup();
    const result = await startProject(harness, {
      workflowId: 'requirements-development',
      name: 'Started Project',
      files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
    });
    const snapshotBefore = harness.service.getProjectSnapshot(result.project_id);
    await expect(
      startProject(harness, {
        projectId: result.project_id,
        files: [{ path: 'inputs/extra.md', content: 'extra' }],
      }),
    ).rejects.toMatchObject({
      code: 'state_conflict',
      details: {
        reason: 'project_already_started',
        project_id: result.project_id,
      },
    });
    await expect(
      startProject(harness, {
        projectId: result.project_id,
        mode: 'start',
        files: [{ path: 'inputs/extra.md', content: 'extra' }],
      }),
    ).rejects.toMatchObject({ details: { reason: 'project_already_started' } });
    expect(await harness.service.listProjects()).toHaveLength(1);
    await expect(
      harness.service.getProjectFiles(result.project_id).read('inputs/extra.md'),
    ).rejects.toMatchObject({ code: 'not_found' });
    const snapshotAfter = harness.service.getProjectSnapshot(result.project_id);
    expect(snapshotAfter.project.started_at).toBe(snapshotBefore.project.started_at);
    expect(snapshotAfter.project.revision).toBe(snapshotBefore.project.revision);
  });

  it('refuses to start when entry inputs are still missing after writing', async () => {
    const harness = await setup();
    const created = (await call<{ project: { id: string; revision: number } }>(
      harness,
      'brook_create_project',
      { name: 'Optional Only', workflowId: 'requirements-development' },
    )).project;
    await expect(
      startProject(harness, {
        projectId: created.id,
        files: [{ path: 'inputs/extra.md', content: 'extra only' }],
      }),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: {
        reason: 'input_missing',
        stage: 'post_write',
        project_id: created.id,
        missing: [expect.objectContaining({ path: 'inputs/requirement-notes.md' })],
      },
    });
    expect(harness.service.getProjectSnapshot(created.id).project.started_at).toBeNull();
    expect(harness.service.getProjectSnapshot(created.id).agents['requirement-intake'].status).toBe(
      'not_run',
    );
  });

  it('retries a failed entry agent after appending its missing input', async () => {
    // Slow down the fake runtime so the background coordinator attempt cannot
    // bump the failed agent revision while the test is running.
    const harness = await setup(undefined, (config) => {
      const fake = config.agentRuntimes.fake;
      if (fake) fake.options = { ...fake.options, delayMs: 30_000 };
    });
    await createNotesWorkflow(harness);
    const created = (await call<{ project: { id: string; revision: number } }>(
      harness,
      'brook_create_project',
      { name: 'Retry Project', workflowId: 'notes-flow' },
    )).project;
    await call(harness, 'brook_project_action', {
      projectId: created.id,
      action: 'start',
      revision: created.revision,
    });
    const failed = harness.service.getProjectSnapshot(created.id);
    expect(failed.agents['notes-intake'].status).toBe('failed');
    expect(failed.agents['notes-intake'].failure_reason).toBe('missing_inputs');
    const agentRevision = failed.agents['notes-intake'].revision;

    await expect(
      startProject(harness, { projectId: created.id, mode: 'retry' }),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: {
        reason: 'input_missing',
        stage: 'post_write',
        missing: [expect.objectContaining({ path: 'inputs/notes.md' })],
      },
    });
    const result = await startProject(harness, {
      projectId: created.id,
      mode: 'retry',
      note: 'Notes were missing',
      files: [{ path: 'inputs/notes.md', content: 'Owner notes for the retry.' }],
    });
    expect(result.action).toBe('appended_and_retried');
    expect(result.created).toBe(false);
    expect(result.project_id).toBe(created.id);
    expect(await harness.service.listProjects()).toHaveLength(1);
    const retried = harness.service.getProjectSnapshot(created.id);
    expect(retried.agents['notes-intake'].status).toBe('running');
    expect(retried.agents['notes-intake'].phase).toBe('human_work');
    expect(retried.agents['notes-intake'].revision).toBeGreaterThan(agentRevision);
    expect(retried.agents['notes-intake'].retry_note).toBe('Notes were missing');
  });

  it('rejects retry/start on a not-started project when mode does not apply', async () => {
    const harness = await setup();
    await createNotesWorkflow(harness);
    const created = (await call<{ project: { id: string; revision: number } }>(
      harness,
      'brook_create_project',
      { name: 'Not Retryable Two', workflowId: 'notes-flow' },
    )).project;
    await expect(
      startProject(harness, {
        projectId: created.id,
        mode: 'retry',
        files: [{ path: 'inputs/notes.md', content: 'notes' }],
      }),
    ).rejects.toMatchObject({
      code: 'state_conflict',
      details: { reason: 'agent_not_retryable' },
    });
    expect(harness.service.getProjectSnapshot(created.id).project.started_at).toBeNull();
  });
});

describe('brook_project_start — idempotency and concurrency', () => {
  it('replays the same project for repeated requests with the same key', async () => {
    const harness = await setup();
    const args = {
      workflowId: 'requirements-development',
      name: 'Idempotent Project',
      idempotencyKey: 'one-start-request',
      files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
    };
    const first = await startProject(harness, args);
    const second = await startProject(harness, args);
    expect(second.project_id).toBe(first.project_id);
    expect(second.route).toBe(first.route);
    expect(await harness.service.listProjects()).toHaveLength(1);

    // Without an explicit key the auto key still deduplicates the same request.
    const autoArgs = {
      workflowId: 'requirements-development',
      name: 'Auto Key Project',
      files: [{ path: 'inputs/requirement-notes.md', content: 'same content' }],
    };
    const autoFirst = await startProject(harness, autoArgs);
    const autoSecond = await startProject(harness, autoArgs);
    expect(autoSecond.project_id).toBe(autoFirst.project_id);
    expect(await harness.service.listProjects()).toHaveLength(2);
  });

  it('scopes receipts by conversation and coalesces concurrent identical calls', async () => {
    const harness = await setup();
    const args = {
      workflowId: 'requirements-development',
      name: 'Concurrent Project',
      idempotencyKey: 'concurrent-key',
      files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
    };
    const [first, second] = await Promise.all([
      startProject(harness, args, 'conv-a'),
      startProject(harness, args, 'conv-a'),
    ]);
    expect(first.project_id).toBe(second.project_id);
    expect(await harness.service.listProjects()).toHaveLength(1);

    // A different conversation has its own scope and does not replay conv-a's receipt.
    const other = await startProject(harness, args, 'conv-b');
    expect(other.project_id).not.toBe(first.project_id);
    expect(await harness.service.listProjects()).toHaveLength(2);
  });

  it('surface a concurrency conflict instead of creating duplicate projects', async () => {
    const harness = await setup();
    const created = (await call<{ project: { id: string; revision: number } }>(
      harness,
      'brook_create_project',
      { name: 'Race Project', workflowId: 'requirements-development' },
    )).project;
    const results = await Promise.allSettled([
      startProject(harness, {
        projectId: created.id,
        idempotencyKey: 'race-a',
        files: [{ path: 'inputs/requirement-notes.md', content: 'first' }],
      }, 'conv-race'),
      startProject(harness, {
        projectId: created.id,
        idempotencyKey: 'race-b',
        files: [{ path: 'inputs/requirement-notes.md', content: 'second' }],
      }, 'conv-race'),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(['state_conflict', 'revision_conflict']).toContain(rejected[0].reason.code);
    expect(rejected[0].reason.details.project_id).toBe(created.id);
    expect(rejected[0].reason.details.route).toBe(`/projects/${created.id}`);
    expect(await harness.service.listProjects()).toHaveLength(1);
  });
});

describe('internal conversation tool bridge for the new tools', () => {
  it('lists and executes the new tools with conversation-scoped idempotency', async () => {
    const harness = await setup(undefined, (config) => {
      const fake = config.agentRuntimes.fake;
      if (fake) fake.options = { ...fake.options, delayMs: 30_000 };
    });
    const created = await harness.app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: { runtime: 'fake', model: 'fake-chat' },
    });
    expect(created.statusCode).toBe(200);
    const conversation = created.json() as { id: string };
    await harness.app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { text: 'Start a workflow' },
    });
    const credentials = harness.conversations.activeTurnCredentials(conversation.id);
    expect(credentials).toBeTruthy();
    const headers = {
      authorization: `Bearer ${credentials!.token}`,
      'x-agent-protocol-version': String(AGENT_PROTOCOL_VERSION),
    };
    const toolsRes = await harness.app.inject({
      method: 'GET',
      url: `/internal/conversations/${conversation.id}/tools`,
      headers,
    });
    expect(toolsRes.statusCode).toBe(200);
    const names = (toolsRes.json() as { tools: Array<{ name: string }> }).tools.map(
      (tool) => tool.name,
    );
    expect(names).toContain('brook_workflow_candidates');
    expect(names).toContain('brook_project_start');
    expect(names).toContain('brook_recommend_workflow');
    expect(names).toContain('brook_bind_target');
    expect(names).toContain('brook_trigger_list');
    expect(names).toContain('brook_trigger_create');
    expect(names).toContain('brook_trigger_update');
    expect(names).toContain('brook_trigger_delete');
    expect(names).toContain('brook_workflow_variant');
    expect(names).toContain('brook_save_variant_as_workflow');
    expect(names).toContain('brook_variant_events');
    expect(names).toHaveLength(32);

    const callTool = (tool: string, args: Record<string, unknown>) =>
      harness.app.inject({
        method: 'POST',
        url: `/internal/conversations/${conversation.id}/tool`,
        headers,
        payload: { turnId: credentials!.turnId, tool, args },
      });
    const candidateRes = await callTool('brook_workflow_candidates', {});
    expect(candidateRes.statusCode).toBe(200);
    expect((candidateRes.json() as { ok: boolean }).ok).toBe(true);
    expect(
      (candidateRes.json() as { result: CandidatesResult }).result.candidates.length,
    ).toBeGreaterThanOrEqual(1);

    // FR-8 / AC-8.1: bind the conversation target before starting a project.
    const bindRes = await callTool('brook_bind_target', {
      kind: 'workflow',
      id: 'requirements-development',
      source: 'manual',
    });
    expect((bindRes.json() as { ok: boolean }).ok).toBe(true);

    const args = {
      workflowId: 'requirements-development',
      name: 'Bridge Project',
      idempotencyKey: 'bridge-key',
      files: [{ path: 'inputs/requirement-notes.md', content: 'bridge notes' }],
    };
    const first = await callTool('brook_project_start', args);
    const second = await callTool('brook_project_start', args);
    expect((first.json() as { ok: boolean }).ok).toBe(true);
    expect((second.json() as { ok: boolean }).ok).toBe(true);
    const firstResult = (first.json() as { result: StartResult }).result;
    const secondResult = (second.json() as { result: StartResult }).result;
    expect(secondResult.project_id).toBe(firstResult.project_id);
    expect(await harness.service.listProjects()).toHaveLength(1);

    await harness.app.inject({
      method: 'POST',
      url: `/api/conversations/${conversation.id}/cancel`,
      payload: {},
    });
  });
});

describe('start project file conflicts for parameters', () => {
  it('requires overwrite before changing an existing parameter value', async () => {
    const harness = await setup();
    await createNotesWorkflow(harness);
    const result = await startProject(harness, {
      workflowId: 'notes-flow',
      name: 'Param Conflict Project',
      files: [{ path: 'inputs/notes.md', content: 'notes' }],
      params: [{ path: 'inputs/params.json', name: 'tone', value: 'formal' }],
    });
    // Reset the agent so the project is not started? Use a second created project
    // instead: change the parameter file while the project is still not started.
    expect(result.action).toBe('created_and_started');
    const created = (await call<{ project: { id: string; revision: number } }>(
      harness,
      'brook_create_project',
      { name: 'Param Conflict Not Started', workflowId: 'notes-flow' },
    )).project;
    await harness.service
      .getProjectFiles(created.id)
      .writeText('inputs/params.json', JSON.stringify({ tone: 'formal', audience: '' }, null, 2));
    await expect(
      startProject(harness, {
        projectId: created.id,
        files: [{ path: 'inputs/notes.md', content: 'notes' }],
        params: [{ path: 'inputs/params.json', name: 'tone', value: 'casual' }],
      }),
    ).rejects.toMatchObject({
      code: 'state_conflict',
      details: { reason: 'param_conflict' },
    });
    const changed = await startProject(harness, {
      projectId: created.id,
      overwrite: true,
      files: [{ path: 'inputs/notes.md', content: 'notes' }],
      params: [{ path: 'inputs/params.json', name: 'tone', value: 'casual' }],
    });
    expect(changed.action).toBe('appended_and_started');
    const params = await harness.service
      .getProjectFiles(created.id)
      .read('inputs/params.json');
    expect(JSON.parse(params.content ?? '').tone).toBe('casual');
  });
});

async function createRealConversation(harness: Harness): Promise<string> {
  const created = await harness.app.inject({
    method: 'POST',
    url: '/api/conversations',
    payload: { runtime: 'fake', model: 'fake-chat' },
  });
  expect(created.statusCode).toBe(200);
  return (created.json() as { id: string }).id;
}

async function bindConversation(
  harness: Harness,
  conversationId: string,
  workflowId: string,
): Promise<void> {
  const res = await harness.app.inject({
    method: 'POST',
    url: `/api/conversations/${conversationId}/target`,
    payload: { kind: 'workflow', id: workflowId },
  });
  expect(res.statusCode).toBe(200);
}

async function createSimpleWorkflow(
  harness: Harness,
  id: string,
  name: string,
): Promise<{ id: string; revision: number }> {
  return call<{ id: string; revision: number }>(harness, 'brook_create', {
    kind: 'workflows',
    value: {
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
    },
  });
}

describe('conversation execution target enforcement (FR-8)', () => {
  it('allows a bound target, rejects a mismatch and an unbound conversation (AC-8.1 / AC-8.2 / AC-8.3)', async () => {
    const harness = await setup();
    const conversationId = await createRealConversation(harness);
    await expect(
      startProject(harness, {
        workflowId: 'requirements-development',
        name: 'Unbound Start',
        files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
      }, conversationId),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'target_unbound' },
    });
    expect(await harness.service.listProjects()).toHaveLength(0);

    await bindConversation(harness, conversationId, 'requirements-development');
    await expect(
      startProject(harness, {
        workflowId: 'other-flow',
        name: 'Mismatch Start',
        files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
      }, conversationId),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: {
        reason: 'target_mismatch',
        bound: { kind: 'workflow', id: 'requirements-development' },
        requested: { kind: 'workflow', id: 'other-flow' },
      },
    });
    expect(await harness.service.listProjects()).toHaveLength(0);

    const started = await startProject(harness, {
      workflowId: 'requirements-development',
      name: 'Bound Start',
      files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
    }, conversationId);
    expect(started.project_id).toMatch(/^prj_/);
    expect(await harness.service.listProjects()).toHaveLength(1);

    // FR-10 / AC-10.1: the started project is recorded on the conversation.
    const detail = (
      await harness.app.inject({ method: 'GET', url: `/api/conversations/${conversationId}` })
    ).json() as { projects: string[] };
    expect(detail.projects).toContain(started.project_id);
  });

  it('applies the same rule to brook_create_project (AC-8.4)', async () => {
    const harness = await setup();
    const conversationId = await createRealConversation(harness);
    await bindConversation(harness, conversationId, 'requirements-development');

    await expect(
      call(harness, 'brook_create_project', {
        name: 'Mismatch Create',
        workflowId: 'other-flow',
      }, conversationId),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'target_mismatch' },
    });
    expect(await harness.service.listProjects()).toHaveLength(0);

    const created = await call<{ project: { id: string } }>(
      harness,
      'brook_create_project',
      { name: 'Bound Create', workflowId: 'requirements-development' },
      conversationId,
    );
    expect(created.project.id).toMatch(/^prj_/);
    expect(await harness.service.listProjects()).toHaveLength(1);
    expect(harness.service.getProjectSnapshot(created.project.id).project.started_at).toBeNull();
  });

  it('keeps the existing behavior without a conversation context (AC-8.5)', async () => {
    const harness = await setup();
    const result = (await harness.conversations.executeTool(
      'brook_project_start',
      {
        workflowId: 'requirements-development',
        name: 'No Conversation Context',
        files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
      },
      {},
    )) as StartResult;
    expect(result.project_id).toMatch(/^prj_/);
    expect(await harness.service.listProjects()).toHaveLength(1);
  });

  it('rejects when the bound target is missing or invalid (AC-8.7)', async () => {
    const harness = await setup();
    const created = await createSimpleWorkflow(harness, 'bound-flow', 'Bound Flow');
    const conversationId = await createRealConversation(harness);
    await bindConversation(harness, conversationId, 'bound-flow');

    await call(harness, 'brook_delete', {
      kind: 'workflows',
      id: created.id,
      revision: created.revision,
    });
    await expect(
      startProject(harness, {
        workflowId: 'bound-flow',
        name: 'Deleted Target',
        files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
      }, conversationId),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'target_unavailable' },
    });
    expect(await harness.service.listProjects()).toHaveLength(0);

    // An invalid target is also rejected.
    await createSimpleWorkflow(harness, 'invalid-later', 'Invalid Later');
    const second = await createRealConversation(harness);
    await bindConversation(harness, second, 'invalid-later');
    await fs.writeFile(
      path.join(harness.appDataDir, 'workflows', 'invalid-later.yaml'),
      [
        'schema: workflow-definition/v2',
        'id: invalid-later',
        'name: Invalid Later',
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
    await expect(
      startProject(harness, {
        workflowId: 'invalid-later',
        name: 'Invalid Target',
        files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
      }, second),
    ).rejects.toMatchObject({
      code: 'business_precondition',
      details: { reason: 'target_unavailable' },
    });
    expect(await harness.service.listProjects()).toHaveLength(0);
  });

  it('fails closed when conversation metadata is corrupt', async () => {
    const harness = await setup();
    await fs.mkdir(path.join(harness.appDataDir, 'conversations', 'conv-brokenyaml1'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(harness.appDataDir, 'conversations', 'conv-brokenyaml1', 'conversation.yaml'),
      'schema: [not valid yaml\n',
      'utf8',
    );
    await expect(
      startProject(harness, {
        workflowId: 'requirements-development',
        name: 'Corrupt Metadata',
        files: [{ path: 'inputs/requirement-notes.md', content: 'notes' }],
      }, 'conv-brokenyaml1'),
    ).rejects.toMatchObject({ code: 'bad_request' });
    expect(await harness.service.listProjects()).toHaveLength(0);
  });

  it('keeps unknown tools rejected (AC-8.6)', async () => {
    const harness = await setup();
    await expect(
      call(harness, 'brook_shell', { command: 'ls' }, 'conv-start-test'),
    ).rejects.toMatchObject({ code: 'bad_request' });
  });
});

describe('brook_bind_target and brook_recommend_workflow (FR-7 / FR-6)', () => {
  it('binds a valid target with history and rejects invalid ones (AC-7.2 / AC-7.3)', async () => {
    const harness = await setup();
    const conversationId = await createRealConversation(harness);
    const bound = await call<{
      target: { kind: string; id: string; name: string; revision: number };
      changed: boolean;
    }>(harness, 'brook_bind_target', {
      kind: 'workflow',
      id: 'requirements-development',
      source: 'generated',
    }, conversationId);
    expect(bound.target).toMatchObject({
      kind: 'workflow',
      id: 'requirements-development',
    });
    expect(bound.changed).toBe(true);

    const detail = (
      await harness.app.inject({ method: 'GET', url: `/api/conversations/${conversationId}` })
    ).json() as { target: { id: string } | null };
    expect(detail.target?.id).toBe('requirements-development');
    const history = await fs.readFile(
      path.join(
        harness.appDataDir,
        'conversations',
        conversationId,
        'target_history.jsonl',
      ),
      'utf8',
    );
    expect(history).toContain('"source":"generated"');

    await fs.writeFile(
      path.join(harness.appDataDir, 'workflows', 'broken-bind-flow.yaml'),
      [
        'schema: workflow-definition/v2',
        'id: broken-bind-flow',
        'name: Broken Bind Flow',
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
    await expect(
      call(harness, 'brook_bind_target', {
        kind: 'workflow',
        id: 'broken-bind-flow',
      }, conversationId),
    ).rejects.toMatchObject({ code: 'state_conflict' });
    await expect(
      call(harness, 'brook_bind_target', {
        kind: 'workflow',
        id: 'ghost',
      }, conversationId),
    ).rejects.toMatchObject({ code: 'bad_request' });
    const after = (
      await harness.app.inject({ method: 'GET', url: `/api/conversations/${conversationId}` })
    ).json() as { target: { id: string } | null };
    expect(after.target?.id).toBe('requirements-development');
  });

  it('requires a conversation context for the new tools', async () => {
    const harness = await setup();
    await expect(
      harness.conversations.executeTool('brook_bind_target', {
        kind: 'workflow',
        id: 'requirements-development',
      }, {}),
    ).rejects.toMatchObject({ code: 'business_precondition' });
    await expect(
      harness.conversations.executeTool('brook_recommend_workflow', {
        candidates: [{ kind: 'workflow', id: 'requirements-development', reason: 'Fits.' }],
      }, {}),
    ).rejects.toMatchObject({ code: 'business_precondition' });
  });

  it('rejects malformed recommendation input', async () => {
    const harness = await setup();
    const conversationId = await createRealConversation(harness);
    await expect(
      call(harness, 'brook_recommend_workflow', { candidates: [] }, conversationId),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      call(harness, 'brook_recommend_workflow', {
        candidates: [
          { kind: 'agent', id: 'x', reason: 'bad kind' },
        ],
      }, conversationId),
    ).rejects.toMatchObject({ code: 'bad_request' });
  });
});
