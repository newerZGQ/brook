import { mkdtemp, rm, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  ENV_SECRET_MASK,
  type AgentSettings,
  type ContextView,
  type EnvironmentSettings,
  type ValidationResult,
} from '@brook/contracts';
import { AGENT_PROTOCOL_VERSION } from '@brook/agent-runtime';
import {
  TRANSFER_RUNTIME_ID,
  WORKER_PROTOCOL_VERSION,
  loadAppConfig,
  toYaml,
  type ProductService,
  type ProjectSnapshot,
} from '@brook/core';
import { buildApp } from '../src/app.js';
import { createService } from '../src/bootstrap.js';
import { SseHub } from '../src/sse.js';
import type { ConversationManager } from '../src/conversations.js';

interface Harness {
  app: FastifyInstance;
  service: ProductService;
  conversations: ConversationManager;
  appDataDir: string;
  hub: SseHub;
  close: () => Promise<void>;
}

const harnesses: Harness[] = [];

const TEST_COORDINATOR = {
  agent: 'fake',
  prompt: 'Diagnose the failed agent and either retry one agent or take no action.',
  timeout_seconds: 30,
  budget: { max_calls: 3 },
};

async function setup(
  configure?: (config: Awaited<ReturnType<typeof loadAppConfig>>) => void,
): Promise<Harness> {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-test-'));
  const config = await loadAppConfig(appDataDir);
  configure?.(config);
  const hub = new SseHub();
  const { service, conversations } = await createService({
    appDataDir,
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
    appDataDir,
    hub,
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

function header(revision: number) {
  return { 'if-match': String(revision) };
}

async function createProject(app: FastifyInstance, name = 'Payments PRD') {
  const res = await app.inject({
    method: 'POST',
    url: '/api/projects',
    payload: { name, workflowId: 'requirements-development' },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as ProjectSnapshot;
}

/**
 * Existing tests were written against the pre-reference workflow format.
 * Materialize their inline agents in the agent library, then create a v2
 * workflow that references them.
 */
async function createWorkflowFromLegacy(
  app: FastifyInstance,
  definition: {
    schema?: string;
    agents?: Array<Record<string, any>>;
    [key: string]: any;
  },
) {
  if (definition.schema !== 'workflow-definition/v1') {
    return app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { workflow: definition },
    });
  }
  const agents = definition.agents ?? [];
  for (const agent of agents) {
    await ensureTestAgent(app, agent);
  }
  const { agents: _nodes, ...rest } = definition;
  const v2 = {
    ...rest,
    coordinator: (rest as { coordinator?: unknown }).coordinator ?? TEST_COORDINATOR,
    schema: 'workflow-definition/v2',
    agents: agents.map((agent) => agent.id),
  };
  return app.inject({
    method: 'POST',
    url: '/api/workflows',
    payload: { workflow: v2 },
  });
}

async function ensureTestAgent(
  app: FastifyInstance,
  agent: Record<string, any>,
): Promise<void> {
  const ai = agent.ai
    ? {
        ...agent.ai,
        skills: agent.ai.skills ?? [],
      }
    : undefined;
  const nd: Record<string, unknown> = {
    schema: 'agent/v1',
    id: agent.id,
    name: agent.title ?? agent.name ?? agent.id,
    revision: 1,
    ...(agent.description ? { description: agent.description } : {}),
    pass_method: agent.pass_method,
    inputs: agent.inputs ?? [],
    outputs: agent.outputs ?? [],
    ...(agent.string_params ? { string_params: agent.string_params } : {}),
    ...(ai ? { ai } : {}),
    ...(agent.script ? { script: agent.script } : {}),
    ...(agent.push ? { push: agent.push } : {}),
    ...(agent.pull ? { pull: agent.pull } : {}),
    ...(agent.worker ? { worker: agent.worker } : {}),
  };
  const existing = await app.inject({
    method: 'GET',
    url: `/api/agents/${encodeURIComponent(String(agent.id))}`,
  });
  if (existing.statusCode === 200) return;
  const createdAgent = await app.inject({
    method: 'POST',
    url: '/api/agents',
    payload: { agent: nd },
  });
  if (createdAgent.statusCode !== 200) {
    throw new Error(
      `failed to materialize test agent ${String(agent.id)}: ${createdAgent.statusCode} ${createdAgent.body}`,
    );
  }
}

async function createFile(
  app: FastifyInstance,
  projectId: string,
  filePath: string,
  content: string,
) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/files`,
    payload: { path: filePath, content },
  });
  expect(res.statusCode).toBe(200);
}

async function getAgent(app: FastifyInstance, projectId: string, agentId: string) {
  const res = await app.inject({
    method: 'GET',
    url: `/api/projects/${projectId}/agents/${agentId}`,
  });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    state: { revision: number; status: string; round: number; phase: string | null };
  };
}

async function action(
  app: FastifyInstance,
  projectId: string,
  agentId: string,
  actionName: string,
  revision: number,
  payload: Record<string, unknown> = {},
) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/agents/${agentId}/${actionName}`,
    headers: header(revision),
    payload,
  });
  return res;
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
  const snapshot = service.getProjectSnapshot(projectId);
  throw new Error(
    `timed out waiting for state; agents=${JSON.stringify(
      Object.values(snapshot.agents).map((n) => ({
        id: n.agent_id,
        status: n.status,
        round: n.round,
        phase: n.phase,
        failure: n.failure_reason,
      })),
    )}`,
  );
}

async function startAndSubmitIntake(app: FastifyInstance, projectId: string) {
  let snapshot = await createProject(app);
  projectId = snapshot.project.id;
  await createFile(app, projectId, 'inputs/requirement-notes.md', '# Requirements\nPayments.');
  const startRes = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/start`,
    headers: header(snapshot.project.revision),
    payload: {},
  });
  expect(startRes.statusCode).toBe(200);
  await createFile(
    app,
    projectId,
    'artifacts/requirement-brief.md',
    '# Requirement Brief\nShort brief.',
  );
  let detail = await getAgent(app, projectId, 'requirement-intake');
  expect(detail.state.phase).toBe('human_work');
  const submitRes = await action(
    app,
    projectId,
    'requirement-intake',
    'submit',
    detail.state.revision,
  );
  expect(submitRes.statusCode).toBe(200);
  return projectId;
}

describe('Requirements Development end-to-end with the fake agent', () => {
  it('runs the full flow and records', async () => {
    const { app, service, appDataDir } = await setup();
    const created = await createProject(app);
    const projectId = created.project.id;
    await createFile(app, projectId, 'inputs/requirement-notes.md', '# Requirements\nPayments.');
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    await createFile(
      app,
      projectId,
      'artifacts/requirement-brief.md',
      '# Requirement Brief\nShort brief.',
    );
    const intake = await getAgent(app, projectId, 'requirement-intake');
    expect(intake.state.phase).toBe('human_work');
    let res = await action(app, projectId, 'requirement-intake', 'submit', intake.state.revision);
    expect(res.statusCode).toBe(200);

    // AI drafts the PRD automatically after the intake is submitted.
    await waitFor(service, projectId, (s) => s.agents['prd-draft']?.status === 'passed');
    await waitFor(
      service,
      projectId,
      (s) =>
        s.agents['prd-review']?.status === 'running' &&
        s.agents['prd-review']?.phase === 'awaiting_review',
    );

    const review = await getAgent(app, projectId, 'prd-review');
    res = await action(app, projectId, 'prd-review', 'approve', review.state.revision, {
      comment: 'PRD looks good.',
    });
    expect(res.statusCode).toBe(200);

    await waitFor(service, projectId, (s) => s.agents['technical-design']?.status === 'passed');
    await waitFor(
      service,
      projectId,
      (s) =>
        s.agents['technical-review']?.status === 'running' &&
        s.agents['technical-review']?.phase === 'awaiting_review',
    );

    const techReview = await getAgent(app, projectId, 'technical-review');
    res = await action(app, projectId, 'technical-review', 'approve', techReview.state.revision, {});
    expect(res.statusCode).toBe(200);
    await waitFor(
      service,
      projectId,
      (s) =>
        s.agents['final-approval']?.status === 'running' &&
        s.agents['final-approval']?.phase === 'awaiting_review',
    );
    const finalApproval = await getAgent(app, projectId, 'final-approval');
    res = await action(app, projectId, 'final-approval', 'approve', finalApproval.state.revision, {});
    expect(res.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.status === 'passed');

    const snapshot = service.getProjectSnapshot(projectId);
    expect(Object.values(snapshot.agents).every((n) => n.status === 'passed')).toBe(true);
    expect(snapshot.inbox.items).toHaveLength(0);

    // Review records are generated into workspace/records and are read-only.
    const records = await readdir(path.join(appDataDir, 'projects', projectId, 'workspace', 'records'));
    expect(records).toContain('prd-review.md');
    expect(records).toContain('technical-review.md');
    expect(records).toContain('final-approval.md');
    const readRecord = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=records/final-approval.md`,
    });
    expect(readRecord.json().content).toContain('Approved');
    const writeRecord = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/files/content`,
      payload: { path: 'records/final-approval.md', content: 'nope' },
    });
    expect(writeRecord.statusCode).toBe(409);

    // No runs directory, and events are auditable.
    const progressEntries = await readdir(path.join(appDataDir, 'projects', projectId, 'progress'));
    expect(progressEntries).not.toContain('runs');
    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    expect(eventsRes.statusCode).toBe(200);
    const types = (eventsRes.json().events as Array<{ type: string }>).map((e) => e.type);
    expect(types).toContain('project.created');
    expect(types).toContain('project.started');
    expect(types).toContain('agent.ai.attempt_started');
    expect(types).toContain('review.approved');
    expect(types).toContain('agent.passed');
    expect(types).not.toContain('change_request.created');

    // AI sessions/runtime state stays inside the project, under progress/runtime.
    const runtimeExists = await readdir(path.join(appDataDir, 'projects', projectId, 'progress', 'runtime'));
    expect(runtimeExists).toContain('attempts');
  });

  it('passes an agent when its declared output exists', async () => {
    const { app, service } = await setup();
    const workflowId = 'declared-output-ok';
    const assembled = await createWorkflowFromLegacy(app, {
      schema: 'workflow-definition/v1',
      id: workflowId,
      name: 'Declared Output OK',
      revision: 1,
      agents: [
        {
          id: 'output-ok',
          title: 'Output OK',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/result.md', description: 'Result' }],
          ai: { agent: 'fake', prompt: 'Write the result to artifacts/result.md.' },
        },
      ],
      edges: [],
    });
    expect(assembled.statusCode).toBe(200);

    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Declared Output OK', workflowId },
    });
    expect(created.statusCode).toBe(200);
    const project = created.json() as ProjectSnapshot;
    const start = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.project.id}/start`,
      headers: header(project.project.revision),
      payload: {},
    });
    expect(start.statusCode).toBe(200);
    await waitFor(service, project.project.id, (s) => s.agents['output-ok']?.status === 'passed');
  });

  it('fails an agent with missing_outputs when a declared output is absent', async () => {
    const { app, service } = await setup();
    const workflowId = 'declared-output-missing';
    const assembled = await createWorkflowFromLegacy(app, {
      schema: 'workflow-definition/v1',
      id: workflowId,
      name: 'Declared Output Missing',
      revision: 1,
      agents: [
        {
          id: 'output-missing',
          title: 'Output Missing',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/expected.md', description: 'Expected result' }],
          ai: { agent: 'fake', prompt: 'Write the result to artifacts/actual.md.' },
        },
      ],
      edges: [],
    });
    expect(assembled.statusCode).toBe(200);

    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Declared Output Missing', workflowId },
    });
    expect(created.statusCode).toBe(200);
    const project = created.json() as ProjectSnapshot;
    const start = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.project.id}/start`,
      headers: header(project.project.revision),
      payload: {},
    });
    expect(start.statusCode).toBe(200);
    await waitFor(
      service,
      project.project.id,
      (s) =>
        s.agents['output-missing']?.status === 'failed' &&
        s.agents['output-missing']?.failure_reason === 'missing_outputs',
    );
  });

  it('times out an AI attempt and fails the agent after one attempt', async () => {
    const { app, service } = await setup((config) => {
      const profile = config.agentProfiles['product-writer'];
      if (profile) profile.options.fakeDelayMs = 3000;
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'timeout-smoke',
      name: 'Timeout Smoke',
      revision: 1,
      agents: [
        {
          id: 'smoke',
          title: 'Smoke',
          pass_method: 'ai_ready',
          inputs: [],
          ai: {
            agent: 'product-writer',
            prompt: 'Write artifacts/smoke.md.',
            timeout_seconds: 1,
          },
        },
      ],
      edges: [],
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Timeout Test', workflowId: 'timeout-smoke' },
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
    const failed = await waitFor(
      service,
      snapshot.project.id,
      (s) => s.agents.smoke?.status === 'failed',
      15000,
    );
    expect(failed.agents.smoke.failure_reason).toBe('agent_failed');
    expect(failed.agents.smoke.round).toBe(1);
    expect(failed.agents.smoke.ai.attempt).toBe(1);
    expect(failed.status).toBe('failed');
    const events = await app.inject({
      method: 'GET',
      url: `/api/projects/${snapshot.project.id}/events?after=0&limit=200`,
    });
    const types = events.json().events as Array<{ type: string; data?: Record<string, unknown> }>;
    expect(
      types.some(
        (event) =>
          event.type === 'agent.ai.attempt_finished' &&
          event.data?.status === 'failed' &&
          event.data?.code === 'timeout',
      ),
    ).toBe(true);
  });

  it('rejects and manually retries a review agent without advancing downstream', async () => {
    const { app, service } = await setup();
    const created = await createProject(app);
    const projectId = created.project.id;
    await createFile(app, projectId, 'inputs/requirement-notes.md', '# Requirements');
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    await createFile(app, projectId, 'artifacts/requirement-brief.md', '# Brief');
    const intake = await getAgent(app, projectId, 'requirement-intake');
    await action(app, projectId, 'requirement-intake', 'submit', intake.state.revision);
    await waitFor(service, projectId, (s) => s.agents['prd-review']?.phase === 'awaiting_review');

    let review = await getAgent(app, projectId, 'prd-review');
    let res = await action(app, projectId, 'prd-review', 'reject', review.state.revision, {
      comment: 'Not acceptable.',
    });
    expect(res.statusCode).toBe(200);
    let snapshot = service.getProjectSnapshot(projectId);
    expect(snapshot.agents['prd-review'].status).toBe('failed');
    expect(snapshot.agents['prd-review'].failure_reason).toBe('rejected');
    expect(snapshot.agents['technical-design'].status).toBe('not_run');
    expect(snapshot.status).toBe('failed');
    expect(snapshot.inbox.items.some((i) => i.kind === 'agent_failed')).toBe(true);

    await waitFor(
      service,
      projectId,
      (s) =>
        s.agents['prd-review']?.coordinator.calls === 1 &&
        s.agents['prd-review'].coordinator.active_attempt_id === null &&
        s.agents['prd-review'].coordinator.last_decision != null,
    );
    review = await getAgent(app, projectId, 'prd-review');
    res = await action(app, projectId, 'prd-review', 'retry', review.state.revision);
    expect(res.statusCode).toBe(200);
    snapshot = service.getProjectSnapshot(projectId);
    expect(snapshot.agents['prd-review'].status).toBe('running');
    expect(snapshot.agents['prd-review'].round).toBe(2);
    expect(snapshot.agents['prd-review'].phase).toBe('awaiting_review');
    expect(snapshot.agents['prd-review'].failure_reason).toBeNull();
    expect(snapshot.agents['technical-design'].status).toBe('not_run');
  });

  it('allows workspace edits while AI is drafting and accepts direct input uploads', async () => {
    const { app, service } = await setup((config) => {
      const profile = config.agentProfiles['product-writer'];
      if (profile) profile.options.fakeDelayMs = 400;
    });
    const created = await createProject(app);
    const projectId = created.project.id;
    await createFile(app, projectId, 'inputs/requirement-notes.md', '# Requirements');
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    await createFile(app, projectId, 'artifacts/requirement-brief.md', '# Brief');
    const intake = await getAgent(app, projectId, 'requirement-intake');
    await action(app, projectId, 'requirement-intake', 'submit', intake.state.revision);
    const drafting = await waitFor(service, projectId, (s) => s.agents['prd-draft']?.phase === 'ai_drafting');
    expect(drafting.agents['prd-draft'].status).toBe('running');

    const manual = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/files/content`,
      payload: { path: 'artifacts/prd.md', content: 'manual edit during drafting' },
    });
    expect(manual.statusCode).toBe(200);
    // Inputs remain editable while AI runs; the current attempt uses its snapshot.
    const input = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/files/content`,
      payload: { path: 'inputs/requirement-notes.md', content: '# Requirements v2' },
    });
    expect(input.statusCode).toBe(200);

    await waitFor(service, projectId, (s) => s.agents['prd-draft']?.status === 'passed');
    const prd = await readFile(
      path.join(
        (await getProjectPath(service, projectId)),
        'workspace',
        'artifacts',
        'prd.md',
      ),
      'utf8',
    );
    expect(prd).not.toContain('manual edit during drafting');
  });

  it('allows same-origin access through a host port mapping and rejects foreign origins', async () => {
    const { app } = await setup();
    const mapped = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: {
        host: '192.0.2.10:18788',
        origin: 'http://192.0.2.10:18788',
      },
    });
    expect(mapped.statusCode).toBe(200);
    const foreign = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: {
        host: '192.0.2.10:18788',
        origin: 'http://evil.example',
      },
    });
    expect(foreign.statusCode).toBe(403);
    const dev = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'http://localhost:5173' },
    });
    expect(dev.statusCode).toBe(200);
  });

  it('manages agents and assembles them into a workflow', async () => {
    const { app, service } = await setup();
    const builtins = await app.inject({ method: 'GET', url: '/api/agents' });
    expect(builtins.statusCode).toBe(200);
    expect(builtins.json().agents.map((agent: { id: string }) => agent.id)).toEqual(
      expect.arrayContaining(['owner-submit', 'ai-draft', 'review']),
    );

    const create = await app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        agent: {
          schema: 'agent/v1',
          id: 'analysis-draft',
          name: 'Analysis Draft',
          revision: 1,
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/analysis.md', description: 'Analysis result' }],
          ai: { agent: 'engineering', prompt: 'Write the analysis to artifacts/analysis.md.' },
        },
      },
    });
    expect(create.statusCode).toBe(200);
    expect(create.json().id).toBe('analysis-draft');

    const agents = await app.inject({ method: 'GET', url: '/api/agents' });
    const summary = agents.json().agents.find((agent: { id: string }) => agent.id === 'analysis-draft');
    expect(summary.defaultAgent).toBe('engineering');
    expect(summary.inputs).toEqual([]);
    expect(summary.outputs).toEqual([
      { path: 'artifacts/analysis.md', description: 'Analysis result' },
    ]);

    const context = await app.inject({ method: 'GET', url: '/api/context' });
    expect(context.statusCode).toBe(200);
    const contextView = context.json() as ContextView;
    expect(contextView.schema).toBe('context/v2');
    expect(contextView.paths).toEqual([]);
    expect(contextView.appDataDir).toBe(service.systemInfo().appDataDir);

    const updated = await app.inject({
      method: 'PUT',
      url: '/api/agents/analysis-draft',
      headers: header(1),
      payload: {
        ...create.json(),
        ai: { ...create.json().ai, agent: 'product-writer' },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().revision).toBe(2);
    expect(updated.json().ai.agent).toBe('product-writer');

    const stale = await app.inject({
      method: 'PUT',
      url: '/api/agents/analysis-draft',
      headers: header(1),
      payload: { ...updated.json(), description: 'stale' },
    });
    expect(stale.statusCode).toBe(409);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/agents/validate',
      payload: {
        agent: {
          schema: 'agent/v1',
          id: 'bad-agent',
          name: 'Bad',
          pass_method: 'ai_ready',
          inputs: [],
        },
      },
    });
    expect(invalid.json().valid).toBe(false);

    const assembled = await createWorkflowFromLegacy(app, {
          schema: 'workflow-definition/v1',
          id: 'agent-assembled',
          name: 'Agent Assembled',
          revision: 1,
          agents: [
            {
              id: 'analysis-draft',
              title: 'Analysis Draft',
              pass_method: 'ai_ready',
              inputs: [],
              ai: {
                agent: 'product-writer',
                prompt: 'Write the analysis to artifacts/analysis.md.',
              },
              agent_ref: { id: 'analysis-draft', name: 'Analysis Draft', revision: 2 },
            },
            {
              id: 'review',
              title: 'Review',
              pass_method: 'review',
              inputs: [{ path: 'artifacts/analysis.md', required: true }],
              agent_ref: { id: 'review', name: 'Review', revision: 1 },
            },
          ],
          edges: [{ from: 'analysis-draft', to: 'review' }],
    });
    expect(assembled.statusCode).toBe(200);
    const assembledDetail = (
      await app.inject({ method: 'GET', url: '/api/workflows/agent-assembled' })
    ).json();
    expect(assembledDetail.workflow.agents[0]).toBe('analysis-draft');
    expect(assembledDetail.agents[0].ai.agent).toBe('product-writer');
  });

  it('validates workflows and enforces optimistic concurrency', async () => {
    const { app } = await setup();
    const workflows = await app.inject({ method: 'GET', url: '/api/workflows' });
    expect(workflows.json().workflows.map((t: { id: string }) => t.id)).toContain(
      'requirements-development',
    );
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/agents/validate',
      payload: {
        agent: {
          schema: 'agent/v1',
          id: 'invalid-agent',
          name: 'Invalid Agent',
          revision: 1,
          pass_method: 'ai_ready',
          inputs: [{ path: 'inputs/a.md', required: true }],
          string_params: {
            path: 'records/params.json',
            entries: [{ name: 'x', value: 'y', description: 'd' }],
          },
        },
      },
    });
    expect(invalid.json().valid).toBe(false);
    const codes = invalid
      .json()
      .errors.map((e: { code: string }) => e.code);
    expect(codes).toContain('ai_ready_without_ai');
    expect(codes).toContain('invalid_string_params_path');

    const original = await app.inject({ method: 'GET', url: '/api/workflows/requirements-development' });
    const workflow = original.json().workflow;
    const updated = await app.inject({
      method: 'PUT',
      url: '/api/workflows/requirements-development',
      headers: header(workflow.revision),
      payload: { ...workflow, description: 'Updated description' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().revision).toBe(workflow.revision + 1);

    const stale = await app.inject({
      method: 'PUT',
      url: '/api/workflows/requirements-development',
      headers: header(workflow.revision),
      payload: { ...workflow, description: 'Stale update' },
    });
    expect(stale.statusCode).toBe(409);
  });

  it('does not copy workflow-level initial inputs into new projects', async () => {
    const { app, service } = await setup();
    await ensureTestAgent(app, {
      id: 'stage',
      title: 'Stage',
      pass_method: 'owner_submit',
      inputs: [{ path: 'inputs/notes.md', required: true }],
    });
    const workflow = {
      schema: 'workflow-definition/v2',
      id: 'legacy-initial-inputs',
      name: 'Legacy Initial Inputs',
      revision: 1,
      initial_inputs: [{ path: 'inputs/notes.md', content: '# Notes' }],
      agents: ['stage'],
      edges: [],
      coordinator: TEST_COORDINATOR,
    };
    const createdWorkflow = await app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: { workflow },
    });
    expect(createdWorkflow.statusCode).toBe(200);
    const createdWorkflowBody = createdWorkflow.json();
    expect('initial_inputs' in createdWorkflowBody).toBe(false);
    expect('defaults' in createdWorkflowBody).toBe(false);

    const createdProject = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Legacy Initial Inputs Project', workflowId: 'legacy-initial-inputs' },
    });
    expect(createdProject.statusCode).toBe(200);
    const project = createdProject.json() as ProjectSnapshot;
    const files = await app.inject({
      method: 'GET',
      url: `/api/projects/${project.project.id}/files?path=`,
    });
    expect(files.json().entries.map((entry: { name: string }) => entry.name)).not.toContain(
      'inputs',
    );

    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.project.id}/start`,
      headers: header(project.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    await waitFor(
      service,
      project.project.id,
      (s) =>
        s.agents.stage?.status === 'failed' &&
        s.agents.stage.failure_reason === 'missing_inputs',
    );
  });

  it('allows arbitrary workspace paths for inputs', async () => {
    const { app, service } = await setup();
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'arbitrary-paths',
      name: 'Arbitrary Paths',
      revision: 1,
      agents: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [{ path: 'teams/alpha/notes.md', required: true }],
          ai: {
            agent: 'product-writer',
            prompt: 'Draft the report and write teams/beta/report.md.',
          },
        },
      ],
      edges: [],
    };

    await ensureTestAgent(app, workflow.agents[0]);

    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);

    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Arbitrary Paths', workflowId: 'arbitrary-paths' },
    });
    expect(created.statusCode).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;

    await createFile(app, projectId, 'teams/alpha/notes.md', '# Notes\nStart here.');

    const root = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files?path=`,
    });
    expect(root.statusCode).toBe(200);
    const rootNames = root.json().entries.map((entry: { name: string }) => entry.name);
    expect(rootNames).toContain('teams');
    expect(rootNames).toContain('records');
    expect(rootNames).not.toContain('inputs');
    expect(rootNames).not.toContain('artifacts');

    await createFile(app, projectId, 'teams/gamma/extra.md', 'Extra context');

    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);

    await waitFor(service, projectId, (s) => s.agents.draft?.status === 'passed');

    const report = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=teams/beta/report.md`,
    });
    expect(report.statusCode).toBe(200);
    expect(report.json().content).toContain('Draft generated by the fake agent');
  });

  it('writes agent string parameters to one JSON file and interpolates them into prompts', async () => {
    const { app, service } = await setup();
    const string_params = {
      path: 'inputs/params.json',
      entries: [
        {
          name: 'tone',
          value: 'concise',
          description: 'Tone of voice for the document',
          required: true,
        },
        { name: 'audience', value: 'developers', description: 'Primary reader', required: true },
      ],
    };
    const agent = {
      id: 'params-draft',
      title: 'Params Draft',
      pass_method: 'ai_ready' as const,
      inputs: [],
      string_params,
      ai: {
        agent: 'fake',
        prompt:
          'tone={{tone}}; audience={{audience}}; missing={{missing}}. Write artifacts/params.md.',
      },
    };
    await ensureTestAgent(app, agent);
    const workflow = await createWorkflowFromLegacy(app, {
      schema: 'workflow-definition/v1',
      id: 'params-workflow',
      name: 'Params Workflow',
      revision: 1,
      agents: [agent],
      edges: [],
    });
    expect(workflow.statusCode).toBe(200);
    const agentResponse = await app.inject({ method: 'GET', url: '/api/agents/params-draft' });
    expect(agentResponse.statusCode).toBe(200);
    expect(agentResponse.json().string_params.entries[0].description).toBe(
      'Tone of voice for the document',
    );
    expect(agentResponse.json().string_params.entries[0].required).toBe(true);

    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Params Project', workflowId: 'params-workflow' },
    });
    expect(created.statusCode).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;
    const parameterFile = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=inputs/params.json`,
    });
    expect(parameterFile.statusCode).toBe(200);
    expect(JSON.parse(parameterFile.json().content as string)).toEqual({
      tone: 'concise',
      audience: 'developers',
    });

    const edited = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/files/content`,
      payload: {
        path: 'inputs/params.json',
        content: '{"audience":"executives"}\n',
      },
    });
    expect(edited.statusCode).toBe(200);
    const start = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    expect(start.statusCode).toBe(200);
    await waitFor(
      service,
      projectId,
      (s) =>
        s.agents['params-draft']?.status === 'failed' &&
        s.agents['params-draft'].failure_reason === 'missing_inputs',
    );
    const restore = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/files/content`,
      payload: {
        path: 'inputs/params.json',
        content: '{"tone":"formal","audience":"executives"}\n',
      },
    });
    expect(restore.statusCode).toBe(200);
    await waitFor(
      service,
      projectId,
      (s) =>
        s.agents['params-draft']?.coordinator.calls === 1 &&
        s.agents['params-draft'].coordinator.active_attempt_id === null &&
        s.agents['params-draft'].coordinator.last_decision != null,
    );
    const failedAgent = await getAgent(app, projectId, 'params-draft');
    const retry = await action(
      app,
      projectId,
      'params-draft',
      'retry',
      failedAgent.state.revision,
    );
    expect(retry.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.agents['params-draft']?.status === 'passed');
    const output = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/params.md`,
    });
    expect(output.statusCode).toBe(200);
    const text = output.json().content as string;
    expect(text).toContain('tone=formal');
    expect(text).toContain('audience=executives');
    expect(text).toContain('missing={{missing}}');
  });

  it('deletes workflows and agents with revision checks', async () => {
    const { app } = await setup();
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'delete-workflow',
      name: 'Delete Workflow',
      revision: 1,
      agents: [
        { id: 'stage', title: 'Stage', pass_method: 'owner_submit', inputs: [] },
      ],
      edges: [],
    };
    const createdWorkflow = await createWorkflowFromLegacy(app, workflow);
    expect(createdWorkflow.statusCode).toBe(200);
    const staleWorkflowDelete = await app.inject({
      method: 'DELETE',
      url: '/api/workflows/delete-workflow',
      headers: { 'if-match': '0', 'content-type': 'application/json' },
      payload: {},
    });
    expect(staleWorkflowDelete.statusCode).toBe(409);
    const workflowDelete = await app.inject({
      method: 'DELETE',
      url: '/api/workflows/delete-workflow',
      headers: { 'if-match': '1', 'content-type': 'application/json' },
      payload: {},
    });
    expect(workflowDelete.statusCode).toBe(200);
    const missingWorkflow = await app.inject({
      method: 'GET',
      url: '/api/workflows/delete-workflow',
    });
    expect(missingWorkflow.statusCode).toBe(404);

    const agent = {
      schema: 'agent/v1',
      id: 'delete-agent',
      name: 'Delete Agent',
      revision: 1,
      pass_method: 'owner_submit',
      inputs: [],
    };
    const createdCard = await app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: { agent },
    });
    expect(createdCard.statusCode).toBe(200);
    const staleCardDelete = await app.inject({
      method: 'DELETE',
      url: '/api/agents/delete-agent',
      headers: { 'if-match': '0', 'content-type': 'application/json' },
      payload: {},
    });
    expect(staleCardDelete.statusCode).toBe(409);
    const cardDelete = await app.inject({
      method: 'DELETE',
      url: '/api/agents/delete-agent',
      headers: { 'if-match': '1', 'content-type': 'application/json' },
      payload: {},
    });
    expect(cardDelete.statusCode).toBe(200);
    const missingCard = await app.inject({
      method: 'GET',
      url: '/api/agents/delete-agent',
    });
    expect(missingCard.statusCode).toBe(404);
  });
});

describe('agent owner questions', () => {
  function configureQuestions(
    askQuestions: string[],
  ): (config: Awaited<ReturnType<typeof loadAppConfig>>) => void {
    return (config) => {
      const profile = config.agentProfiles['product-writer'];
      if (profile) profile.options.fake = { askQuestions };
    };
  }

  function singleAgentWorkflow(
    id: string,
    askUserLevel: 'off' | 'low' | 'medium' | 'high' | undefined,
    timeoutSeconds = 30,
  ) {
    return {
      schema: 'workflow-definition/v1',
      id,
      name: 'Question Smoke',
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
            timeout_seconds: timeoutSeconds,
            ...(askUserLevel ? { ask_user_level: askUserLevel } : {}),
          },
        },
      ],
      edges: [],
    };
  }

  async function startSingleAgentProject(
    app: FastifyInstance,
    workflowId: string,
    askUserLevel: 'off' | 'low' | 'medium' | 'high' | undefined,
    timeoutSeconds = 30,
  ): Promise<string> {
    const workflowRes = await createWorkflowFromLegacy(
      app,
      singleAgentWorkflow(workflowId, askUserLevel, timeoutSeconds),
    );
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Question Project', workflowId },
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
    return snapshot.project.id;
  }

  async function getDraftDetail(app: FastifyInstance, projectId: string) {
    const res = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/agents/draft`,
    });
    expect(res.statusCode).toBe(200);
    return res.json() as {
      state: { revision: number; status: string; phase: string | null };
      questions: Array<{
        id: string;
        status: string;
        question: string;
        answer: string | null;
        close_reason: string | null;
        attempt: number;
      }>;
      ai: {
        askUserLevel: string;
        questionLimit: number;
        questionsUsedThisRound: number;
        activeAttemptId: string | null;
      };
      availableActions: string[];
    };
  }

  async function answerDraft(
    app: FastifyInstance,
    projectId: string,
    questionId: string,
    answer: string,
  ) {
    const detail = await getDraftDetail(app, projectId);
    return app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/agents/draft/questions/${questionId}/answer`,
      headers: header(detail.state.revision),
      payload: { answer },
    });
  }

  it('persists a question, records the owner answer, and resumes the same attempt', async () => {
    const question = 'Should the PRD cover offline mode?';
    const answer = 'Yes. Include offline cache and conflict handling.';
    const { app, service } = await setup(configureQuestions([question]));
    const projectId = await startSingleAgentProject(app, 'question-happy', 'medium');
    await waitFor(service, projectId, (s) => s.agents.draft?.phase === 'awaiting_answer');

    const snapshot = service.getProjectSnapshot(projectId);
    const record = snapshot.questions.draft?.find((entry) => entry.status === 'open');
    expect(record).toBeTruthy();
    expect(record!.question).toBe(question);
    expect(record!.attempt).toBe(1);
    expect(record!.round).toBe(1);
    expect(
      snapshot.inbox.items.some(
        (item) =>
          item.kind === 'agent_question' &&
          item.questionId === record!.id &&
          item.questionPreview === question,
      ),
    ).toBe(true);

    const detail = await getDraftDetail(app, projectId);
    expect(detail.state.phase).toBe('awaiting_answer');
    expect(detail.questions).toHaveLength(1);
    expect(detail.ai.askUserLevel).toBe('medium');
    expect(detail.ai.questionLimit).toBe(3);
    expect(detail.ai.questionsUsedThisRound).toBe(1);
    expect(detail.ai.activeAttemptId).toBeTruthy();
    expect(detail.availableActions).toContain('stop-agent');
    const manualWrite = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/files/content`,
      payload: { path: 'artifacts/draft.md', content: 'manual edit while waiting' },
    });
    expect(manualWrite.statusCode).toBe(200);

    const answerRes = await answerDraft(app, projectId, record!.id, answer);
    expect(answerRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.agents.draft?.status === 'passed');

    const passed = service.getProjectSnapshot(projectId);
    const answered = passed.questions.draft?.find((entry) => entry.id === record!.id);
    expect(answered?.status).toBe('answered');
    expect(answered?.answer).toBe(answer);
    expect(answered?.answered_by).toBe('local-owner');
    expect(answered?.answered_at).toBeTruthy();
    expect(passed.agents.draft.ai.attempt).toBe(1);
    expect(passed.inbox.items.some((item) => item.kind === 'agent_question')).toBe(false);

    const draftContent = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/draft.md`,
    });
    expect(draftContent.statusCode).toBe(200);
    expect(draftContent.json().content).toContain(answer);

    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const eventTypes = (eventsRes.json().events as Array<{ type: string }>).map(
      (event) => event.type,
    );
    expect(eventTypes).toContain('agent.ai.question_asked');
    expect(eventTypes).toContain('agent.ai.question_answered');

    const progressQuestions = await readFile(
      path.join(await getProjectPath(service, projectId), 'progress', 'questions', 'draft.json'),
      'utf8',
    );
    expect(JSON.parse(progressQuestions)[0].answer).toBe(answer);

    const secondAnswer = await answerDraft(app, projectId, record!.id, 'Second answer');
    expect(secondAnswer.statusCode).toBe(409);
  });

  it('pauses the attempt timeout while waiting for an answer', async () => {
    const { app, service } = await setup(configureQuestions(['A quick question?']));
    const projectId = await startSingleAgentProject(app, 'question-timeout', 'medium', 2);
    await waitFor(service, projectId, (s) => s.agents.draft?.phase === 'awaiting_answer');
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const waiting = service.getProjectSnapshot(projectId);
    expect(waiting.agents.draft.status).toBe('running');
    expect(waiting.agents.draft.phase).toBe('awaiting_answer');
    expect(waiting.agents.draft.failure_reason).toBeNull();
    const detail = await getDraftDetail(app, projectId);
    const answerRes = await answerDraft(app, projectId, detail.questions[0]!.id, 'Answered in time.');
    expect(answerRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.agents.draft?.status === 'passed');
  });

  it('enforces the low-level per-round question cap', async () => {
    const { app, service } = await setup(configureQuestions(['First question?', 'Second question?']));
    const projectId = await startSingleAgentProject(app, 'question-cap', 'low');
    await waitFor(service, projectId, (s) => s.agents.draft?.phase === 'awaiting_answer');
    const detail = await getDraftDetail(app, projectId);
    const answerRes = await answerDraft(app, projectId, detail.questions[0]!.id, 'First answer.');
    expect(answerRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.agents.draft?.status === 'passed');
    const passed = service.getProjectSnapshot(projectId);
    expect(passed.questions.draft).toHaveLength(1);
    const draftContent = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/draft.md`,
    });
    expect(draftContent.json().content).toContain('question limit for this round is 1');
  });

  it('treats a legacy ai config without ask_user_level as off', async () => {
    const { app, service } = await setup(configureQuestions(['Should not be allowed?']));
    const projectId = await startSingleAgentProject(app, 'question-legacy', undefined);
    await waitFor(service, projectId, (s) => s.agents.draft?.status === 'passed');
    const passed = service.getProjectSnapshot(projectId);
    expect(passed.questions.draft ?? []).toHaveLength(0);
    const detail = await getDraftDetail(app, projectId);
    expect(detail.ai.askUserLevel).toBe('off');
    expect(detail.ai.questionLimit).toBe(0);
  });

  it('passes answered questions into the next manual attempt with their round and attempt context', async () => {
    let configRef: Awaited<ReturnType<typeof loadAppConfig>> | null = null;
    const { app, service } = await setup((config) => {
      configRef = config;
      const profile = config.agentProfiles['product-writer'];
      if (profile) {
        profile.options.fake = {
          askQuestions: ['Which regions must the PRD cover?'],
          askQuestionsOnAttempt: 1,
          failAfterQuestions: true,
        };
      }
    });
    const projectId = await startSingleAgentProject(app, 'question-context', 'medium', 30);
    await waitFor(service, projectId, (s) => s.agents.draft?.phase === 'awaiting_answer');
    const detail = await getDraftDetail(app, projectId);
    const answerRes = await answerDraft(
      app,
      projectId,
      detail.questions[0]!.id,
      'Cover EU and US regions.',
    );
    expect(answerRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.agents.draft?.status === 'failed');
    await waitFor(
      service,
      projectId,
      (s) =>
        s.agents.draft?.coordinator.calls === 1 &&
        s.agents.draft.coordinator.active_attempt_id === null &&
        s.agents.draft.coordinator.last_decision != null,
    );

    // The retry attempt succeeds without asking the question again.
    if (configRef) configRef.agentProfiles['product-writer']!.options.fake = {};
    const failed = await getAgent(app, projectId, 'draft');
    const retryRes = await action(app, projectId, 'draft', 'retry', failed.state.revision);
    expect(retryRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.agents.draft?.status === 'passed');
    const passed = service.getProjectSnapshot(projectId);
    expect(passed.agents.draft.round).toBe(2);
    expect(passed.agents.draft.ai.attempt).toBe(1);
    expect(passed.questions.draft).toHaveLength(1);
    const draftContent = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/draft.md`,
    });
    expect(draftContent.json().content).toContain('Previously answered questions');
    expect(draftContent.json().content).toContain('Which regions must the PRD cover?');
    expect(draftContent.json().content).toContain('Cover EU and US regions.');
    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const finished = (eventsRes.json().events as Array<{
      type: string;
      data?: Record<string, unknown>;
    }>).filter((event) => event.type === 'agent.ai.attempt_finished');
    expect(finished.some((event) => event.data?.status === 'failed')).toBe(true);
    expect(finished.some((event) => event.data?.status === 'succeeded')).toBe(true);
  });

  it('stops a waiting attempt, closes the question, and rejects late answers', async () => {
    const { app, service } = await setup(configureQuestions(['Please answer or stop me.']));
    const projectId = await startSingleAgentProject(app, 'question-stop', 'medium');
    await waitFor(service, projectId, (s) => s.agents.draft?.phase === 'awaiting_answer');
    const detail = await getDraftDetail(app, projectId);
    const stopRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/agents/draft/stop-agent`,
      headers: header(detail.state.revision),
      payload: {},
    });
    expect(stopRes.statusCode).toBe(200);
    const stopped = service.getProjectSnapshot(projectId);
    expect(stopped.agents.draft.status).toBe('failed');
    expect(stopped.agents.draft.failure_reason).toBe('aborted_by_owner');
    expect(stopped.agents.draft.phase).toBeNull();
    const closed = stopped.questions.draft?.[0];
    expect(closed?.status).toBe('closed');
    expect(closed?.close_reason).toBe('stopped_by_owner');
    expect(stopped.inbox.items.some((item) => item.kind === 'agent_question')).toBe(false);
    const afterStop = await getDraftDetail(app, projectId);
    expect(afterStop.availableActions).toContain('retry');
    expect(afterStop.availableActions).not.toContain('stop-agent');
    const lateAnswer = await answerDraft(app, projectId, closed!.id, 'Too late.');
    expect(lateAnswer.statusCode).toBe(409);
    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const eventTypes = (eventsRes.json().events as Array<{ type: string }>).map(
      (event) => event.type,
    );
    expect(eventTypes).toContain('agent.ai.attempt_aborted_by_owner');
    expect(eventTypes).toContain('agent.ai.question_closed');
  });

  it('closes an open question when the service restarts and recovers the attempt', async () => {
    const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-restart-test-'));
    let first: ProductService | undefined;
    let second: ProductService | undefined;
    try {
      const config = await loadAppConfig(appDataDir);
      first = (
        await createService({
          appDataDir,
          config,
          hub: new SseHub(),
          toolApiBase: 'http://127.0.0.1:1',
          deferScheduling: true,
        })
      ).service;
      const legacyWorkflow = singleAgentWorkflow('question-restart', 'medium', 30);
      for (const agent of legacyWorkflow.agents) {
        await first.createAgent({
          schema: 'agent/v1',
          id: agent.id,
          name: agent.title,
          revision: 1,
          pass_method: agent.pass_method,
          inputs: agent.inputs,
          ai: { ...agent.ai, skills: [] },
        });
      }
      await first.createWorkflow({
        ...legacyWorkflow,
        schema: 'workflow-definition/v2',
        agents: legacyWorkflow.agents.map((agent) => agent.id),
        coordinator: TEST_COORDINATOR,
      });
      const created = await first.createProject({
        name: 'Restart Project',
        workflowId: 'question-restart',
      });
      const projectPath = (await first.listProjects()).find(
        (project) => project.id === created.project.id,
      )!.path;
      const agent = created.agents.draft;
      const now = new Date().toISOString();
      await writeFile(
        path.join(projectPath, 'progress', 'agents', 'draft', 'agent.yaml'),
        toYaml({
          ...agent,
          status: 'running',
          round: 1,
          phase: 'awaiting_answer',
          revision: agent.revision + 1,
          ai: { attempt: 1, completed_round: 0, active_attempt_id: 'att_restart' },
          updated_at: now,
        }),
        'utf8',
      );
      await writeFile(
        path.join(projectPath, 'progress', 'questions', 'draft.json'),
        JSON.stringify(
          [
            {
              schema: 'agent-question/v1',
              id: 'q_restart',
              agent_id: 'draft',
              round: 1,
              attempt_id: 'att_restart',
              attempt: 1,
              seq: 1,
              question: 'Will you survive the restart?',
              status: 'open',
              asked_at: now,
              answer: null,
              answered_at: null,
              answered_by: null,
              closed_at: null,
              close_reason: null,
            },
          ],
          null,
          2,
        ),
        'utf8',
      );
      await first.shutdown();
      first = undefined;

      second = (
        await createService({
          appDataDir,
          config: await loadAppConfig(appDataDir),
          hub: new SseHub(),
          toolApiBase: 'http://127.0.0.1:1',
          deferScheduling: true,
        })
      ).service;
      const recovered = second.getProjectSnapshot(created.project.id);
      expect(recovered.questions.draft?.[0]?.status).toBe('closed');
      expect(recovered.questions.draft?.[0]?.close_reason).toBe('service_restart');
      expect(recovered.agents.draft.status).toBe('failed');
      expect(recovered.agents.draft.failure_reason).toBe('agent_failed');
      expect(recovered.agents.draft.phase).toBeNull();
      expect(recovered.agents.draft.ai.active_attempt_id).toBeNull();
      expect(recovered.inbox.items.some((item) => item.kind === 'agent_question')).toBe(false);
    } finally {
      await second?.shutdown().catch(() => undefined);
      await first?.shutdown().catch(() => undefined);
      await rm(appDataDir, { recursive: true, force: true });
    }
  });
});

describe('manual retry and coordinator', () => {
  it('retries from any agent and reruns its downstream agents', async () => {
    const { app, service } = await setup();
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'retry-demo',
      name: 'Retry Demo',
      revision: 1,
      agents: [
        {
          id: 'intake',
          title: 'Intake',
          pass_method: 'owner_submit',
          inputs: [{ path: 'inputs/notes.md', required: true }],
        },
        {
          id: 'server',
          title: 'Server Design',
          pass_method: 'ai_ready',
          inputs: [{ path: 'artifacts/requirements.md', required: true }],
          ai: {
            agent: 'engineering',
            prompt: 'Draft the technical design and write artifacts/design.md.',
            timeout_seconds: 30,
          },
        },
        {
          id: 'client',
          title: 'Client Review',
          pass_method: 'review',
          inputs: [{ path: 'artifacts/design.md', required: true }],
          ai: {
            agent: 'product-writer',
            prompt: 'Write a review report to artifacts/review-report.md.',
            timeout_seconds: 30,
          },
        },
      ],
      edges: [
        { from: 'intake', to: 'server' },
        { from: 'server', to: 'client' },
      ],
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Retry Demo Project', workflowId: 'retry-demo' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    await createFile(app, projectId, 'inputs/notes.md', '# Notes\nBuild the service.');
    let res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    await createFile(app, projectId, 'artifacts/requirements.md', '# Requirements\nInitial scope.');
    const intake = await getAgent(app, projectId, 'intake');
    res = await action(app, projectId, 'intake', 'submit', intake.state.revision);
    expect(res.statusCode).toBe(200);

    await waitFor(service, projectId, (s) => s.agents.server?.status === 'passed');
    await waitFor(
      service,
      projectId,
      (s) =>
        s.agents.client?.status === 'running' &&
        s.agents.client?.phase === 'awaiting_review' &&
        s.agents.client?.round === 1,
    );
    const client = await getAgent(app, projectId, 'client');
    res = await action(app, projectId, 'client', 'approve', client.state.revision, {});
    expect(res.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.agents.client?.status === 'passed');

    // Retry the passed AI agent itself. It and the downstream review agent reset.
    const serverDetailRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/agents/server`,
    });
    const serverDetail = serverDetailRes.json() as {
      state: { revision: number };
      availableActions: string[];
      coordinator: { calls: number; maxCalls: number } | null;
    };
    expect(serverDetail.availableActions).toContain('retry');
    expect(serverDetail.coordinator).not.toBeNull();
    res = await action(app, projectId, 'server', 'retry', serverDetail.state.revision, {
      note: 'Rerun with the corrected policy.',
    });
    expect(res.statusCode).toBe(200);
    const retried = service.getProjectSnapshot(projectId);
    expect(retried.agents.server.status).toBe('running');
    expect(retried.agents.server.round).toBe(2);
    expect(retried.agents.server.retry_note).toBe('Rerun with the corrected policy.');
    expect(retried.agents.client.status).toBe('not_run');

    await waitFor(
      service,
      projectId,
      (s) =>
        s.agents.server?.status === 'passed' &&
        s.agents.server?.round === 2 &&
        s.agents.client?.round === 2 &&
        s.agents.client?.phase === 'awaiting_review',
    );
    const designContent = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/design.md`,
    });
    expect(designContent.statusCode).toBe(200);
    expect(designContent.json().content).toContain('Rerun with the corrected policy.');
    expect(service.getProjectSnapshot(projectId).agents.intake.round).toBe(1);
  });

  it('lets the coordinator retry a failure and injects its reason into the target prompt', async () => {
    const { app, service } = await setup((config) => {
      config.agentProfiles['coord-slow'] = {
        runtime: 'fake',
        options: {
          fakeDelayMs: 1500,
          fake: {
            coordinatorDecision: {
              action: 'retry',
              target_agent_id: 'draft',
              reason: 'Create the missing brief and retry.',
            },
          },
        },
      };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'coordinator-retry',
      name: 'Coordinator Retry',
      revision: 1,
      agents: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [{ path: 'inputs/notes.md', required: true }],
          ai: {
            agent: 'product-writer',
            prompt: 'Draft the deliverable and write artifacts/draft.md.',
          },
        },
      ],
      edges: [],
      coordinator: {
        agent: 'coord-slow',
        prompt: 'Diagnose failures and decide whether to retry one agent.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Coordinator Retry Project', workflowId: 'coordinator-retry' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.agents.draft?.status === 'failed');
    expect(service.getProjectSnapshot(projectId).agents.draft.failure_reason).toBe('missing_inputs');

    // Supply the missing input while the delayed coordinator is still evaluating.
    await createFile(app, projectId, 'inputs/notes.md', '# Notes\nShip it.');
    const passed = await waitFor(
      service,
      projectId,
      (s) => s.agents.draft?.status === 'passed',
      15000,
    );
    expect(passed.agents.draft.round).toBe(2);
    expect(passed.agents.draft.coordinator.last_decision?.action).toBe('retry');
    expect(passed.agents.draft.coordinator.last_decision?.target_agent_id).toBe('draft');
    expect(passed.agents.draft.coordinator.last_decision?.reason).toContain('missing brief');
    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    expect(
      (eventsRes.json().events as Array<{ type: string; data?: Record<string, unknown> }>).some(
        (event) =>
          event.type === 'coordinator.decided' &&
          event.data?.action === 'retry' &&
          event.data?.target_agent_id === 'draft',
      ),
    ).toBe(true);
    const draftContent = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/draft.md`,
    });
    expect(draftContent.json().content).toContain('Create the missing brief and retry.');
  });

  it('protects a human-rejected agent from the coordinator but allows an owner retry', async () => {
    const { app, service } = await setup((config) => {
      config.agentProfiles['coord-review'] = {
        runtime: 'fake',
        options: {
          fake: {
            coordinatorDecision: {
              action: 'retry',
              target_agent_id: 'review',
              reason: 'Retry the rejected review.',
            },
          },
        },
      };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'coordinator-lock',
      name: 'Coordinator Lock',
      revision: 1,
      agents: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [],
          ai: {
            agent: 'product-writer',
            prompt: 'Draft the deliverable and write artifacts/draft.md.',
          },
        },
        {
          id: 'review',
          title: 'Review',
          pass_method: 'review',
          inputs: [{ path: 'artifacts/draft.md', required: true }],
        },
      ],
      edges: [{ from: 'draft', to: 'review' }],
      coordinator: {
        agent: 'coord-review',
        prompt: 'Diagnose failures and decide whether to retry one agent.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Coordinator Lock Project', workflowId: 'coordinator-lock' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    await waitFor(service, projectId, (s) => s.agents.review?.phase === 'awaiting_review');
    let review = await getAgent(app, projectId, 'review');
    let res = await action(app, projectId, 'review', 'reject', review.state.revision, {
      comment: 'Not acceptable.',
    });
    expect(res.statusCode).toBe(200);
    const locked = await waitFor(
      service,
      projectId,
      (s) =>
        s.agents.review?.coordinator.calls === 1 &&
        s.agents.review?.coordinator.last_error?.code === 'target_blocked_by_human_decision',
    );
    expect(locked.agents.review.status).toBe('failed');
    expect(locked.agents.review.coordinator.last_decision ?? null).toBeNull();

    review = await getAgent(app, projectId, 'review');
    res = await action(app, projectId, 'review', 'retry', review.state.revision);
    expect(res.statusCode).toBe(200);
    const afterOwnerRetry = service.getProjectSnapshot(projectId);
    expect(afterOwnerRetry.agents.review.status).toBe('running');
    expect(afterOwnerRetry.agents.review.round).toBe(2);
    expect(afterOwnerRetry.agents.review.phase).toBe('awaiting_review');
    expect(afterOwnerRetry.agents.review.coordinator.calls).toBe(0);
  });
});


  it('enforces the coordinator call budget per agent failure episode', async () => {
    const { app, service } = await setup((config) => {
      config.agentProfiles['coord-budget'] = {
        runtime: 'fake',
        options: {
          fake: {
            coordinatorDecision: {
              action: 'retry',
              target_agent_id: 'draft',
              reason: 'Retry once and then stop.',
            },
          },
        },
      };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'coordinator-budget',
      name: 'Coordinator Budget',
      revision: 1,
      agents: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [{ path: 'inputs/notes.md', required: true }],
          ai: {
            agent: 'product-writer',
            prompt: 'Draft the deliverable and write artifacts/draft.md.',
          },
        },
      ],
      edges: [],
      coordinator: {
        agent: 'coord-budget',
        prompt: 'Diagnose failures and decide whether to retry one agent.',
        timeout_seconds: 30,
        budget: { max_calls: 1 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Coordinator Budget Project', workflowId: 'coordinator-budget' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    const exhausted = await waitFor(
      service,
      projectId,
      (s) =>
        s.agents.draft?.status === 'failed' &&
        s.agents.draft.round === 2 &&
        s.agents.draft.coordinator.calls === 1 &&
        s.agents.draft.coordinator.active_attempt_id === null &&
        s.agents.draft.coordinator.last_decision?.action === 'retry',
    );
    expect(exhausted.agents.draft.coordinator.calls).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const stable = service.getProjectSnapshot(projectId);
    expect(stable.agents.draft.coordinator.calls).toBe(1);
    expect(stable.agents.draft.round).toBe(2);
    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const coordinatorStarts = (
      eventsRes.json().events as Array<{ type: string; agentId?: string }>
    ).filter((event) => event.type === 'coordinator.started' && event.agentId === 'draft');
    expect(coordinatorStarts).toHaveLength(1);

    // An owner retry after fixing the input is an explicit override and resumes the flow.
    await createFile(app, projectId, 'inputs/notes.md', '# Notes');
    const failed = await getAgent(app, projectId, 'draft');
    const retry = await action(app, projectId, 'draft', 'retry', failed.state.revision);
    expect(retry.statusCode).toBe(200);
    const passed = await waitFor(service, projectId, (s) => s.agents.draft?.status === 'passed');
    expect(passed.agents.draft.round).toBe(3);
  });

  it('accepts coordinator decisions through the attempt tool bridge', async () => {
    const { app, service } = await setup((config) => {
      config.agentProfiles['coord-bridge'] = {
        runtime: 'fake',
        options: { fakeDelayMs: 1500 },
      };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'coordinator-bridge',
      name: 'Coordinator Bridge',
      revision: 1,
      agents: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [{ path: 'inputs/notes.md', required: true }],
          ai: {
            agent: 'product-writer',
            prompt: 'Draft the deliverable and write artifacts/draft.md.',
          },
        },
      ],
      edges: [],
      coordinator: {
        agent: 'coord-bridge',
        prompt: 'Diagnose failures and decide whether to retry one agent.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Coordinator Bridge Project', workflowId: 'coordinator-bridge' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    const started = await waitFor(
      service,
      projectId,
      (s) => Boolean(s.agents.draft?.coordinator.active_attempt_id),
    );
    const attemptId = started.agents.draft.coordinator.active_attempt_id!;
    const record = service.getAttemptRegistry().get(attemptId);
    expect(record?.role).toBe('coordinator');
    expect(record?.token).toBeTruthy();
    await createFile(app, projectId, 'inputs/notes.md', '# Notes');
    const response = await app.inject({
      method: 'POST',
      url: `/internal/attempts/${attemptId}/tool`,
      headers: {
        authorization: `Bearer ${record!.token}`,
        'x-agent-protocol-version': String(AGENT_PROTOCOL_VERSION),
      },
      payload: {
        tool: 'coordinatorDecide',
        args: {
          action: 'retry',
          target_agent_id: 'draft',
          reason: 'Retry through the bridge.',
        },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().ok).toBe(true);
    const passed = await waitFor(service, projectId, (s) => s.agents.draft?.status === 'passed');
    expect(passed.agents.draft.coordinator.last_decision?.action).toBe('retry');
    expect(passed.agents.draft.coordinator.last_decision?.reason).toContain('bridge');
    const content = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/draft.md`,
    });
    expect(content.json().content).toContain('Retry through the bridge.');
  });

  it('enforces the optional coordinator token budget per agent failure episode', async () => {
    const { app, service } = await setup((config) => {
      config.agentProfiles['coord-token'] = {
        runtime: 'fake',
        options: {
          fake: {
            usage: { inputTokens: 60, outputTokens: 40, totalTokens: 100 },
            coordinatorDecision: {
              action: 'retry',
              target_agent_id: 'draft',
              reason: 'Retry once within the token budget.',
            },
          },
        },
      };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'coordinator-token-budget',
      name: 'Coordinator Token Budget',
      revision: 1,
      agents: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [{ path: 'inputs/notes.md', required: true }],
          ai: {
            agent: 'product-writer',
            prompt: 'Draft the deliverable and write artifacts/draft.md.',
          },
        },
      ],
      edges: [],
      coordinator: {
        agent: 'coord-token',
        prompt: 'Diagnose failures and decide whether to retry one agent.',
        timeout_seconds: 30,
        budget: { max_calls: 3, max_tokens: 100 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: {
        name: 'Coordinator Token Budget Project',
        workflowId: 'coordinator-token-budget',
      },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    const exhausted = await waitFor(
      service,
      projectId,
      (s) =>
        s.agents.draft?.status === 'failed' &&
        s.agents.draft.round === 2 &&
        s.agents.draft.coordinator.calls === 1 &&
        s.agents.draft.coordinator.tokens === 100 &&
        s.agents.draft.coordinator.last_decision?.action === 'retry',
    );
    expect(exhausted.agents.draft.coordinator.calls).toBe(1);
    expect(exhausted.agents.draft.coordinator.tokens).toBe(100);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const coordinatorStarts = (
      eventsRes.json().events as Array<{ type: string; agentId?: string }>
    ).filter((event) => event.type === 'coordinator.started' && event.agentId === 'draft');
    expect(coordinatorStarts).toHaveLength(1);
  });
describe('direct agent agent configuration', () => {
  it('runs an agent with a direct agent runtime and model without a profile', async () => {
    const { app, service } = await setup();
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'direct-agent-smoke',
      name: 'Direct Agent Smoke',
      revision: 1,
      agents: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [],
          ai: {
            agent: 'fake',
            model: 'fake-direct-model',
            prompt: 'Draft the output and write artifacts/draft.md.',
            timeout_seconds: 30,
          },
        },
      ],
      edges: [],
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Direct Agent Project', workflowId: 'direct-agent-smoke' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${created.project.id}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    await waitFor(service, created.project.id, (s) => s.agents.draft?.status === 'passed');
    const projectPath = await getProjectPath(service, created.project.id);
    const attempts = await readdir(path.join(projectPath, 'progress', 'runtime', 'attempts'));
    expect(attempts).toHaveLength(1);
    const manifest = JSON.parse(
      await readFile(
        path.join(projectPath, 'progress', 'runtime', 'attempts', attempts[0]!, 'manifest.json'),
        'utf8',
      ),
    ) as { runtime_id?: string; model_route?: { model?: string } };
    expect(manifest.runtime_id).toBe('fake');
    expect(manifest.model_route?.model).toBe('fake-direct-model');
  });
});

describe('agent settings UI API', () => {
  it('redacts credentials and applies runtime/profile changes immediately', async () => {
    const { app, service, appDataDir } = await setup((config) => {
      config.agentRuntimes.codex!.options = {
        apiKey: 'codex-secret-1',
        baseUrl: 'https://codex.example/v1',
        env: { OPENAI_API_KEY: 'codex-env-secret' },
        sandboxMode: 'workspace-write',
      };
      config.agentRuntimes.dsh!.options = {
        ...config.agentRuntimes.dsh!.options,
        env: {
          DEEPSEEK_API_KEY: 'dsh-secret-1',
          DEEPSEEK_BASE_URL: 'https://dsh.example',
        },
      };
    });

    const getRes = await app.inject({ method: 'GET', url: '/api/agent-settings' });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body).not.toContain('codex-secret-1');
    expect(getRes.body).not.toContain('codex-env-secret');
    expect(getRes.body).not.toContain('dsh-secret-1');
    const settings = getRes.json() as AgentSettings;
    const codex = settings.runtimes.find((runtime) => runtime.id === 'codex');
    expect(codex?.apiKeyConfigured).toBe(true);
    expect(codex?.apiKeySource).toBe('config');
    expect(codex?.apiKeyStored).toBe(true);
    expect((codex?.options as Record<string, unknown>).apiKey).toBeUndefined();
    const dsh = settings.runtimes.find((runtime) => runtime.id === 'dsh');
    expect(dsh?.apiKeyConfigured).toBe(true);
    expect(dsh?.apiKeySource).toBe('config');
    expect(dsh?.apiKeyStored).toBe(true);
    const dshEnv = (dsh?.options as Record<string, unknown>).env as Record<string, unknown>;
    expect(dshEnv.DEEPSEEK_API_KEY).toBeUndefined();
    expect(dshEnv.DEEPSEEK_BASE_URL).toBe('https://dsh.example');

    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [
          { id: 'codex', apiKey: 'codex-secret-2', baseUrl: 'https://codex2.example/v1' },
          { id: 'dsh', baseUrl: 'https://dsh2.example' },
        ],
        profiles: [
          {
            id: 'codex-default',
            runtime: 'codex',
            options: { model: 'gpt-5-codex', reasoningEffort: 'high' },
          },
          {
            id: 'dsh-default',
            runtime: 'dsh',
            options: { provider: 'deepseek-official', model: 'deepseek-flash', maxTokens: 4096 },
          },
          { id: 'codex-writer', runtime: 'codex', options: { model: 'gpt-5-codex' } },
        ],
      },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.body).not.toContain('codex-secret-2');
    const updated = putRes.json() as AgentSettings;
    expect(updated.runtimes.find((runtime) => runtime.id === 'codex')?.apiKeyConfigured).toBe(true);
    expect(
      (updated.runtimes.find((runtime) => runtime.id === 'codex')?.options as Record<string, unknown>)
        .baseUrl,
    ).toBe('https://codex2.example/v1');
    expect(service.getConfig().agentProfiles['codex-writer']?.runtime).toBe('codex');

    const configText = await readFile(path.join(appDataDir, 'config.yaml'), 'utf8');
    expect(configText).toContain('codex-secret-2');
    expect(configText).not.toContain('codex-secret-1');
    expect(configText).toContain('dsh-secret-1');
    expect(configText).toContain('https://dsh2.example');

    const profilesRes = await app.inject({ method: 'GET', url: '/api/agent-profiles' });
    expect(profilesRes.statusCode).toBe(200);
    const profileList = profilesRes.json().profiles as Array<{
      id: string;
      modelRoute: Record<string, unknown>;
    }>;
    expect(profileList.find((profile) => profile.id === 'dsh-default')?.modelRoute).toMatchObject({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      maxTokens: 4096,
    });
    expect(profileList.find((profile) => profile.id === 'codex-writer')?.modelRoute).toMatchObject({
      model: 'gpt-5-codex',
    });

    // Omitting apiKey keeps the stored value; a later save must not erase it.
    const secondPut = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [{ id: 'codex', baseUrl: 'https://codex3.example/v1' }],
        profiles: [],
      },
    });
    expect(secondPut.statusCode).toBe(200);
    const secondConfig = await readFile(path.join(appDataDir, 'config.yaml'), 'utf8');
    expect(secondConfig).toContain('codex-secret-2');
    expect(secondConfig).toContain('https://codex3.example/v1');
    const afterSecond = secondPut.json() as AgentSettings;
    expect(afterSecond.runtimes.find((runtime) => runtime.id === 'codex')?.apiKeyConfigured).toBe(
      true,
    );
    expect(afterSecond.runtimes.find((runtime) => runtime.id === 'codex')?.apiKeyStored).toBe(true);
  });

  it('clears only the keys stored by the settings fields when apiKey is null', async () => {
    const { app, service, appDataDir } = await setup((config) => {
      config.agentRuntimes.codex!.options = { apiKey: 'codex-secret-clear' };
      config.agentRuntimes.dsh!.options = {
        ...config.agentRuntimes.dsh!.options,
        env: { DEEPSEEK_API_KEY: 'dsh-secret-clear' },
      };
    });

    const before = (await app.inject({ method: 'GET', url: '/api/agent-settings' })).json() as AgentSettings;
    expect(before.runtimes.find((runtime) => runtime.id === 'codex')?.apiKeyStored).toBe(true);
    expect(before.runtimes.find((runtime) => runtime.id === 'dsh')?.apiKeyStored).toBe(true);

    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [
          { id: 'codex', apiKey: null },
          { id: 'dsh', apiKey: null },
        ],
        profiles: [],
      },
    });
    expect(cleared.statusCode).toBe(200);
    const after = cleared.json() as AgentSettings;
    expect(after.runtimes.find((runtime) => runtime.id === 'codex')?.apiKeyStored).toBe(false);
    expect(after.runtimes.find((runtime) => runtime.id === 'dsh')?.apiKeyStored).toBe(false);
    const configText = await readFile(path.join(appDataDir, 'config.yaml'), 'utf8');
    expect(configText).not.toContain('codex-secret-clear');
    expect(configText).not.toContain('dsh-secret-clear');
    expect(service.getConfig().agentRuntimes.codex!.options.apiKey).toBeUndefined();
  });
});

describe('assistant conversation defaults', () => {
  it('persists the Assistant runtime and model and rejects unusable runtimes', async () => {
    const { app, service, appDataDir } = await setup();

    const initial = await app.inject({ method: 'GET', url: '/api/assistant-settings' });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({
      runtime: '',
      model: '',
      provider: '',
      reasoningEffort: '',
    });

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/assistant-settings',
      payload: { runtime: 'fake', model: 'fake-chat', reasoningEffort: 'high' },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      runtime: 'fake',
      model: 'fake-chat',
      provider: '',
      reasoningEffort: 'high',
    });
    expect(service.getConfig().assistant).toEqual({
      runtime: 'fake',
      model: 'fake-chat',
      provider: '',
      reasoningEffort: 'high',
    });
    expect(await readFile(path.join(appDataDir, 'config.yaml'), 'utf8')).toContain('fake-chat');

    // A partial update keeps the other configured values.
    const partial = await app.inject({
      method: 'PUT',
      url: '/api/assistant-settings',
      payload: { model: 'fake-other' },
    });
    expect(partial.statusCode).toBe(200);
    expect(service.getConfig().assistant.runtime).toBe('fake');
    expect(service.getConfig().assistant.model).toBe('fake-other');
    expect(service.getConfig().assistant.reasoningEffort).toBe('high');

    const fetched = await app.inject({ method: 'GET', url: '/api/assistant-settings' });
    expect(fetched.json()).toEqual({
      runtime: 'fake',
      model: 'fake-other',
      provider: '',
      reasoningEffort: 'high',
    });

    const unknown = await app.inject({
      method: 'PUT',
      url: '/api/assistant-settings',
      payload: { runtime: 'does-not-exist' },
    });
    expect(unknown.statusCode).toBe(400);

    const transfer = await app.inject({
      method: 'PUT',
      url: '/api/assistant-settings',
      payload: { runtime: TRANSFER_RUNTIME_ID },
    });
    expect(transfer.statusCode).toBe(400);
    expect(service.getConfig().assistant.runtime).toBe('fake');

    // A blank runtime returns to the automatic first-available-runtime default.
    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/assistant-settings',
      payload: { runtime: '' },
    });
    expect(cleared.statusCode).toBe(200);
    expect(service.getConfig().assistant.runtime).toBe('');
  });
});

describe('AI concurrency settings', () => {
  it('persists the limit and applies it to the running coordinator immediately', async () => {
    const { app, service, appDataDir } = await setup();

    const initial = await app.inject({ method: 'GET', url: '/api/ai-settings' });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ concurrency: 1 });

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/ai-settings',
      payload: { concurrency: 4 },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ concurrency: 4 });

    // The running coordinator picks the value up without a restart.
    expect(service.getConfig().ai.concurrency).toBe(4);
    expect(service.scheduler.concurrency).toBe(4);
    expect(
      service.workers.list().find((worker) => worker.local)?.concurrency,
    ).toBe(4);

    // Only the ai block is rewritten; other config sections survive.
    const configText = await readFile(path.join(appDataDir, 'config.yaml'), 'utf8');
    expect(configText).toContain('concurrency: 4');
    const reloaded = await loadAppConfig(appDataDir);
    expect(reloaded.ai.concurrency).toBe(4);
    expect(reloaded.schema).toBe('app-config/v1');
    expect(Object.keys(reloaded.agentRuntimes)).toContain('fake');
    expect(reloaded.assistant).toEqual(service.getConfig().assistant);

    for (const invalid of [
      { concurrency: 0 },
      { concurrency: 65 },
      { concurrency: 2.5 },
      {},
    ]) {
      const rejected = await app.inject({
        method: 'PUT',
        url: '/api/ai-settings',
        payload: invalid,
      });
      expect(rejected.statusCode).toBe(400);
    }
    expect(service.getConfig().ai.concurrency).toBe(4);
    expect(service.scheduler.concurrency).toBe(4);
  });
});

describe('workflow settings', () => {
  it('reports the default loop limit and applies a configured workflow.maxLoopCount', async () => {
    const defaults = await setup();
    const initial = await defaults.app.inject({ method: 'GET', url: '/api/workflow-settings' });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ maxLoopCount: 1000 });

    const { app } = await setup((config) => {
      config.workflow = { maxLoopCount: 5000 };
    });
    const configured = await app.inject({ method: 'GET', url: '/api/workflow-settings' });
    expect(configured.statusCode).toBe(200);
    expect(configured.json()).toEqual({ maxLoopCount: 5000 });

    await ensureTestAgent(app, {
      id: 'draft',
      title: 'Draft',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [],
      ai: { agent: 'fake', prompt: 'Write the draft.' },
    });
    const workflow = {
      schema: 'workflow-definition/v2',
      id: 'looped',
      name: 'Looped workflow',
      revision: 1,
      loop: { count: 5000 },
      agents: ['draft'],
      edges: [],
      coordinator: TEST_COORDINATOR,
    };
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/workflows/validate',
      payload: { workflow },
    });
    expect(accepted.statusCode).toBe(200);
    expect((accepted.json() as ValidationResult).valid).toBe(true);

    const tooHigh = await app.inject({
      method: 'POST',
      url: '/api/workflows/validate',
      payload: { workflow: { ...workflow, loop: { count: 5001 } } },
    });
    expect(tooHigh.statusCode).toBe(200);
    const result = tooHigh.json() as ValidationResult;
    expect(result.valid).toBe(false);
    expect(result.errors.map((error) => error.code)).toContain('loop_count_exceeded');
  });
});

describe('environment settings, script workers, and prompt interpolation', () => {
  it('persists environment variables, masks secret-looking values, and preserves masks on save', async () => {
    const { app, service, appDataDir } = await setup();

    const put = await app.inject({
      method: 'PUT',
      url: '/api/environment',
      payload: {
        env: {
          PUBLIC_URL: 'https://example.com',
          API_TOKEN: 'env-secret-1',
        },
      },
    });
    expect(put.statusCode).toBe(200);
    const saved = put.json() as EnvironmentSettings;
    expect(saved.env.PUBLIC_URL).toBe('https://example.com');
    expect(saved.env.API_TOKEN).toBe(ENV_SECRET_MASK);
    expect(service.getConfig().environment.API_TOKEN).toBe('env-secret-1');
    expect(await readFile(path.join(appDataDir, 'config.yaml'), 'utf8')).toContain(
      'env-secret-1',
    );

    const getRes = await app.inject({ method: 'GET', url: '/api/environment' });
    const fetched = getRes.json() as EnvironmentSettings;
    expect(fetched.env.PUBLIC_URL).toBe('https://example.com');
    expect(fetched.env.API_TOKEN).toBe(ENV_SECRET_MASK);

    // Echoing the mask keeps the stored secret; changing another value still saves.
    const keep = await app.inject({
      method: 'PUT',
      url: '/api/environment',
      payload: {
        env: { PUBLIC_URL: 'https://changed.example', API_TOKEN: ENV_SECRET_MASK },
      },
    });
    expect(keep.statusCode).toBe(200);
    expect(service.getConfig().environment.API_TOKEN).toBe('env-secret-1');
    expect(service.getConfig().environment.PUBLIC_URL).toBe('https://changed.example');

    // Omitting a line deletes the variable.
    const remove = await app.inject({
      method: 'PUT',
      url: '/api/environment',
      payload: {
        env: { PUBLIC_URL: 'https://changed.example' },
      },
    });
    expect(remove.statusCode).toBe(200);
    expect(service.getConfig().environment.API_TOKEN).toBeUndefined();
    expect(await readFile(path.join(appDataDir, 'config.yaml'), 'utf8')).not.toContain(
      'env-secret-1',
    );

    const badName = await app.inject({
      method: 'PUT',
      url: '/api/environment',
      payload: { env: { 'BAD-NAME': 'x' } },
    });
    expect(badName.statusCode).toBe(400);

    const unknownMask = await app.inject({
      method: 'PUT',
      url: '/api/environment',
      payload: { env: { NEW_API_TOKEN: ENV_SECRET_MASK } },
    });
    expect(unknownMask.statusCode).toBe(400);
  });

  it('persists the Context prompt and exposes the application data directory', async () => {
    const { app, service } = await setup();
    const prompt = 'Continuously improve the requirements and features of the code repository.';
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/context',
      payload: { prompt },
    });
    expect(saved.statusCode).toBe(200);
    const view = saved.json() as ContextView;
    expect(view.prompt).toBe(prompt);
    expect(view.appDataDir).toBe(service.systemInfo().appDataDir);
    expect(service.getConfig().context.prompt).toBe(prompt);
    const fetched = (await app.inject({ method: 'GET', url: '/api/context' })).json() as ContextView;
    expect(fetched.prompt).toBe(prompt);
    expect(await readFile(path.join(service.systemInfo().appDataDir, 'config.yaml'), 'utf8')).toContain(
      'Continuously improve the requirements and features of the code repository.',
    );
  });

  it('runs TypeScript script workers with configured environment variables and stage context', async () => {
    const { app, service } = await setup();
    const envRes = await app.inject({
      method: 'PUT',
      url: '/api/environment',
      payload: {
        env: { SCRIPT_TOKEN: 'script-secret', SCRIPT_LABEL: 'Script Label' },
      },
    });
    expect(envRes.statusCode).toBe(200);

    const scriptSource = [
      'export default async function (ctx) {',
      "  const input = await ctx.readInput('inputs/source.md');",
      '  const token = process.env.SCRIPT_TOKEN;',
      '  const label = ctx.env.SCRIPT_LABEL;',
      "  await ctx.writeArtifact('artifacts/scripted.md', `${input}|${token}|${label}`);",
      "  console.log('script completed');",
      '}',
    ].join('\n');
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'script-worker-smoke',
      name: 'Script Worker Smoke',
      revision: 1,
      agents: [
        {
          id: 'stage',
          title: 'Script Stage',
          pass_method: 'ai_ready',
          inputs: [{ path: 'inputs/source.md', required: true }],
          script: {
            language: 'typescript',
            source: scriptSource,
            timeout_seconds: 20,
          },
        },
      ],
      edges: [],
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Script Worker Test', workflowId: 'script-worker-smoke' },
    });
    expect(created.statusCode).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;
    await createFile(app, projectId, 'inputs/source.md', 'Input Body');
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.agents.stage?.status === 'passed');

    const content = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/scripted.md`,
    });
    expect(content.statusCode).toBe(200);
    expect(content.json().content).toBe('Input Body|script-secret|Script Label');

    const detail = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/agents/stage`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().ai.workerKind).toBe('script');
  });

  it('reads directory inputs in place from script workers', async () => {
    const { app, service } = await setup();
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'script-directory-input-smoke',
      name: 'Script Directory Input Smoke',
      revision: 1,
      agents: [
        {
          id: 'stage',
          title: 'Script Stage',
          pass_method: 'ai_ready',
          inputs: [{ path: 'repo/', required: true }],
          script: {
            language: 'typescript',
            source: [
              'export default async function (ctx) {',
              "  const code = await ctx.readInput('repo/src/a.ts');",
              "  await ctx.writeArtifact('artifacts/read.md', code);",
              '}',
            ].join('\n'),
            timeout_seconds: 20,
          },
        },
      ],
      edges: [],
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Script Directory Input Test', workflowId: 'script-directory-input-smoke' },
    });
    expect(created.statusCode).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;
    await createFile(app, projectId, 'repo/src/a.ts', 'export const fromRepo = true;');
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.agents.stage?.status === 'passed');

    const content = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/read.md`,
    });
    expect(content.statusCode).toBe(200);
    expect(content.json().content).toBe('export const fromRepo = true;');
  });

  it('interpolates configured environment variables into AI stage prompts', async () => {
    const { app, service } = await setup();
    const envRes = await app.inject({
      method: 'PUT',
      url: '/api/environment',
      payload: {
        env: { PROMPT_TOKEN: 'prompt-secret', PROMPT_LABEL: 'Prompt Label' },
      },
    });
    expect(envRes.statusCode).toBe(200);

    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'prompt-env-smoke',
      name: 'Prompt Env Smoke',
      revision: 1,
      agents: [
        {
          id: 'draft',
          title: 'Prompt Draft',
          pass_method: 'ai_ready',
          inputs: [],
          ai: {
            agent: 'fake',
            prompt:
              'token=${PROMPT_TOKEN}; label=${PROMPT_LABEL}; missing=${MISSING_VALUE}. Write artifacts/prompt.md.',
            timeout_seconds: 20,
          },
        },
      ],
      edges: [],
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Prompt Env Test', workflowId: 'prompt-env-smoke' },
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
    await waitFor(service, snapshot.project.id, (s) => s.agents.draft?.status === 'passed');

    const content = await app.inject({
      method: 'GET',
      url: `/api/projects/${snapshot.project.id}/files/content?path=artifacts/prompt.md`,
    });
    expect(content.statusCode).toBe(200);
    const text = content.json().content as string;
    expect(text).toContain('token=prompt-secret');
    expect(text).toContain('label=Prompt Label');
    expect(text).toContain('missing=${MISSING_VALUE}');
  });
});

describe('agent model discovery', () => {
  it('lists models from the configured base URLs for Codex and DSH', async () => {
    const requests: Array<{
      path: string;
      authorization?: string;
      apiKey?: string;
      anthropicVersion?: string;
    }> = [];
    const server = createServer((req, res) => {
      requests.push({
        path: req.url ?? '',
        authorization: req.headers.authorization,
        apiKey: typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : undefined,
        anthropicVersion:
          typeof req.headers['anthropic-version'] === 'string'
            ? req.headers['anthropic-version']
            : undefined,
      });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/models') {
        res.end(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'gpt-5-codex', name: 'GPT-5 Codex' },
              { id: 'gpt-5' },
            ],
          }),
        );
        return;
      }
      if (req.url === '/anthropic/v1/models') {
        res.end(
          JSON.stringify({
            models: [
              { id: 'deepseek-flash', display_name: 'DeepSeek Flash' },
              { id: 'deepseek-v4-pro' },
            ],
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;
    try {
      const { app } = await setup((config) => {
        config.agentRuntimes.codex!.options = {
          baseUrl: `${base}/v1`,
          apiKey: 'codex-model-key',
        };
        config.agentRuntimes.dsh!.options = {
          ...config.agentRuntimes.dsh!.options,
          env: {
            DEEPSEEK_API_KEY: 'dsh-model-key',
            DEEPSEEK_BASE_URL: `${base}/anthropic`,
          },
        };
      });

      const codexRes = await app.inject({ method: 'GET', url: '/api/agent-runtimes/codex/models' });
      expect(codexRes.statusCode).toBe(200);
      expect(codexRes.json()).toEqual({
        runtime: 'codex',
        adapter: 'builtin:codex',
        baseUrl: `${base}/v1`,
        models: [
          { id: 'gpt-5-codex', name: 'GPT-5 Codex' },
          { id: 'gpt-5' },
        ],
      });
      expect(codexRes.body).not.toContain('codex-model-key');

      const dshRes = await app.inject({ method: 'GET', url: '/api/agent-runtimes/dsh/models' });
      expect(dshRes.statusCode).toBe(200);
      expect(dshRes.json()).toEqual({
        runtime: 'dsh',
        adapter: 'builtin:dsh',
        baseUrl: `${base}/anthropic`,
        models: [
          { id: 'deepseek-flash', name: 'DeepSeek Flash' },
          { id: 'deepseek-v4-pro' },
        ],
      });
      expect(dshRes.body).not.toContain('dsh-model-key');

      expect(
        requests.some(
          (request) =>
            request.path === '/v1/models' &&
            request.authorization === 'Bearer codex-model-key',
        ),
      ).toBe(true);
      expect(
        requests.some(
          (request) =>
            request.path === '/anthropic/v1/models' &&
            request.apiKey === 'dsh-model-key' &&
            request.anthropicVersion === '2023-06-01',
        ),
      ).toBe(true);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('rejects model discovery for runtimes without a base URL API', async () => {
    const { app } = await setup();
    const res = await app.inject({ method: 'GET', url: '/api/agent-runtimes/fake/models' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('does not support model discovery');
  });
});

describe('agent adapter catalog and defaults', () => {
  it('registers every built-in SDK adapter and exposes ready default profiles', async () => {
    let dshHome = '';
    const { app } = await setup((config) => {
      const appDataDir = path.dirname(config.paths.workflows ?? '');
      dshHome = path.join(appDataDir, 'dsh-home');
      config.agentRuntimes.dsh!.options = {
        ...config.agentRuntimes.dsh!.options,
        home: dshHome,
      };
    });
    const profilesRes = await app.inject({ method: 'GET', url: '/api/agent-profiles' });
    expect(profilesRes.statusCode).toBe(200);
    const profiles = profilesRes.json().profiles as Array<{ id: string; runtime: string }>;
    expect(profiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'dsh-default', runtime: 'dsh' }),
        expect.objectContaining({ id: 'codex-default', runtime: 'codex' }),
      ]),
    );

    const runtimesRes = await app.inject({ method: 'GET', url: '/api/agent-runtimes' });
    expect(runtimesRes.statusCode).toBe(200);
    const runtimes = runtimesRes.json().runtimes as Array<{
      id: string;
      registered: boolean;
      health?: { ok: boolean; details?: string };
    }>;
    for (const id of ['fake', 'dsh', 'codex']) {
      const runtime = runtimes.find((entry) => entry.id === id);
      expect(runtime?.registered).toBe(true);
      expect(runtime?.health?.ok).toBe(true);
    }
    await expect(readdir(path.join(dshHome, 'profiles'))).resolves.toContain(
      'workflow-worker',
    );
  });
});

describe('skills and shared references', () => {
  it('shares agent/workflow references, snapshots skills per project, and protects referenced objects', async () => {
    const { app, appDataDir } = await setup();
    const createdSkill = await app.inject({
      method: 'POST',
      url: '/api/skills',
      payload: {
        skill: {
          schema: 'skill/v1',
          name: 'Concise Style',
          description: 'Use short paragraphs.',
          instructions: 'Use short paragraphs and concrete examples.',
          revision: 1,
        },
      },
    });
    expect(createdSkill.statusCode).toBe(200);
    const skill = createdSkill.json() as { id: string; revision: number };
    expect(skill.id).toBe('concise-style');

    const createdAgent = await app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        agent: {
          schema: 'agent/v1',
          id: 'shared-draft',
          name: 'Shared Draft',
          revision: 1,
          pass_method: 'ai_ready',
          inputs: [],
          ai: {
            agent: 'fake',
            prompt: 'Write the draft to artifacts/draft.md.',
            skills: [skill.id],
          },
        },
      },
    });
    expect(createdAgent.statusCode).toBe(200);

    const createdWorkflow = await app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        workflow: {
          schema: 'workflow-definition/v2',
          id: 'shared-workflow',
          name: 'Shared Workflow',
          revision: 1,
          agents: ['shared-draft'],
          edges: [],
          coordinator: TEST_COORDINATOR,
        },
      },
    });
    expect(createdWorkflow.statusCode).toBe(200);
    const workflowDetail = (
      await app.inject({ method: 'GET', url: '/api/workflows/shared-workflow' })
    ).json();
    expect(workflowDetail.workflow.agents).toEqual(['shared-draft']);
    expect(workflowDetail.agents[0].ai.skills).toEqual([skill.id]);

    const createdBlueprint = await app.inject({
      method: 'POST',
      url: '/api/blueprints',
      payload: {
        blueprint: {
          schema: 'blueprint/v2',
          id: 'shared-blueprint',
          name: 'Shared Blueprint',
          revision: 1,
          segments: [
            { key: 'main', workflow_id: 'shared-workflow' },
          ],
          handoffs: [],
        },
      },
    });
    expect(createdBlueprint.statusCode).toBe(200);
    const blueprintDetail = (
      await app.inject({ method: 'GET', url: '/api/blueprints/shared-blueprint' })
    ).json();
    expect(blueprintDetail.segments[0].workflow.id).toBe('shared-workflow');
    expect(blueprintDetail.segments[0].agents[0].ai.skills).toEqual([skill.id]);

    const projectRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Snapshot Project', blueprintId: 'shared-blueprint' },
    });
    expect(projectRes.statusCode).toBe(200);
    const project = projectRes.json() as ProjectSnapshot;
    expect(project.workflow.agents[0].ai?.skills).toEqual([skill.id]);
    const projectDir = path.join(appDataDir, 'projects', project.project.id);
    const skillSnapshotPath = path.join(projectDir, 'progress', 'skills', `${skill.id}.yaml`);
    const firstSnapshot = await readFile(skillSnapshotPath, 'utf8');
    expect(firstSnapshot).toContain('Use short paragraphs and concrete examples.');

    const updatedSkill = await app.inject({
      method: 'PUT',
      url: `/api/skills/${skill.id}`,
      headers: header(skill.revision),
      payload: {
        skill: {
          schema: 'skill/v1',
          id: skill.id,
          name: 'Concise Style',
          description: 'Use short paragraphs.',
          instructions: 'Use short paragraphs, concrete examples, and one decision per section.',
          revision: skill.revision,
        },
      },
    });
    expect(updatedSkill.statusCode).toBe(200);
    expect(updatedSkill.json().revision).toBe(2);

    // Live references resolve the new revision, while the existing project
    // keeps its frozen skill snapshot.
    const updatedWorkflowDetail = (
      await app.inject({ method: 'GET', url: '/api/workflows/shared-workflow' })
    ).json();
    expect(updatedWorkflowDetail.agents[0].ai.skills).toEqual([skill.id]);
    expect(await readFile(skillSnapshotPath, 'utf8')).toBe(firstSnapshot);

    const secondProjectRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Second Snapshot Project', blueprintId: 'shared-blueprint' },
    });
    expect(secondProjectRes.statusCode).toBe(200);
    const secondProject = secondProjectRes.json() as ProjectSnapshot;
    const secondSnapshot = await readFile(
      path.join(
        appDataDir,
        'projects',
        secondProject.project.id,
        'progress',
        'skills',
        `${skill.id}.yaml`,
      ),
      'utf8',
    );
    expect(secondSnapshot).toContain('one decision per section');

    // Deleting referenced objects is rejected until the referencing chain is removed.
    const skillDelete = await app.inject({
      method: 'DELETE',
      url: `/api/skills/${skill.id}`,
      headers: header(2),
      payload: {},
    });
    expect(skillDelete.statusCode).toBe(422);
    const agentDelete = await app.inject({
      method: 'DELETE',
      url: '/api/agents/shared-draft',
      headers: header(1),
      payload: {},
    });
    expect(agentDelete.statusCode).toBe(422);
    const workflowDelete = await app.inject({
      method: 'DELETE',
      url: '/api/workflows/shared-workflow',
      headers: header(1),
      payload: {},
    });
    expect(workflowDelete.statusCode).toBe(422);

    const deleteBlueprint = await app.inject({
      method: 'DELETE',
      url: '/api/blueprints/shared-blueprint',
      headers: header(1),
      payload: {},
    });
    expect(deleteBlueprint.statusCode).toBe(200);
    const deleteWorkflow = await app.inject({
      method: 'DELETE',
      url: '/api/workflows/shared-workflow',
      headers: header(1),
      payload: {},
    });
    expect(deleteWorkflow.statusCode).toBe(200);
    const deleteAgent = await app.inject({
      method: 'DELETE',
      url: '/api/agents/shared-draft',
      headers: header(1),
      payload: {},
    });
    expect(deleteAgent.statusCode).toBe(200);
    const deleteSkill = await app.inject({
      method: 'DELETE',
      url: `/api/skills/${skill.id}`,
      headers: header(2),
      payload: {},
    });
    expect(deleteSkill.statusCode).toBe(200);
  });
});

describe('project blueprints', () => {
  function workflow(
    id: string,
    agent: { id: string; title: string },
    fresh = false,
  ) {
    return {
      schema: 'workflow-definition/v1' as const,
      id,
      name: id,
      revision: 1,
      agents: [
        {
          id: agent.id,
          title: agent.title,
          pass_method: id === 'blueprint-a' ? ('ai_ready' as const) : ('owner_submit' as const),
          inputs: [],
          ...(id === 'blueprint-a'
            ? {
                ai: {
                  agent: 'fake',
                  prompt: 'Write the draft to artifacts/a.md.',
                  ask_user_level: 'off' as const,
                },
              }
            : {}),
        },
      ],
      edges: [],
    };
  }

  it('assembles workflow snapshots, edits a segment explicitly, and reuses the blueprint', async () => {
    const { app, service } = await setup();
    for (const definition of [
      workflow('blueprint-a', { id: 'draft', title: 'Draft' }),
      workflow('blueprint-b', { id: 'finish', title: 'Finish' }),
    ]) {
      const res = await createWorkflowFromLegacy(app, definition);
      expect(res.statusCode).toBe(200);
    }
    const disconnected = await app.inject({
      method: 'POST',
      url: '/api/blueprints/validate',
      payload: {
        blueprint: {
          schema: 'blueprint/v2',
          id: 'disconnected',
          name: 'Disconnected',
          revision: 1,
          segments: [
            { key: 'a', workflow_id: 'blueprint-a' },
            { key: 'b', workflow_id: 'blueprint-b' },
          ],
          handoffs: [],
        },
      },
    });
    expect(disconnected.json().valid).toBe(false);
    expect(
      disconnected.json().errors.map((issue: { code: string }) => issue.code),
    ).toContain('segments_disconnected');
    const created = await app.inject({
      method: 'POST',
      url: '/api/blueprints',
      payload: {
        blueprint: {
          schema: 'blueprint/v2',
          id: 'combined',
          name: 'Combined',
          revision: 1,
          segments: [
            { key: 'a', workflow_id: 'blueprint-a' },
            { key: 'b', workflow_id: 'blueprint-b' },
          ],
          handoffs: [{ from: { segment: 'a', agent: 'draft' }, to: { segment: 'b', agent: 'finish' } }],
        },
      },
    });
    expect(created.statusCode).toBe(200);

    const before = await app.inject({ method: 'GET', url: '/api/blueprints' });
    expect(before.json().blueprints[0].validation.valid).toBe(true);

    const projectRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Combined project', blueprintId: 'combined' },
    });
    expect(projectRes.statusCode).toBe(200);
    const project = projectRes.json() as ProjectSnapshot;
    expect(project.project.source.blueprint).toEqual({ id: 'combined', name: 'Combined' });
    expect(project.workflow.coordinators.map((coordinator) => coordinator.segment)).toEqual([
      'a',
      'b',
    ]);
    expect(project.project.source.segments.map((segment) => segment.workflow.id)).toEqual([
      'blueprint-a',
      'blueprint-b',
    ]);
    expect(project.workflow.agents.map((agent) => agent.id)).toEqual([
      'seg-1-draft',
      'seg-2-finish',
    ]);
    expect(project.workflow.edges).toEqual([{ from: 'seg-1-draft', to: 'seg-2-finish' }]);

    const secondRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Second combined project', blueprintId: 'combined' },
    });
    expect(secondRes.statusCode).toBe(200);
    expect(secondRes.json().project.id).not.toBe(project.project.id);

    const currentA = (
      await app.inject({ method: 'GET', url: '/api/workflows/blueprint-a' })
    ).json().workflow;
    const updatedWorkflow = await app.inject({
      method: 'PUT',
      url: '/api/workflows/blueprint-a',
      headers: header(currentA.revision),
      payload: { ...currentA, description: 'Changed source workflow' },
    });
    expect(updatedWorkflow.statusCode).toBe(200);
    const blueprintDetail = (
      await app.inject({ method: 'GET', url: '/api/blueprints/combined' })
    ).json();
    expect(
      blueprintDetail.segments.find((segment: { key: string }) => segment.key === 'a')
        .workflow.revision,
    ).toBe(2);

    const oldProject = service.getProjectSnapshot(project.project.id);
    expect(oldProject.project.source.segments[0]?.workflow.revision).toBe(1);
    expect(oldProject.workflow.name).toBe('Combined');

    const revisionThree = workflow(
      'blueprint-a',
      { id: 'draft-renamed', title: 'Draft' },
      true,
    );
    await ensureTestAgent(app, {
      ...revisionThree.agents[0],
      title: 'Draft Renamed',
    });
    const changed = await app.inject({
      method: 'PUT',
      url: '/api/workflows/blueprint-a',
      headers: header(2),
      payload: {
        ...currentA,
        revision: 2,
        schema: 'workflow-definition/v2',
        agents: ['draft-renamed'],
        description: 'Changed source workflow',
      },
    });
    expect(changed.statusCode).toBe(200);
    const invalidBlueprint = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Broken reference project', blueprintId: 'combined' },
    });
    expect(invalidBlueprint.statusCode).toBe(422);

    const removeSource = await app.inject({
      method: 'DELETE',
      url: '/api/workflows/blueprint-a',
      headers: header(3),
      payload: {},
    });
    expect(removeSource.statusCode).toBe(422);
  });

});

describe('execution workers', () => {
  it('waits for a named worker, dispatches the attempt, and keeps remote workspace writes on the worker', async () => {
    const { app, service } = await setup();
    const workflowRes = await createWorkflowFromLegacy(app, {
          schema: 'workflow-definition/v1',
          id: 'remote-worker-test',
          name: 'Remote Worker Test',
          revision: 1,
          agents: [
            {
              id: 'draft',
              title: 'Draft',
              pass_method: 'ai_ready',
              worker: 'worker-a',
              inputs: [],
              ai: {
                agent: 'fake',
                prompt: 'Draft remotely to artifacts/remote.md.',
                ask_user_level: 'off',
              },
            },
          ],
          edges: [],
    });
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Remote project', workflowId: 'remote-worker-test' },
    });
    expect(created.statusCode).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;
    const start = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    expect(start.statusCode).toBe(200);
    await waitFor(service, projectId, (state) => state.agents.draft?.phase === 'waiting_for_worker');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const stillWaiting = service.getProjectSnapshot(projectId);
    expect(stillWaiting.agents.draft?.phase).toBe('waiting_for_worker');
    expect(stillWaiting.agents.draft?.status).toBe('running');

    const register = await app.inject({
      method: 'POST',
      url: '/internal/workers/register',
      payload: {
        name: 'worker-a',
        protocolVersion: WORKER_PROTOCOL_VERSION,
        version: 'test',
        runtimes: ['fake'],
        concurrency: 1,
      },
    });
    expect(register.statusCode).toBe(200);
    const duplicate = await app.inject({
      method: 'POST',
      url: '/internal/workers/register',
      payload: {
        name: 'worker-a',
        protocolVersion: WORKER_PROTOCOL_VERSION,
        runtimes: ['fake'],
        concurrency: 1,
      },
    });
    expect(duplicate.statusCode).toBe(200);
    const registrations = await app.inject({ method: 'GET', url: '/api/workers' });
    expect(
      (registrations.json().workers as Array<{ name: string }>).filter(
        (worker) => worker.name === 'worker-a',
      ),
    ).toHaveLength(1);
    const localName = await app.inject({
      method: 'POST',
      url: '/internal/workers/register',
      payload: {
        name: 'local',
        protocolVersion: WORKER_PROTOCOL_VERSION,
        runtimes: ['fake'],
        concurrency: 1,
      },
    });
    expect(localName.statusCode).toBe(400);

    let job: {
      attemptId: string;
      token: string;
      worker: string;
      request: { agentId: string; profile: { runtimeId: string } };
    } | null = null;
    for (let i = 0; i < 20 && !job; i += 1) {
      const poll = await app.inject({
        method: 'GET',
        url: '/internal/workers/worker-a/jobs?wait=500',
      });
      expect(poll.statusCode).toBe(200);
      job = poll.json().job;
    }
    expect(job).toBeTruthy();
    expect(job!.worker).toBe('worker-a');
    expect(job!.request.agentId).toBe('draft');
    expect(job!.request.profile.runtimeId).toBe('fake');
    const waiting = await app.inject({
      method: 'GET',
      url: `/internal/workers/worker-a/jobs/${job!.attemptId}/status`,
      headers: { authorization: `Bearer ${job!.token}` },
    });
    expect(waiting.statusCode).toBe(200);
    expect(waiting.json().cancel).toBe(false);

    const complete = await app.inject({
      method: 'POST',
      url: `/internal/workers/worker-a/jobs/${job!.attemptId}/complete`,
      payload: {
        schema: 'worker-completion/v1',
        attemptId: job!.attemptId,
        token: job!.token,
        result: { status: 'succeeded', summary: 'remote draft' },
      },
    });
    expect(complete.statusCode).toBe(200);
    await waitFor(service, projectId, (state) => state.agents.draft?.status === 'passed');
    const workerList = await app.inject({ method: 'GET', url: '/api/workers' });
    expect(workerList.json().workers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'local', local: true, online: true }),
        expect.objectContaining({ name: 'worker-a', online: true }),
      ]),
    );
  });

  it('replaces a worker registration with a newer process using the same name', async () => {
    const { app, service } = await setup();
    const register = (instanceId: string) =>
      app.inject({
        method: 'POST',
        url: '/internal/workers/register',
        payload: {
          instanceId,
          name: 'android',
          protocolVersion: WORKER_PROTOCOL_VERSION,
          version: 'test',
          runtimes: ['fake'],
          concurrency: 1,
        },
      });
    expect((await register('android-old')).statusCode).toBe(200);
    expect((await register('android-new')).statusCode).toBe(200);

    const workflowRes = await createWorkflowFromLegacy(app, {
          schema: 'workflow-definition/v1',
          id: 'shared-worker-name-test',
          name: 'Shared Worker Name Test',
          revision: 1,
          agents: [
            {
              id: 'draft',
              title: 'Draft',
              pass_method: 'ai_ready',
              worker: 'android',
              inputs: [],
              ai: {
                agent: 'fake',
                prompt: 'Draft to artifacts/android.md.',
                ask_user_level: 'off',
              },
            },
          ],
          edges: [],
    });
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Shared worker project', workflowId: 'shared-worker-name-test' },
    });
    expect(created.statusCode).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });

    let job: {
      attemptId: string;
      token: string;
      worker: string;
      request: { agentId: string };
    } | null = null;
    for (let index = 0; index < 20 && !job; index += 1) {
      const poll = await app.inject({
        method: 'GET',
        url: '/internal/workers/android/jobs?wait=500',
        headers: { 'x-brook-worker-id': 'android-new' },
      });
      expect(poll.statusCode).toBe(200);
      job = poll.json().job;
    }
    expect(job).toBeTruthy();
    expect(job!.worker).toBe('android');

    const olderPoll = await app.inject({
      method: 'GET',
      url: '/internal/workers/android/jobs?wait=0',
      headers: { 'x-brook-worker-id': 'android-old' },
    });
    expect(olderPoll.statusCode).toBe(404);

    const complete = await app.inject({
      method: 'POST',
      url: `/internal/workers/android/jobs/${job!.attemptId}/complete`,
      headers: { 'x-brook-worker-id': 'android-new' },
      payload: {
        schema: 'worker-completion/v1',
        attemptId: job!.attemptId,
        token: job!.token,
        result: { status: 'succeeded', summary: 'android draft' },
        files: [
          {
            path: 'artifacts/android.md',
            data: Buffer.from('# Created on the newest android worker\n').toString('base64'),
          },
        ],
      },
    });
    expect(complete.statusCode).toBe(200);
    await waitFor(service, projectId, (state) => state.agents.draft?.status === 'passed');

    const workerList = await app.inject({ method: 'GET', url: '/api/workers' });
    const androidWorkers = (
      workerList.json().workers as Array<{ id: string; name: string }>
    ).filter((worker) => worker.name === 'android');
    expect(androidWorkers).toHaveLength(1);
    expect(androidWorkers[0]?.id).toBe('android-new');
  });

  it('creates and removes worker presets that workflows can select', async () => {
    const { app } = await setup();
    const initial = await app.inject({ method: 'GET', url: '/api/worker-presets' });
    expect(initial.statusCode).toBe(200);
    expect(initial.json().presets).toEqual([]);

    const created = await app.inject({
      method: 'POST',
      url: '/api/worker-presets',
      payload: { name: 'android' },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toEqual({ name: 'android' });

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/worker-presets',
      payload: { name: 'android' },
    });
    expect(duplicate.statusCode).toBe(400);
    const reserved = await app.inject({
      method: 'POST',
      url: '/api/worker-presets',
      payload: { name: 'local' },
    });
    expect(reserved.statusCode).toBe(400);
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/worker-presets',
      payload: { name: 'Android Dev' },
    });
    expect(invalid.statusCode).toBe(400);

    const listed = await app.inject({ method: 'GET', url: '/api/worker-presets' });
    expect(listed.json().presets).toEqual([{ name: 'android' }]);
    const workers = await app.inject({ method: 'GET', url: '/api/workers' });
    expect(workers.json().presets).toEqual([{ name: 'android' }]);

    const removed = await app.inject({
      method: 'DELETE',
      url: '/api/worker-presets/android',
      payload: {},
    });
    expect(removed.statusCode).toBe(200);
    const missing = await app.inject({
      method: 'DELETE',
      url: '/api/worker-presets/android',
      payload: {},
    });
    expect(missing.statusCode).toBe(404);
    const after = await app.inject({ method: 'GET', url: '/api/worker-presets' });
    expect(after.json().presets).toEqual([]);
  });

  it('cancels an agent that is waiting for an absent worker without creating an attempt', async () => {
    const { app, service } = await setup();
    const workflowRes = await createWorkflowFromLegacy(app, {
          schema: 'workflow-definition/v1',
          id: 'worker-cancel-test',
          name: 'Worker Cancel Test',
          revision: 1,
          agents: [
            {
              id: 'draft',
              title: 'Draft',
              pass_method: 'ai_ready',
              worker: 'no-such-worker',
              inputs: [],
              ai: {
                agent: 'fake',
                prompt: 'Draft to artifacts/cancel.md.',
                ask_user_level: 'off',
              },
            },
          ],
          edges: [],
    });
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Cancel waiting project', workflowId: 'worker-cancel-test' },
    });
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    const waiting = await waitFor(
      service,
      projectId,
      (state) => state.agents.draft?.phase === 'waiting_for_worker',
    );
    const detail = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/agents/draft`,
    });
    expect(detail.json().availableActions).toContain('cancel-waiting');
    const cancelled = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/agents/draft/cancel-waiting`,
      headers: header(waiting.agents.draft!.revision),
      payload: {},
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().agents.draft.status).toBe('failed');
    expect(cancelled.json().agents.draft.failure_reason).toBe('dispatch_cancelled');
    expect(cancelled.json().agents.draft.ai.attempt).toBe(0);
  });

});

describe('application data location', () => {
  it('exposes the active directory and stores a new location for the next start', async () => {
    const { app, appDataDir } = await setup();
    const before = await app.inject({ method: 'GET', url: '/api/system' });
    expect(before.statusCode).toBe(200);
    const beforeInfo = before.json().appDataLocation as {
      launchDir: string;
      appDataDir: string;
      configuredAppDataDir: string;
      pendingCopyFrom: string | null;
      restartRequired: boolean;
      locationFile: string;
    };
    expect(beforeInfo.launchDir).toBe(appDataDir);
    expect(beforeInfo.appDataDir).toBe(appDataDir);
    expect(beforeInfo.configuredAppDataDir).toBe(appDataDir);
    expect(beforeInfo.restartRequired).toBe(false);
    expect(beforeInfo.pendingCopyFrom).toBeNull();
    expect(beforeInfo.locationFile).toBe(path.join(appDataDir, 'app-data-location.yaml'));

    const parent = await mkdtemp(path.join(os.tmpdir(), 'brook-target-'));
    const target = path.join(parent, 'data');
    try {
      const saved = await app.inject({
        method: 'PUT',
        url: '/api/system/app-data',
        payload: { appDataDir: target },
      });
      expect(saved.statusCode).toBe(200);
      const info = saved.json() as typeof beforeInfo;
      expect(info.appDataDir).toBe(appDataDir);
      expect(info.configuredAppDataDir).toBe(target);
      expect(info.restartRequired).toBe(true);
      expect(info.pendingCopyFrom).toBe(appDataDir);

      const after = await app.inject({ method: 'GET', url: '/api/system' });
      expect(after.json().appDataLocation).toMatchObject({
        appDataDir,
        configuredAppDataDir: target,
        restartRequired: true,
        pendingCopyFrom: appDataDir,
      });
      const locator = await readFile(path.join(appDataDir, 'app-data-location.yaml'), 'utf8');
      expect(locator).toContain(target);
      expect(locator).toContain('copyFrom');

      const invalid = await app.inject({
        method: 'PUT',
        url: '/api/system/app-data',
        payload: { appDataDir: path.join(appDataDir, 'nested') },
      });
      expect(invalid.statusCode).toBe(400);

      const reset = await app.inject({
        method: 'PUT',
        url: '/api/system/app-data',
        payload: { appDataDir: appDataDir },
      });
      expect(reset.statusCode).toBe(200);
      expect(reset.json().restartRequired).toBe(false);
      expect(reset.json().pendingCopyFrom).toBeNull();
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});

describe('push and pull transfer agents', () => {
  it('copies directories through local push and pull agents', async () => {
    const { app, service } = await setup();
    const workflowRes = await createWorkflowFromLegacy(app, {
      schema: 'workflow-definition/v1',
      id: 'local-transfer-test',
      name: 'Local Transfer Test',
      revision: 1,
      worker: 'local',
      agents: [
        {
          id: 'publish',
          title: 'Publish',
          pass_method: 'ai_ready',
          inputs: [],
          push: {
            source: 'source/dir/',
            target: 'shared/dir/',
            timeout_seconds: 5,
          },
        },
        {
          id: 'fetch',
          title: 'Fetch',
          pass_method: 'ai_ready',
          inputs: [],
          pull: {
            source: 'shared/dir/',
            target: 'copy/dir/',
            timeout_seconds: 5,
          },
        },
      ],
      edges: [{ from: 'publish', to: 'fetch' }],
    });
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Local transfer project', workflowId: 'local-transfer-test' },
    });
    expect(created.statusCode).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;
    await createFile(app, projectId, 'source/dir/a.txt', 'alpha');
    await createFile(app, projectId, 'source/dir/nested/b.txt', 'beta');
    const start = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    expect(start.statusCode).toBe(200);
    await waitFor(
      service,
      projectId,
      (state) =>
        state.agents.publish?.status === 'passed' && state.agents.fetch?.status === 'passed',
    );
    const shared = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=shared/dir/nested/b.txt`,
    });
    expect(shared.statusCode).toBe(200);
    expect(shared.json().content).toBe('beta');
    const copied = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=copy/dir/nested/b.txt`,
    });
    expect(copied.statusCode).toBe(200);
    expect(copied.json().content).toBe('beta');
  });

  it('lets a remote worker push a file to the coordinator workspace', async () => {
    const { app, service } = await setup();
    const register = await app.inject({
      method: 'POST',
      url: '/internal/workers/register',
      payload: {
        instanceId: 'push-worker',
        name: 'worker-a',
        protocolVersion: WORKER_PROTOCOL_VERSION,
        version: 'test',
        runtimes: [TRANSFER_RUNTIME_ID],
        concurrency: 1,
      },
    });
    expect(register.statusCode).toBe(200);
    const workflowRes = await createWorkflowFromLegacy(app, {
      schema: 'workflow-definition/v1',
      id: 'remote-push-test',
      name: 'Remote Push Test',
      revision: 1,
      agents: [
        {
          id: 'publish',
          title: 'Publish',
          pass_method: 'ai_ready',
          worker: 'worker-a',
          inputs: [],
          push: {
            source: 'artifacts/report.md',
            target: 'shared/report.md',
            timeout_seconds: 5,
          },
        },
      ],
      edges: [],
    });
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Remote push project', workflowId: 'remote-push-test' },
    });
    expect(created.statusCode).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    let job: {
      attemptId: string;
      token: string;
      request: { task: { transfer?: { kind: string; source: string; target: string } } };
    } | null = null;
    for (let index = 0; index < 20 && !job; index += 1) {
      const poll = await app.inject({
        method: 'GET',
        url: '/internal/workers/worker-a/jobs?wait=500',
        headers: { 'x-brook-worker-id': 'push-worker' },
      });
      expect(poll.statusCode).toBe(200);
      job = poll.json().job;
    }
    expect(job).toBeTruthy();
    expect(job!.request.task.transfer).toEqual({
      kind: 'push',
      source: 'artifacts/report.md',
      target: 'shared/report.md',
    });
    const written = await app.inject({
      method: 'POST',
      url: `/internal/attempts/${job!.attemptId}/tool`,
      headers: {
        authorization: `Bearer ${job!.token}`,
        'x-agent-protocol-version': String(AGENT_PROTOCOL_VERSION),
      },
      payload: {
        tool: 'transferWrite',
        args: {
          path: '',
          data: Buffer.from('# Remote report\n').toString('base64'),
          offset: 0,
          final: true,
        },
      },
    });
    expect(written.statusCode).toBe(200);
    expect(written.json().ok).toBe(true);
    const complete = await app.inject({
      method: 'POST',
      url: `/internal/workers/worker-a/jobs/${job!.attemptId}/complete`,
      headers: { 'x-brook-worker-id': 'push-worker' },
      payload: {
        schema: 'worker-completion/v1',
        attemptId: job!.attemptId,
        token: job!.token,
        result: { status: 'succeeded', summary: 'pushed' },
      },
    });
    expect(complete.statusCode).toBe(200);
    await waitFor(service, projectId, (state) => state.agents.publish?.status === 'passed');
    const report = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=shared/report.md`,
    });
    expect(report.statusCode).toBe(200);
    expect(report.json().content).toBe('# Remote report\n');
  });

  it('lets a remote worker pull a file from the coordinator workspace', async () => {
    const { app, service } = await setup();
    const register = await app.inject({
      method: 'POST',
      url: '/internal/workers/register',
      payload: {
        instanceId: 'pull-worker',
        name: 'worker-b',
        protocolVersion: WORKER_PROTOCOL_VERSION,
        version: 'test',
        runtimes: [TRANSFER_RUNTIME_ID],
        concurrency: 1,
      },
    });
    expect(register.statusCode).toBe(200);
    const workflowRes = await createWorkflowFromLegacy(app, {
      schema: 'workflow-definition/v1',
      id: 'remote-pull-test',
      name: 'Remote Pull Test',
      revision: 1,
      agents: [
        {
          id: 'fetch',
          title: 'Fetch',
          pass_method: 'ai_ready',
          worker: 'worker-b',
          inputs: [],
          pull: {
            source: 'shared/report.md',
            target: 'artifacts/pulled.md',
            timeout_seconds: 5,
          },
        },
      ],
      edges: [],
    });
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Remote pull project', workflowId: 'remote-pull-test' },
    });
    expect(created.statusCode).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;
    await createFile(app, projectId, 'shared/report.md', '# Pull me\n');
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    let job: {
      attemptId: string;
      token: string;
      request: { task: { transfer?: { kind: string; source: string; target: string } } };
    } | null = null;
    for (let index = 0; index < 20 && !job; index += 1) {
      const poll = await app.inject({
        method: 'GET',
        url: '/internal/workers/worker-b/jobs?wait=500',
        headers: { 'x-brook-worker-id': 'pull-worker' },
      });
      expect(poll.statusCode).toBe(200);
      job = poll.json().job;
    }
    expect(job).toBeTruthy();
    expect(job!.request.task.transfer).toEqual({
      kind: 'pull',
      source: 'shared/report.md',
      target: 'artifacts/pulled.md',
    });
    const toolHeaders = {
      authorization: `Bearer ${job!.token}`,
      'x-agent-protocol-version': String(AGENT_PROTOCOL_VERSION),
    };
    const listed = await app.inject({
      method: 'POST',
      url: `/internal/attempts/${job!.attemptId}/tool`,
      headers: toolHeaders,
      payload: { tool: 'transferList', args: {} },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().result).toMatchObject({
      kind: 'file',
      files: [{ path: '', bytes: 10 }],
    });
    const read = await app.inject({
      method: 'POST',
      url: `/internal/attempts/${job!.attemptId}/tool`,
      headers: toolHeaders,
      payload: { tool: 'transferRead', args: { path: '', offset: 0, length: 512 * 1024 } },
    });
    expect(read.statusCode).toBe(200);
    expect(Buffer.from(read.json().result.data, 'base64').toString('utf8')).toBe('# Pull me\n');
    const complete = await app.inject({
      method: 'POST',
      url: `/internal/workers/worker-b/jobs/${job!.attemptId}/complete`,
      headers: { 'x-brook-worker-id': 'pull-worker' },
      payload: {
        schema: 'worker-completion/v1',
        attemptId: job!.attemptId,
        token: job!.token,
        result: { status: 'succeeded', summary: 'pulled' },
      },
    });
    expect(complete.statusCode).toBe(200);
    await waitFor(service, projectId, (state) => state.agents.fetch?.status === 'passed');
  });
});

describe('workflow-level loops', () => {
  it('runs every iteration, stops immediately, and resumes on owner retry', async () => {
    const { app, service, appDataDir } = await setup();
    await ensureTestAgent(app, {
      id: 'loop-step',
      title: 'Loop Step',
      pass_method: 'owner_submit',
    });
    const workflowRes = await app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        workflow: {
          schema: 'workflow-definition/v2',
          name: 'Loop Workflow',
          agents: ['loop-step'],
          edges: [],
          loop: { count: 2 },
          coordinator: TEST_COORDINATOR,
        },
      },
    });
    expect(workflowRes.statusCode).toBe(200);
    const workflow = workflowRes.json() as { id: string };
    const projectRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Loop Project', workflowId: workflow.id },
    });
    expect(projectRes.statusCode).toBe(200);
    const created = projectRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    expect(created.loops).toEqual([
      expect.objectContaining({ segment: 'main', count: 2, iteration: 0, status: 'not_run' }),
    ]);

    const started = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(started.statusCode).toBe(200);
    const startedSnapshot = started.json() as ProjectSnapshot;
    expect(startedSnapshot.loops[0]).toMatchObject({ iteration: 1, status: 'running' });
    expect(startedSnapshot.agents['loop-step']).toMatchObject({
      status: 'running',
      phase: 'human_work',
      round: 1,
    });

    const firstAgent = await getAgent(app, projectId, 'loop-step');
    const firstSubmit = await action(
      app,
      projectId,
      'loop-step',
      'submit',
      firstAgent.state.revision,
    );
    expect(firstSubmit.statusCode).toBe(200);
    const secondIteration = firstSubmit.json() as ProjectSnapshot;
    expect(secondIteration.loops[0]).toMatchObject({
      iteration: 2,
      status: 'running',
      failure_reason: null,
    });
    expect(secondIteration.agents['loop-step']).toMatchObject({
      status: 'running',
      phase: 'human_work',
      round: 2,
    });

    const stopRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/loops/main/stop`,
      headers: header(secondIteration.project.revision),
      payload: {},
    });
    expect(stopRes.statusCode).toBe(200);
    const stopped = stopRes.json() as ProjectSnapshot;
    expect(stopped.loops[0]).toMatchObject({
      iteration: 2,
      status: 'failed',
      failure_reason: 'loop_stopped',
    });
    expect(stopped.agents['loop-step']).toMatchObject({
      status: 'failed',
      failure_reason: 'loop_stopped',
    });
    expect(stopped.status).toBe('failed');

    const stoppedAgent = await getAgent(app, projectId, 'loop-step');
    const retryRes = await action(
      app,
      projectId,
      'loop-step',
      'retry',
      stoppedAgent.state.revision,
    );
    expect(retryRes.statusCode).toBe(200);
    const resumed = retryRes.json() as ProjectSnapshot;
    expect(resumed.loops[0]).toMatchObject({
      iteration: 2,
      status: 'running',
      failure_reason: null,
    });
    expect(resumed.agents['loop-step']).toMatchObject({
      status: 'running',
      phase: 'human_work',
      round: 3,
    });

    const finalAgent = await getAgent(app, projectId, 'loop-step');
    const finalSubmit = await action(
      app,
      projectId,
      'loop-step',
      'submit',
      finalAgent.state.revision,
    );
    expect(finalSubmit.statusCode).toBe(200);
    const finished = finalSubmit.json() as ProjectSnapshot;
    expect(finished.loops[0]).toMatchObject({ iteration: 2, status: 'passed' });
    expect(finished.status).toBe('passed');
    expect(finished.agents['loop-step']!.status).toBe('passed');

    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const types = (eventsRes.json().events as Array<{ type: string }>).map((event) => event.type);
    expect(types).toContain('loop.iteration.started');
    expect(types).toContain('loop.iteration.completed');
    expect(types).toContain('loop.passed');
    expect(types).toContain('loop.stopped');
    expect(types).not.toContain('coordinator.started');

    const loopStateRaw = await readFile(
      path.join(appDataDir, 'projects', projectId, 'progress', 'loops.yaml'),
      'utf8',
    );
    expect(loopStateRaw).toContain('loop-state/v1');
    expect(loopStateRaw).toContain('status: passed');
  });

  it('enforces the optional loop-wide coordinator call budget across iterations', async () => {
    const { app, service } = await setup((config) => {
      config.agentProfiles['loop-budget-coordinator'] = {
        runtime: 'fake',
        options: {
          fake: {
            coordinatorDecision: {
              action: 'retry',
              target_agent_id: 'draft',
              reason: 'Retry the missing input failure.',
            },
          },
        },
      };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'loop-budget',
      name: 'Loop Budget',
      revision: 1,
      agents: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [{ path: 'inputs/notes.md', required: true }],
          ai: {
            agent: 'product-writer',
            prompt: 'Draft the deliverable and write artifacts/draft.md.',
          },
        },
      ],
      edges: [],
      loop: { count: 2, budget: { max_calls: 1 } },
      coordinator: {
        agent: 'loop-budget-coordinator',
        prompt: 'Diagnose failures and decide whether to retry one agent.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Loop Budget Project', workflowId: 'loop-budget' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    expect(created.loops[0]).toMatchObject({
      count: 2,
      budget: { max_calls: 1 },
    });
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    const exhausted = await waitFor(
      service,
      projectId,
      (state) =>
        state.agents.draft?.status === 'failed' &&
        state.agents.draft.round === 2 &&
        state.agents.draft.coordinator.calls === 1 &&
        state.agents.draft.coordinator.active_attempt_id === null &&
        state.loops[0]?.coordinator_calls === 1,
    );
    expect(exhausted.agents.draft.coordinator.last_decision?.action).toBe('retry');
    await new Promise((resolve) => setTimeout(resolve, 200));
    const stable = service.getProjectSnapshot(projectId);
    expect(stable.agents.draft.coordinator.calls).toBe(1);
    expect(stable.loops[0]?.coordinator_calls).toBe(1);
    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const coordinatorStarts = (
      eventsRes.json().events as Array<{ type: string; agentId?: string }>
    ).filter(
      (event) =>
        event.type === 'coordinator.started' && event.agentId === 'draft',
    );
    expect(coordinatorStarts).toHaveLength(1);
  });
});

describe('project pause, resume and deletion', () => {
  function slowFake(delayMs: number) {
    return (config: Awaited<ReturnType<typeof loadAppConfig>>) => {
      const fake = config.agentRuntimes.fake;
      if (fake) fake.options = { ...fake.options, delayMs };
    };
  }

  async function createPauseWorkflow(
    app: FastifyInstance,
    id: string,
    agents: Array<Record<string, unknown>> = [
      {
        id: 'slow',
        title: 'Slow',
        pass_method: 'ai_ready',
        inputs: [],
        ai: { agent: 'fake', prompt: 'Write the draft to artifacts/slow.md.' },
      },
    ],
    edges: Array<{ from: string; to: string }> = [],
  ) {
    const res = await createWorkflowFromLegacy(app, {
      schema: 'workflow-definition/v1',
      id,
      name: `Pause Smoke ${id}`,
      revision: 1,
      agents,
      edges,
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function createAndStart(
    app: FastifyInstance,
    workflowId: string,
    name: string,
  ): Promise<{ projectId: string; snapshot: ProjectSnapshot }> {
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name, workflowId },
    });
    expect(created.statusCode).toBe(200);
    const project = created.json() as ProjectSnapshot;
    const started = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.project.id}/start`,
      headers: header(project.project.revision),
      payload: {},
    });
    expect(started.statusCode).toBe(200);
    return { projectId: project.project.id, snapshot: project };
  }

  it('interrupts running agents on pause and resumes the same round from the interrupted session', async () => {
    const { app, service, appDataDir } = await setup(slowFake(1200));
    await createPauseWorkflow(app, 'pause-smoke');
    const { projectId } = await createAndStart(app, 'pause-smoke', 'Pause Project');

    const drafting = await waitFor(
      service,
      projectId,
      (s) => s.agents.slow?.phase === 'ai_drafting' && Boolean(s.agents.slow.ai.active_attempt_id),
    );
    const attemptId = drafting.agents.slow.ai.active_attempt_id as string;

    const pausedRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/pause`,
      headers: header(drafting.project.revision),
      payload: {},
    });
    expect(pausedRes.statusCode).toBe(200);
    const paused = pausedRes.json() as ProjectSnapshot;
    expect(paused.project.paused_at).not.toBeNull();
    expect(paused.status).toBe('paused');
    expect(paused.agents.slow.status).toBe('paused');
    expect(paused.agents.slow.round).toBe(1);
    expect(paused.agents.slow.failure_reason).toBeNull();
    expect(paused.agents.slow.phase).toBeNull();
    expect(paused.agents.slow.paused?.interrupted_attempt).toBe(true);
    expect(paused.agents.slow.paused?.phase).toBe('ai_drafting');

    // The project list reports the paused state for the Pause/Start toggle.
    const listRes = await app.inject({ method: 'GET', url: '/api/projects' });
    const listed = (
      listRes.json() as {
        projects: Array<{ id: string; status: string; pausedAt: string | null }>;
      }
    ).projects.find((project) => project.id === projectId);
    expect(listed?.status).toBe('paused');
    expect(listed?.pausedAt).toBe(paused.project.paused_at);

    // The interrupted attempt finishes as aborted/paused, not as a failure.
    const interrupted = await waitFor(
      service,
      projectId,
      (s) =>
        s.agents.slow.ai.active_attempt_id === null &&
        Boolean(s.agents.slow.paused?.session_ref),
    );
    const sessionRef = interrupted.agents.slow.paused?.session_ref as string;
    expect(sessionRef).toBe(`fake-session:${attemptId}`);
    expect(interrupted.agents.slow.resume_session_ref).toBe(sessionRef);
    expect(interrupted.agents.slow.status).toBe('paused');
    expect(interrupted.agents.slow.failure_reason).toBeNull();
    expect(interrupted.agents.slow.round).toBe(1);
    expect(interrupted.agents.slow.ai.attempt).toBe(1);

    // Pausing an already paused project is idempotent, even with a stale revision.
    const againRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/pause`,
      headers: header(interrupted.project.revision),
      payload: {},
    });
    expect(againRes.statusCode).toBe(200);
    const again = againRes.json() as ProjectSnapshot;
    expect(again.project.paused_at).toBe(interrupted.project.paused_at);
    expect(again.agents.slow.status).toBe('paused');

    // Nothing advances while the project is paused.
    await new Promise((resolve) => setTimeout(resolve, 1600));
    const stillPaused = service.getProjectSnapshot(projectId);
    expect(stillPaused.status).toBe('paused');
    expect(stillPaused.agents.slow.status).toBe('paused');
    expect(stillPaused.agents.slow.ai.attempt).toBe(1);
    expect(stillPaused.agents.slow.round).toBe(1);

    // Owner actions that would advance a paused project are rejected.
    const blocked = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/agents/slow/retry`,
      headers: header(stillPaused.agents.slow.revision),
      payload: {},
    });
    expect(blocked.statusCode).toBe(409);

    const resumedRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resume`,
      headers: header(stillPaused.project.revision),
      payload: {},
    });
    expect(resumedRes.statusCode).toBe(200);
    const resumed = resumedRes.json() as ProjectSnapshot;
    expect(resumed.project.paused_at).toBeNull();
    expect(resumed.agents.slow.status).toBe('running');
    expect(resumed.agents.slow.round).toBe(1);
    expect(resumed.agents.slow.phase).toBe('ai_drafting');

    // Resuming a running project is idempotent.
    const resumedAgain = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resume`,
      headers: header(resumed.project.revision),
      payload: {},
    });
    expect(resumedAgain.statusCode).toBe(200);

    const finished = await waitFor(service, projectId, (s) => s.agents.slow?.status === 'passed');
    expect(finished.status).toBe('passed');
    // Same round continues in the next attempt with the interrupted session.
    expect(finished.agents.slow.round).toBe(1);
    expect(finished.agents.slow.ai.attempt).toBe(2);
    expect(finished.agents.slow.paused).toBeNull();
    expect(finished.agents.slow.resume_session_ref).toBeNull();

    const workspaceDir = path.join(appDataDir, 'projects', projectId, 'workspace');
    const artifact = await readFile(path.join(workspaceDir, 'artifacts', 'slow.md'), 'utf8');
    expect(artifact).toContain('Resumed after a project pause');

    // The resumed attempt manifest records which session it continued.
    const attemptsDir = path.join(
      appDataDir,
      'projects',
      projectId,
      'progress',
      'runtime',
      'attempts',
    );
    let resumedManifest: Record<string, unknown> | undefined;
    for (const dir of await readdir(attemptsDir)) {
      const manifest = JSON.parse(
        await readFile(path.join(attemptsDir, dir, 'manifest.json'), 'utf8'),
      ) as Record<string, unknown>;
      if (manifest.attempt_id !== attemptId) resumedManifest = manifest;
    }
    expect(resumedManifest?.resume_session_ref).toBe(sessionRef);

    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const events = eventsRes.json().events as Array<{
      type: string;
      data?: Record<string, unknown>;
    }>;
    const types = events.map((event) => event.type);
    expect(types).toContain('project.paused');
    expect(types).toContain('agent.paused');
    expect(types).toContain('project.resumed');
    expect(types).toContain('agent.resumed');
    expect(
      events.some(
        (event) =>
          event.type === 'agent.ai.attempt_finished' &&
          event.data?.code === 'paused_by_project' &&
          event.data?.status === 'aborted',
      ),
    ).toBe(true);
    expect(types).not.toContain('agent.failed');
  });

  it('pauses a project that waits for an owner answer and resumes the same round', async () => {
    const { app, service } = await setup((config) => {
      const profile = config.agentProfiles['product-writer'];
      if (profile) profile.options.fake = { askQuestions: ['Which regions?'] };
    });
    const workflowRes = await createWorkflowFromLegacy(app, {
      schema: 'workflow-definition/v1',
      id: 'pause-question',
      name: 'Pause Question',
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
            timeout_seconds: 60,
            ask_user_level: 'medium',
          },
        },
      ],
      edges: [],
    });
    expect(workflowRes.statusCode).toBe(200);
    const { projectId } = await createAndStart(app, 'pause-question', 'Paused Question');
    const asking = await waitFor(service, projectId, (s) => s.agents.draft?.phase === 'awaiting_answer');
    const openQuestion = (asking.questions.draft ?? []).find((question) => question.status === 'open');
    expect(openQuestion).toBeTruthy();

    const pausedRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/pause`,
      headers: header(asking.project.revision),
      payload: {},
    });
    expect(pausedRes.statusCode).toBe(200);
    const paused = pausedRes.json() as ProjectSnapshot;
    expect(paused.agents.draft.status).toBe('paused');
    expect(paused.agents.draft.paused?.phase).toBe('awaiting_answer');
    expect(paused.questions.draft?.[0]?.status).toBe('closed');
    expect(paused.questions.draft?.[0]?.close_reason).toBe('paused_by_owner');
    expect(paused.inbox.items).toHaveLength(0);

    const interrupted = await waitFor(
      service,
      projectId,
      (s) => s.agents.draft.ai.active_attempt_id === null,
    );
    expect(interrupted.agents.draft.status).toBe('paused');
    expect(interrupted.agents.draft.failure_reason).toBeNull();

    const resumedRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resume`,
      headers: header(interrupted.project.revision),
      payload: {},
    });
    expect(resumedRes.statusCode).toBe(200);
    const resumed = resumedRes.json() as ProjectSnapshot;
    expect(resumed.agents.draft.status).toBe('running');
    expect(resumed.agents.draft.round).toBe(1);
    expect(resumed.agents.draft.phase).toBe('ai_drafting');

    // The resumed attempt asks again and the answer completes the same round.
    const askingAgain = await waitFor(
      service,
      projectId,
      (s) =>
        s.agents.draft?.phase === 'awaiting_answer' &&
        (s.questions.draft ?? []).some((question) => question.status === 'open'),
    );
    const question = (askingAgain.questions.draft ?? []).find(
      (candidate) => candidate.status === 'open',
    )!;
    expect(askingAgain.agents.draft.ai.attempt).toBe(2);
    const detail = await getAgent(app, projectId, 'draft');
    const answered = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/agents/draft/questions/${question.id}/answer`,
      headers: header(detail.state.revision),
      payload: { answer: 'EU only.' },
    });
    expect(answered.statusCode).toBe(200);
    const passed = await waitFor(service, projectId, (s) => s.agents.draft?.status === 'passed');
    expect(passed.agents.draft.round).toBe(1);
  });

  it('pauses an agent waiting for a worker and dispatches it on resume', async () => {
    const { app, service } = await setup();
    await createPauseWorkflow(app, 'pause-worker', [
      {
        id: 'remote',
        title: 'Remote',
        pass_method: 'ai_ready',
        worker: 'pause-worker',
        inputs: [],
        ai: {
          agent: 'fake',
          prompt: 'Write the remote result to artifacts/remote.md.',
          ask_user_level: 'off',
        },
      },
    ]);
    const { projectId } = await createAndStart(app, 'pause-worker', 'Paused Worker');
    const waiting = await waitFor(
      service,
      projectId,
      (s) => s.agents.remote?.phase === 'waiting_for_worker',
    );
    expect(waiting.agents.remote.status).toBe('running');

    const pausedRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/pause`,
      headers: header(waiting.project.revision),
      payload: {},
    });
    expect(pausedRes.statusCode).toBe(200);
    const paused = pausedRes.json() as ProjectSnapshot;
    expect(paused.agents.remote.status).toBe('paused');
    expect(paused.agents.remote.paused?.phase).toBe('waiting_for_worker');
    expect(paused.agents.remote.paused?.interrupted_attempt).toBe(false);

    // The worker comes online while the project is paused: nothing starts yet.
    const register = await app.inject({
      method: 'POST',
      url: '/internal/workers/register',
      payload: {
        name: 'pause-worker',
        protocolVersion: WORKER_PROTOCOL_VERSION,
        version: 'test',
        runtimes: ['fake'],
        concurrency: 1,
      },
    });
    expect(register.statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const stillPaused = service.getProjectSnapshot(projectId);
    expect(stillPaused.agents.remote.status).toBe('paused');
    expect(stillPaused.agents.remote.ai.active_attempt_id).toBeNull();

    // Resuming dispatches the waiting agent to the now-available worker.
    const resumedRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resume`,
      headers: header(stillPaused.project.revision),
      payload: {},
    });
    expect(resumedRes.statusCode).toBe(200);
    const resumed = resumedRes.json() as ProjectSnapshot;
    expect(resumed.agents.remote.status).toBe('running');
    expect(resumed.agents.remote.phase).toBe('ai_drafting');

    let job: { attemptId: string; token: string } | null = null;
    for (let i = 0; i < 40 && !job; i += 1) {
      const poll = await app.inject({
        method: 'GET',
        url: '/internal/workers/pause-worker/jobs?wait=200',
      });
      expect(poll.statusCode).toBe(200);
      job = poll.json().job;
    }
    expect(job).toBeTruthy();
    const complete = await app.inject({
      method: 'POST',
      url: `/internal/workers/pause-worker/jobs/${job!.attemptId}/complete`,
      payload: {
        schema: 'worker-completion/v1',
        attemptId: job!.attemptId,
        token: job!.token,
        result: { status: 'succeeded', summary: 'resumed remote draft' },
      },
    });
    expect(complete.statusCode).toBe(200);
    const passed = await waitFor(service, projectId, (s) => s.agents.remote?.status === 'passed');
    expect(passed.agents.remote.round).toBe(1);
  });

  it('leaves passed and failed agents untouched by a pause', async () => {
    const { app, service } = await setup(slowFake(800));
    await createPauseWorkflow(
      app,
      'pause-pair',
      [
        {
          id: 'fast',
          title: 'Fast',
          pass_method: 'ai_ready',
          inputs: [],
          ai: { agent: 'fake', prompt: 'Write the result to artifacts/fast.md.' },
        },
        {
          id: 'slow',
          title: 'Slow',
          pass_method: 'ai_ready',
          inputs: [],
          ai: { agent: 'fake', prompt: 'Write the result to artifacts/slow.md.' },
        },
      ],
      [{ from: 'fast', to: 'slow' }],
    );
    const { projectId } = await createAndStart(app, 'pause-pair', 'Pause Pair');
    const slowRunning = await waitFor(
      service,
      projectId,
      (s) => s.agents.slow?.phase === 'ai_drafting' && Boolean(s.agents.slow.ai.active_attempt_id),
    );
    expect(slowRunning.agents.fast.status).toBe('passed');
    expect(slowRunning.agents.slow.status).toBe('running');

    const pausedRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/pause`,
      headers: header(slowRunning.project.revision),
      payload: {},
    });
    expect(pausedRes.statusCode).toBe(200);
    const paused = pausedRes.json() as ProjectSnapshot;
    // The finished agent and its outputs are kept; only the running one is paused.
    expect(paused.agents.fast.status).toBe('passed');
    expect(paused.agents.fast.failure_reason).toBeNull();
    expect(paused.agents.fast.paused).toBeNull();
    expect(paused.agents.slow.status).toBe('paused');
    const fastArtifact = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/fast.md`,
    });
    expect(fastArtifact.statusCode).toBe(200);

    await waitFor(
      service,
      projectId,
      (s) => s.agents.slow.ai.active_attempt_id === null,
    );
    const resumed = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resume`,
      headers: header(service.getProjectSnapshot(projectId).project.revision),
      payload: {},
    });
    expect(resumed.statusCode).toBe(200);
    const finished = await waitFor(service, projectId, (s) => s.status === 'passed');
    expect(finished.agents.fast.status).toBe('passed');
    expect(finished.agents.slow.status).toBe('passed');

    // A failed agent is not resurrected or re-failed by pause/resume either.
    await createPauseWorkflow(app, 'pause-missing-input', [
      {
        id: 'needs-input',
        title: 'Needs input',
        pass_method: 'ai_ready',
        inputs: [{ path: 'inputs/notes.md', required: true }],
        ai: { agent: 'fake', prompt: 'Write artifacts/notes.md.' },
      },
    ]);
    const failedRun = await createAndStart(app, 'pause-missing-input', 'Pause Failed');
    const failed = await waitFor(
      service,
      failedRun.projectId,
      (s) =>
        s.agents['needs-input']?.status === 'failed' &&
        s.agents['needs-input'].coordinator.calls === 1 &&
        s.agents['needs-input'].coordinator.active_attempt_id === null,
    );
    expect(failed.agents['needs-input'].failure_reason).toBe('missing_inputs');
    const pausedFailed = await app.inject({
      method: 'POST',
      url: `/api/projects/${failedRun.projectId}/pause`,
      headers: header(failed.project.revision),
      payload: {},
    });
    expect(pausedFailed.statusCode, pausedFailed.body).toBe(200);
    const failedPaused = pausedFailed.json() as ProjectSnapshot;
    expect(failedPaused.status).toBe('failed');
    expect(failedPaused.agents['needs-input'].status).toBe('failed');
    expect(failedPaused.agents['needs-input'].failure_reason).toBe('missing_inputs');
    const resumedFailed = await app.inject({
      method: 'POST',
      url: `/api/projects/${failedRun.projectId}/resume`,
      headers: header(failedPaused.project.revision),
      payload: {},
    });
    expect(resumedFailed.statusCode).toBe(200);
    expect((resumedFailed.json() as ProjectSnapshot).status).toBe('failed');
  });

  it('keeps the pause across a service restart and does not resume on its own', async () => {
    const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-pause-restart-'));
    let first: ProductService | undefined;
    let second: ProductService | undefined;
    try {
      const config = await loadAppConfig(appDataDir);
      first = (
        await createService({
          appDataDir,
          config,
          hub: new SseHub(),
          toolApiBase: 'http://127.0.0.1:1',
          deferScheduling: true,
        })
      ).service;
      await first.createAgent({
        schema: 'agent/v1',
        id: 'slow',
        name: 'Slow',
        revision: 1,
        pass_method: 'ai_ready',
        inputs: [],
        ai: { agent: 'fake', prompt: 'Write artifacts/slow.md.' },
      });
      await first.createWorkflow({
        schema: 'workflow-definition/v2',
        id: 'pause-restart',
        name: 'Pause Restart',
        revision: 1,
        agents: ['slow'],
        coordinator: TEST_COORDINATOR,
        edges: [],
      });
      const created = await first.createProject({ name: 'Paused Restart', workflowId: 'pause-restart' });
      const projectId = created.project.id;
      await first.startProject(projectId, created.project.revision);
      const running = first.getProjectSnapshot(projectId);
      await first.pauseProject(projectId, running.project.revision);
      const paused = first.getProjectSnapshot(projectId);
      expect(paused.project.paused_at).not.toBeNull();
      expect(paused.agents.slow.status).toBe('paused');
      expect(paused.agents.slow.paused?.interrupted_attempt).toBe(false);
      const projectPath = (await first.listProjects()).find((p) => p.id === projectId)!.path;
      const storedMeta = await readFile(path.join(projectPath, 'progress', 'project.yaml'), 'utf8');
      expect(storedMeta).toContain('paused_at');
      await first.shutdown();
      first = undefined;

      second = (
        await createService({
          appDataDir,
          config: await loadAppConfig(appDataDir),
          hub: new SseHub(),
          toolApiBase: 'http://127.0.0.1:1',
        })
      ).service;
      const recovered = second.getProjectSnapshot(projectId);
      expect(recovered.status).toBe('paused');
      expect(recovered.project.paused_at).not.toBeNull();
      expect(recovered.agents.slow.status).toBe('paused');
      expect(recovered.agents.slow.resume_session_ref).toBeNull();
      // The scheduler must not start the paused agent on its own after restart.
      await new Promise((resolve) => setTimeout(resolve, 400));
      const stable = second.getProjectSnapshot(projectId);
      expect(stable.agents.slow.status).toBe('paused');
      expect(stable.agents.slow.ai.active_attempt_id).toBeNull();
      expect(stable.agents.slow.ai.attempt).toBe(0);

      await second.resumeProject(projectId, stable.project.revision);
      const resumed = second.getProjectSnapshot(projectId);
      expect(resumed.project.paused_at).toBeNull();
      expect(resumed.agents.slow.status).toBe('running');
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (second.getProjectSnapshot(projectId).agents.slow.status === 'passed') break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(second.getProjectSnapshot(projectId).agents.slow.status).toBe('passed');
    } finally {
      await second?.shutdown().catch(() => undefined);
      await first?.shutdown().catch(() => undefined);
      await rm(appDataDir, { recursive: true, force: true });
    }
  });

  it('deletes a project only with explicit confirmation, stopping agents and cascading data', async () => {
    const { app, service, appDataDir, conversations } = await setup(slowFake(1500));
    await createPauseWorkflow(app, 'delete-smoke');
    const { projectId } = await createAndStart(app, 'delete-smoke', 'Delete Project');
    const drafting = await waitFor(
      service,
      projectId,
      (s) => s.agents.slow?.phase === 'ai_drafting' && Boolean(s.agents.slow.ai.active_attempt_id),
    );
    const attemptId = drafting.agents.slow.ai.active_attempt_id as string;

    // A conversation that references the project.
    const convRes = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      payload: { runtime: 'fake', model: 'fake-chat', project_id: projectId },
    });
    expect(convRes.statusCode).toBe(200);
    const conversationId = (convRes.json() as { id: string }).id;
    await conversations.addProjectRef(conversationId, projectId);
    const linked = (await app.inject({ method: 'GET', url: `/api/conversations/${conversationId}` })).json() as {
      project_id?: string;
      projects: string[];
    };
    expect(linked.project_id).toBe(projectId);
    expect(linked.projects).toContain(projectId);

    const projectDir = await getProjectPath(service, projectId);

    // No confirmation parameter: nothing is deleted.
    const noConfirm = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}`,
      payload: {},
    });
    expect(noConfirm.statusCode).toBe(400);
    expect(
      (noConfirm.json() as { error: { details?: { reason?: string } } }).error.details?.reason,
    ).toBe('confirm_required');
    const wrongConfirm = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}`,
      payload: { confirm: 'prj_someone_else' },
    });
    expect(wrongConfirm.statusCode).toBe(400);
    const falseConfirm = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}`,
      payload: { confirm: false },
    });
    expect(falseConfirm.statusCode).toBe(400);
    expect(await stat(path.join(projectDir, 'progress', 'project.yaml'))).toBeTruthy();
    expect(service.getProjectSnapshot(projectId).project.paused_at).toBeNull();

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}`,
      payload: { confirm: true },
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({ deleted: true, projectId });

    // Project data, memory state and registry entry are gone.
    await expect(stat(projectDir)).rejects.toThrow();
    expect((await service.listProjects()).some((project) => project.id === projectId)).toBe(false);
    const missing = await app.inject({ method: 'GET', url: `/api/projects/${projectId}` });
    expect(missing.statusCode).toBe(404);
    const registry = JSON.parse(await readFile(path.join(appDataDir, 'projects.json'), 'utf8')) as {
      projects: Array<{ id: string }>;
    };
    expect(registry.projects.some((project) => project.id === projectId)).toBe(false);

    // The running attempt was stopped and its token is no longer active.
    expect(service.getAttemptRegistry().get(attemptId)).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(() => service.getProjectSnapshot(projectId)).toThrow();

    // The conversation survives but no longer references the project.
    const convAfter = await app.inject({ method: 'GET', url: `/api/conversations/${conversationId}` });
    expect(convAfter.statusCode).toBe(200);
    const detail = convAfter.json() as { project_id?: string; projects: string[] };
    expect(detail.project_id).toBeUndefined();
    expect(detail.projects).toEqual([]);

    // Deleting an already deleted project is a clear not-found result, not a 500.
    const again = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}`,
      payload: { confirm: true },
    });
    expect(again.statusCode).toBe(404);
    expect((again.json() as { error: { code: string } }).error.code).toBe('not_found');
  });
});

async function getProjectPath(service: ProductService, projectId: string): Promise<string> {
  const projects = await service.listProjects();
  const found = projects.find((p) => p.id === projectId);
  if (!found) throw new Error(`project not found: ${projectId}`);
  return found.path;
}

describe('coordinator gate', () => {
  const gateAgents = [
    {
      id: 'implementer',
      title: 'Implementer',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [{ path: 'artifacts/implementation.md' }],
      ai: {
        agent: 'product-writer',
        prompt: 'Implement the change and write artifacts/implementation.md.',
      },
    },
    {
      id: 'reviewer',
      title: 'Reviewer',
      pass_method: 'ai_ready',
      inputs: [{ path: 'artifacts/implementation.md', required: false }],
      outputs: [{ path: 'artifacts/code-review.md' }],
      ai: {
        agent: 'product-writer',
        prompt: 'Review the implementation and write artifacts/code-review.md.',
      },
    },
    {
      id: 'commit',
      title: 'Commit',
      pass_method: 'ai_ready',
      inputs: [{ path: 'artifacts/code-review.md', required: false }],
      outputs: [{ path: 'artifacts/commit-report.md' }],
      ai: {
        agent: 'product-writer',
        prompt: 'Commit the work and write artifacts/commit-report.md.',
      },
    },
  ];

  interface GateWorkflowOptions {
    id: string;
    agents?: typeof gateAgents;
    edges?: Array<{ from: string; to: string }>;
    maxReturns?: number;
    coordinatorProfile?: string;
    coordinatorOptions?: Record<string, unknown>;
  }

  async function setupGateProject(
    options: GateWorkflowOptions,
  ): Promise<{ projectId: string; project: ProjectSnapshot; harness: Harness }> {
    const harness = await setup((config) => {
      config.agentProfiles[options.coordinatorProfile ?? 'gate-coord'] = {
        runtime: 'fake',
        options: options.coordinatorOptions ?? {},
      };
    });
    const agents = options.agents ?? gateAgents;
    const workflow = {
      schema: 'workflow-definition/v1',
      id: options.id,
      name: `Gate ${options.id}`,
      revision: 1,
      agents,
      edges:
        options.edges ??
        [
          { from: 'implementer', to: 'reviewer' },
          { from: 'reviewer', to: 'commit' },
        ],
      coordinator: {
        agent: options.coordinatorProfile ?? 'gate-coord',
        prompt: 'Gate coordinator: decide whether the completed agent may continue.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
        gate: { enabled: true, max_returns: options.maxReturns ?? 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(harness.app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await harness.app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: `Gate Project ${options.id}`, workflowId: options.id },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const startRes = await harness.app.inject({
      method: 'POST',
      url: `/api/projects/${created.project.id}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    return { projectId: created.project.id, project: created, harness };
  }

  const twoAgents = gateAgents.slice(0, 2);
  const twoEdges = [{ from: 'implementer', to: 'reviewer' }];

  it('consults the coordinator, sends an upstream agent back, and proceeds to completion', async () => {
    const { app, service } = await setup((config) => {
      config.agentProfiles['gate-coord'] = {
        runtime: 'fake',
        options: {
          fake: {
            coordinatorDecisions: [
              { action: 'proceed', reason: 'Implementation complete.' },
              {
                action: 'retry',
                target_agent_id: 'implementer',
                reason: 'Fix I-1..I-3 in artifacts/code-review.md',
              },
              { action: 'proceed', reason: 'Implementation fixed.' },
              { action: 'proceed', reason: 'Review passed.' },
              { action: 'proceed', reason: 'Ready to commit.' },
            ],
          },
        },
      };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'gate-loop',
      name: 'Gate Loop',
      revision: 1,
      agents: gateAgents,
      edges: [
        { from: 'implementer', to: 'reviewer' },
        { from: 'reviewer', to: 'commit' },
      ],
      coordinator: {
        agent: 'gate-coord',
        prompt: 'Gate coordinator: decide whether the completed agent may continue.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
        gate: { enabled: true, max_returns: 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Gate Loop Project', workflowId: 'gate-loop' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);

    const finished = await waitFor(service, projectId, (s) => s.status === 'passed', 20000);
    expect(finished.agents.implementer.status).toBe('passed');
    expect(finished.agents.reviewer.status).toBe('passed');
    expect(finished.agents.commit.status).toBe('passed');
    expect(finished.agents.implementer.round).toBe(2);
    expect(finished.agents.reviewer.round).toBe(2);
    expect(finished.agents.implementer.gate).toBeUndefined();
    expect(finished.agents.reviewer.gate).toBeUndefined();
    const loop = finished.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({ reviewer: 1 });
    expect(loop.gate_consultations).toBe(5);
    expect(finished.agents.reviewer.coordinator.calls).toBe(0);
    expect(finished.agents.reviewer.coordinator.last_decision?.action).toBe('proceed');

    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const events = eventsRes.json().events as Array<{
      type: string;
      agentId?: string;
      data?: Record<string, unknown>;
    }>;
    const returned = events.find((event) => event.type === 'agent.gate.returned');
    expect(returned?.agentId).toBe('reviewer');
    expect(returned?.data).toMatchObject({
      requester: 'reviewer',
      target: 'implementer',
      returns: 1,
      max_returns: 3,
    });
    expect(String(returned?.data?.reason_excerpt)).toContain('I-1..I-3');
    expect(
      events.some(
        (event) =>
          event.type === 'coordinator.decided' &&
          event.data?.trigger === 'gate' &&
          event.data?.action === 'retry' &&
          event.data?.target_agent_id === 'implementer',
      ),
    ).toBe(true);
    expect(
      events.filter(
        (event) => event.type === 'agent.passed' && event.data?.by === 'gate',
      ).length,
    ).toBe(4);
    expect(
      events.some(
        (event) => event.type === 'coordinator.started' && event.data?.trigger === 'gate',
      ),
    ).toBe(true);

    // The recovery reason reached the target agent's next prompt.
    const implContent = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/implementation.md`,
    });
    expect(implContent.json().content).toContain('## Recovery instruction');
    expect(implContent.json().content).toContain('Fix I-1..I-3 in artifacts/code-review.md');
    expect(implContent.json().content).toContain('## Completion statement (gate enabled workflow)');
    expect(finished.agents.implementer.retry_note).toBeNull();
  });

  it('stops at max_returns and lets the owner reopen the gate with one more return', async () => {
    const { projectId, harness } = await setupGateProject({
      id: 'gate-max-returns',
      agents: twoAgents,
      edges: twoEdges,
      maxReturns: 1,
      coordinatorOptions: {
        fake: {
          coordinatorDecisions: [
            { action: 'proceed', reason: 'Implementation complete.' },
            {
              action: 'retry',
              target_agent_id: 'implementer',
              reason: 'Fix I-1 in artifacts/code-review.md',
            },
            { action: 'proceed', reason: 'Implementation fixed.' },
            {
              action: 'retry',
              target_agent_id: 'implementer',
              reason: 'Still see I-1 in artifacts/code-review.md',
            },
            { action: 'proceed', reason: 'Owner asked to reopen and review passed.' },
          ],
        },
      },
    });
    const { app, service } = harness;
    const blocked = await waitFor(
      service,
      projectId,
      (s) => s.agents.reviewer?.gate?.blocked_reason === 'max_returns_reached',
    );
    expect(blocked.status).toBe('running');
    expect(blocked.agents.reviewer.status).toBe('running');
    expect(blocked.agents.reviewer.phase).toBe('awaiting_gate');
    expect(blocked.agents.reviewer.gate?.max_returns).toBe(1);
    expect(blocked.agents.reviewer.coordinator.calls).toBe(0);
    const loop = blocked.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({ reviewer: 1 });
    expect(loop.gate_consultations).toBe(4);
    expect(blocked.inbox.items.some((item) => item.kind === 'gate_blocked')).toBe(true);
    expect(blocked.agents.implementer.status).toBe('passed');
    expect(blocked.agents.implementer.round).toBe(2);

    const eventsBefore = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string }>;
    const startsBefore = eventsBefore.filter((event) => event.type === 'coordinator.started')
      .length;
    await new Promise((resolve) => setTimeout(resolve, 250));
    const eventsIdle = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string }>;
    expect(
      eventsIdle.filter((event) => event.type === 'coordinator.started').length,
    ).toBe(startsBefore);
    expect(service.getProjectSnapshot(projectId).status).toBe('running');

    let detail = await getAgent(app, projectId, 'reviewer');
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/agents/reviewer`,
    });
    expect((detailRes.json() as { availableActions: string[] }).availableActions).toEqual(
      expect.arrayContaining(['accept-gate', 'reopen-gate', 'stop-gate']),
    );
    const reopenRes = await action(app, projectId, 'reviewer', 'reopen-gate', detail.state.revision);
    expect(reopenRes.statusCode).toBe(200);
    const afterReopen = await waitFor(
      service,
      projectId,
      (s) => s.status === 'passed',
      15000,
    );
    const finalLoop = afterReopen.loops.find((item) => item.segment === 'main')!;
    expect(finalLoop.gate_return_bonus).toEqual({ reviewer: 1 });
    expect(finalLoop.gate_returns).toEqual({ reviewer: 1 });
    expect(finalLoop.gate_consultations).toBe(5);
    const allEvents = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string; agentId?: string; data?: Record<string, unknown> }>;
    expect(
      allEvents.some(
        (event) =>
          event.type === 'agent.gate.requested' &&
          event.agentId === 'reviewer' &&
          event.data?.by === 'owner' &&
          event.data?.max_returns === 2,
      ),
    ).toBe(true);
  });

  it('gives every triggering agent its own return quota', async () => {
    const perAgentAgents = [
      gateAgents[0],
      {
        ...gateAgents[1],
        id: 'tech-design-reviewer',
        title: 'Tech Design Reviewer',
        outputs: [{ path: 'artifacts/tech-review.md' }],
        ai: {
          ...gateAgents[1].ai,
          prompt: 'Review the design and write artifacts/tech-review.md.',
        },
      },
      {
        ...gateAgents[1],
        id: 'code-reviewer',
        title: 'Code Reviewer',
        outputs: [{ path: 'artifacts/code-review.md' }],
        ai: {
          ...gateAgents[1].ai,
          prompt: 'Review the code and write artifacts/code-review.md.',
        },
      },
    ];
    const { projectId, harness } = await setupGateProject({
      id: 'gate-per-agent-quota',
      agents: perAgentAgents,
      edges: [
        { from: 'implementer', to: 'tech-design-reviewer' },
        { from: 'tech-design-reviewer', to: 'code-reviewer' },
      ],
      maxReturns: 1,
      coordinatorOptions: {
        fake: {
          coordinatorDecisions: [
            // First run: implementer, tech-design-reviewer, then code-reviewer.
            { action: 'proceed', reason: 'Implementation complete.' },
            { action: 'proceed', reason: 'Tech design complete.' },
            {
              action: 'retry',
              target_agent_id: 'implementer',
              reason: 'Code reviewer asks for a code fix.',
            },
            // Second run: tech-design-reviewer still has its own return.
            { action: 'proceed', reason: 'Implementation fixed.' },
            {
              action: 'retry',
              target_agent_id: 'implementer',
              reason: 'Tech design reviewer asks for a design fix.',
            },
            // Third run: code-reviewer has already used its only return.
            { action: 'proceed', reason: 'Implementation fixed again.' },
            { action: 'proceed', reason: 'Tech design fixed.' },
            {
              action: 'retry',
              target_agent_id: 'implementer',
              reason: 'Code reviewer wants another pass.',
            },
            // After the owner reopens the code-reviewer gate.
            { action: 'proceed', reason: 'Owner reopened the code reviewer gate.' },
          ],
        },
      },
    });
    const { app, service } = harness;

    // code-reviewer used its single return; tech-design-reviewer still has its own.
    const blocked = await waitFor(
      service,
      projectId,
      (s) => s.agents['code-reviewer']?.gate?.blocked_reason === 'max_returns_reached',
    );
    expect(blocked.agents['code-reviewer'].phase).toBe('awaiting_gate');
    expect(blocked.agents['code-reviewer'].gate?.returns).toBe(1);
    expect(blocked.agents['code-reviewer'].gate?.max_returns).toBe(1);
    expect(blocked.agents['tech-design-reviewer'].status).toBe('passed');
    expect(blocked.agents.implementer.status).toBe('passed');
    expect(blocked.agents.implementer.round).toBe(3);
    const blockedLoop = blocked.loops.find((item) => item.segment === 'main')!;
    expect(blockedLoop.gate_returns).toEqual({
      'tech-design-reviewer': 1,
      'code-reviewer': 1,
    });
    expect(blockedLoop.gate_return_bonus).toEqual({});
    expect(blockedLoop.gate_consultations).toBe(8);

    // The a-priori independent return succeeded even though code-reviewer had
    // already used its quota before this agent returned its first time.
    const blockedEvents = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string; agentId?: string; data?: Record<string, unknown> }>;
    const techReturn = blockedEvents.find(
      (event) =>
        event.type === 'agent.gate.returned' && event.agentId === 'tech-design-reviewer',
    );
    expect(techReturn?.data).toMatchObject({
      requester: 'tech-design-reviewer',
      target: 'implementer',
      returns: 1,
      max_returns: 1,
    });

    // The owner detail shows the triggering agent's own per-agent quota.
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/agents/code-reviewer`,
    });
    const detail = detailRes.json() as {
      gate: {
        returns: number;
        maxReturns: number;
        snapshotReturns: number | null;
        snapshotMaxReturns: number | null;
      } | null;
      state: { revision: number };
    };
    expect(detail.gate).toMatchObject({
      returns: 1,
      maxReturns: 1,
      snapshotReturns: 1,
      snapshotMaxReturns: 1,
    });

    // Reopening grants one more return to code-reviewer only and finishes.
    const reopenRes = await action(
      app,
      projectId,
      'code-reviewer',
      'reopen-gate',
      detail.state.revision,
    );
    expect(reopenRes.statusCode).toBe(200);
    const finished = await waitFor(service, projectId, (s) => s.status === 'passed', 15000);
    const finalLoop = finished.loops.find((item) => item.segment === 'main')!;
    expect(finalLoop.gate_returns).toEqual({
      'tech-design-reviewer': 1,
      'code-reviewer': 1,
    });
    expect(finalLoop.gate_return_bonus).toEqual({ 'code-reviewer': 1 });
    expect(finalLoop.gate_consultations).toBe(9);
    const allEvents = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string; agentId?: string; data?: Record<string, unknown> }>;
    expect(
      allEvents.some(
        (event) =>
          event.type === 'agent.gate.requested' &&
          event.agentId === 'code-reviewer' &&
          event.data?.by === 'owner' &&
          event.data?.returns === 1 &&
          event.data?.max_returns === 2,
      ),
    ).toBe(true);
  });

  it('lets the owner accept a blocked gate and release downstream', async () => {
    const { projectId, harness } = await setupGateProject({
      id: 'gate-accept',
      agents: twoAgents,
      edges: twoEdges,
      maxReturns: 1,
      coordinatorOptions: {
        fake: {
          coordinatorDecisions: [
            { action: 'proceed', reason: 'Implementation complete.' },
            {
              action: 'retry',
              target_agent_id: 'implementer',
              reason: 'Fix I-1 in artifacts/code-review.md',
            },
            { action: 'proceed', reason: 'Implementation fixed.' },
            {
              action: 'retry',
              target_agent_id: 'implementer',
              reason: 'Still see I-1 in artifacts/code-review.md',
            },
          ],
        },
      },
    });
    const { app, service } = harness;
    await waitFor(
      service,
      projectId,
      (s) => s.agents.reviewer?.gate?.blocked_reason === 'max_returns_reached',
    );
    const detail = await getAgent(app, projectId, 'reviewer');
    const acceptRes = await action(app, projectId, 'reviewer', 'accept-gate', detail.state.revision);
    expect(acceptRes.statusCode).toBe(200);
    const snapshot = service.getProjectSnapshot(projectId);
    expect(snapshot.agents.reviewer.status).toBe('passed');
    expect(snapshot.agents.reviewer.gate).toBeUndefined();
    expect(snapshot.status).toBe('passed');
    const events = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string; agentId?: string; data?: Record<string, unknown> }>;
    expect(
      events.some(
        (event) =>
          event.type === 'agent.gate.proceeded' &&
          event.agentId === 'reviewer' &&
          event.data?.by === 'owner',
      ),
    ).toBe(true);
    expect(
      events.some(
        (event) =>
          event.type === 'agent.passed' &&
          event.agentId === 'reviewer' &&
          event.data?.by === 'owner' &&
          event.data?.gate === 'accept',
      ),
    ).toBe(true);
  });

  it('stops a blocked gate and protects the stopped node from the coordinator', async () => {
    const { projectId, harness } = await setupGateProject({
      id: 'gate-stop',
      agents: twoAgents,
      edges: twoEdges,
      maxReturns: 1,
      coordinatorOptions: {
        fake: {
          coordinatorDecisions: [
            { action: 'proceed', reason: 'Implementation complete.' },
            {
              action: 'retry',
              target_agent_id: 'implementer',
              reason: 'Fix I-1 in artifacts/code-review.md',
            },
            { action: 'proceed', reason: 'Implementation fixed.' },
            {
              action: 'retry',
              target_agent_id: 'implementer',
              reason: 'Still see I-1 in artifacts/code-review.md',
            },
            {
              action: 'retry',
              target_agent_id: 'implementer',
              reason: 'Try again after the owner stopped it.',
            },
          ],
        },
      },
    });
    const { app, service } = harness;
    await waitFor(
      service,
      projectId,
      (s) => s.agents.reviewer?.gate?.blocked_reason === 'max_returns_reached',
    );
    const detail = await getAgent(app, projectId, 'reviewer');
    const stopRes = await action(app, projectId, 'reviewer', 'stop-gate', detail.state.revision);
    expect(stopRes.statusCode).toBe(200);
    const stopped = service.getProjectSnapshot(projectId);
    expect(stopped.agents.reviewer.status).toBe('failed');
    expect(stopped.agents.reviewer.failure_reason).toBe('aborted_by_owner');
    expect(stopped.agents.reviewer.gate?.blocked_reason).toBe('owner_stopped');
    expect(stopped.status).toBe('failed');
    const locked = await waitFor(
      service,
      projectId,
      (s) =>
        s.agents.reviewer?.coordinator.calls === 1 &&
        s.agents.reviewer?.coordinator.last_error?.code ===
          'target_blocked_by_human_decision',
    );
    expect(locked.agents.reviewer.status).toBe('failed');
    expect(locked.agents.implementer.status).toBe('passed');
    const loop = locked.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({ reviewer: 1 });
  });

  it('blocks the gate as coordinator_unavailable when the coordinator attempt fails', async () => {
    const { projectId, harness } = await setupGateProject({
      id: 'gate-unavailable',
      agents: twoAgents,
      edges: twoEdges,
      maxReturns: 3,
      coordinatorOptions: { fake: { behavior: 'fail' } },
    });
    const { app, service } = harness;
    const blocked = await waitFor(
      service,
      projectId,
      (s) => s.agents.implementer?.gate?.blocked_reason === 'coordinator_unavailable',
    );
    expect(blocked.agents.implementer.status).toBe('running');
    expect(blocked.agents.implementer.phase).toBe('awaiting_gate');
    expect(blocked.inbox.items.some((item) => item.kind === 'gate_blocked')).toBe(true);
    const loop = blocked.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({});
    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=500`,
    });
    const events = eventsRes.json().events as Array<{ type: string; data?: Record<string, unknown> }>;
    expect(
      events.some(
        (event) =>
          event.type === 'agent.gate.blocked' &&
          event.data?.blocked_reason === 'coordinator_unavailable',
      ),
    ).toBe(true);
    const starts = events.filter((event) => event.type === 'coordinator.started').length;
    await new Promise((resolve) => setTimeout(resolve, 250));
    const later = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string }>;
    expect(later.filter((event) => event.type === 'coordinator.started').length).toBe(starts);
  });

  it('runs a gate-disabled workflow without gate events (AC-6.3)', async () => {
    const { app, service } = await setup((config) => {
      config.agentProfiles['gate-coord'] = {
        runtime: 'fake',
        options: { fake: { coordinatorDecision: { action: 'noop', reason: 'unused' } } },
      };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'gate-disabled',
      name: 'Gate Disabled',
      revision: 1,
      agents: twoAgents,
      edges: twoEdges,
      coordinator: {
        agent: 'gate-coord',
        prompt: 'Diagnose failures.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Gate Disabled Project', workflowId: 'gate-disabled' },
    });
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    expect(created.workflow.coordinators[0]?.gate).toBeUndefined();
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    const passed = await waitFor(service, projectId, (s) => s.status === 'passed');
    expect(passed.agents.reviewer.round).toBe(1);
    const loop = passed.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({});
    expect(loop.gate_consultations).toBe(0);
    const events = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string }>;
    expect(events.some((event) => event.type.startsWith('agent.gate.'))).toBe(false);
    expect(events.some((event) => event.type.startsWith('coordinator.'))).toBe(false);
    const implContent = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/implementation.md`,
    });
    expect(implContent.json().content).not.toContain('## Completion statement');
  });
});

describe('coordinator gate resilience', () => {
  const gateAgents = [
    {
      id: 'implementer',
      title: 'Implementer',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [{ path: 'artifacts/implementation.md' }],
      ai: {
        agent: 'product-writer',
        prompt: 'Implement the change and write artifacts/implementation.md.',
      },
    },
    {
      id: 'reviewer',
      title: 'Reviewer',
      pass_method: 'ai_ready',
      inputs: [{ path: 'artifacts/implementation.md', required: false }],
      outputs: [{ path: 'artifacts/code-review.md' }],
      ai: {
        agent: 'product-writer',
        prompt: 'Review the implementation and write artifacts/code-review.md.',
      },
    },
  ];

  async function startGateProject(
    coordOptions: Record<string, unknown>,
    projectName: string,
  ): Promise<{ harness: Harness; projectId: string }> {
    const harness = await setup((config) => {
      config.agentProfiles['gate-coord'] = { runtime: 'fake', options: coordOptions };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'gate-resilience',
      name: 'Gate Resilience',
      revision: 1,
      agents: gateAgents,
      edges: [{ from: 'implementer', to: 'reviewer' }],
      coordinator: {
        agent: 'gate-coord',
        prompt: 'Gate coordinator.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
        gate: { enabled: true, max_returns: 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(harness.app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await harness.app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: projectName, workflowId: 'gate-resilience' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    const startRes = await harness.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    return { harness, projectId };
  }

  it('blocks as coordinator_no_decision and does not re-ask automatically', async () => {
    const { harness, projectId } = await startGateProject(
      { fake: { omitCoordinatorDecision: true } },
      'Gate No Decision Project',
    );
    const { app, service } = harness;
    const blocked = await waitFor(
      service,
      projectId,
      (s) => s.agents.implementer?.gate?.blocked_reason === 'coordinator_no_decision',
    );
    expect(blocked.agents.implementer.status).toBe('running');
    expect(blocked.agents.implementer.phase).toBe('awaiting_gate');
    expect(blocked.status).toBe('running');
    expect(blocked.inbox.items.some((item) => item.kind === 'gate_blocked')).toBe(true);
    const loop = blocked.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({});
    expect(loop.gate_consultations).toBe(1);
    const eventsBefore = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string }>;
    const starts = eventsBefore.filter((event) => event.type === 'coordinator.started')
      .length;
    expect(starts).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const eventsLater = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string }>;
    expect(
      eventsLater.filter((event) => event.type === 'coordinator.started').length,
    ).toBe(1);
  });

  it('re-queues the gate consultation after a project pause and resume', async () => {
    const { harness, projectId } = await startGateProject(
      {
        fakeDelayMs: 400,
        fake: {
          coordinatorDecisions: [{ action: 'proceed', reason: 'Gate passed.' }],
        },
      },
      'Gate Pause Resume Project',
    );
    const { app, service } = harness;
    const inFlight = await waitFor(
      service,
      projectId,
      (s) =>
        s.agents.implementer?.phase === 'awaiting_gate' &&
        s.agents.implementer?.coordinator.active_attempt_id != null,
    );
    const inFlightDetail = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/agents/implementer`,
    });
    const detail = inFlightDetail.json() as {
      state: { revision: number };
      availableActions: string[];
    };
    expect(detail.availableActions).not.toContain('accept-gate');
    const earlyAccept = await action(
      app,
      projectId,
      'implementer',
      'accept-gate',
      detail.state.revision,
    );
    expect(earlyAccept.statusCode).toBe(409);
    const pauseRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/pause`,
      headers: header(inFlight.project.revision),
      payload: {},
    });
    expect(pauseRes.statusCode).toBe(200);
    const paused = service.getProjectSnapshot(projectId);
    expect(paused.agents.implementer.status).toBe('paused');
    expect(paused.agents.implementer.paused?.phase).toBe('awaiting_gate');

    const resumeRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/resume`,
      headers: header(paused.project.revision),
      payload: {},
    });
    expect(resumeRes.statusCode).toBe(200);
    const finished = await waitFor(service, projectId, (s) => s.status === 'passed', 15000);
    const events = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string; agentId?: string; data?: Record<string, unknown> }>;
    expect(
      events.some(
        (event) =>
          event.type === 'agent.gate.requested' &&
          event.agentId === 'implementer' &&
          event.data?.by === 'resume',
      ),
    ).toBe(true);
    expect(
      events.filter(
        (event) => event.type === 'coordinator.started' && event.agentId === 'implementer',
      ).length,
    ).toBeGreaterThanOrEqual(2);
    const loop = finished.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({});
  });
});

describe('coordinator gate decision edge cases', () => {
  async function startEdgeProject(
    coordOptions: Record<string, unknown>,
    projectName: string,
  ): Promise<{ harness: Harness; projectId: string }> {
    const harness = await setup((config) => {
      config.agentProfiles['gate-coord'] = { runtime: 'fake', options: coordOptions };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'gate-edge',
      name: 'Gate Edge',
      revision: 1,
      agents: [
        {
          id: 'implementer',
          title: 'Implementer',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/implementation.md' }],
          ai: {
            agent: 'product-writer',
            prompt: 'Implement the change and write artifacts/implementation.md.',
          },
        },
        {
          id: 'reviewer',
          title: 'Reviewer',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/code-review.md' }],
          ai: {
            agent: 'product-writer',
            prompt: 'Review the implementation and write artifacts/code-review.md.',
          },
        },
      ],
      edges: [{ from: 'implementer', to: 'reviewer' }],
      coordinator: {
        agent: 'gate-coord',
        prompt: 'Gate coordinator.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
        gate: { enabled: true, max_returns: 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(harness.app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await harness.app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: projectName, workflowId: 'gate-edge' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    const startRes = await harness.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    return { harness, projectId };
  }

  it('stops at a coordinator noop without resetting any node', async () => {
    const { harness, projectId } = await startEdgeProject(
      { fake: { coordinatorDecision: { action: 'noop', reason: 'Need owner input.' } } },
      'Gate Noop Project',
    );
    const { app, service } = harness;
    const blocked = await waitFor(
      service,
      projectId,
      (s) => s.agents.implementer?.gate?.blocked_reason === 'coordinator_noop',
    );
    expect(blocked.agents.implementer.status).toBe('running');
    expect(blocked.agents.implementer.phase).toBe('awaiting_gate');
    expect(blocked.agents.implementer.round).toBe(1);
    expect(blocked.agents.reviewer.status).toBe('not_run');
    expect(blocked.inbox.items.some((item) => item.kind === 'gate_blocked')).toBe(true);
    const loop = blocked.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({});
    expect(loop.gate_consultations).toBe(1);
    const events = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string; data?: Record<string, unknown> }>;
    expect(
      events.some(
        (event) =>
          event.type === 'coordinator.decided' &&
          event.data?.action === 'noop' &&
          event.data?.trigger === 'gate',
      ),
    ).toBe(true);
  });

  it('rejects a retry that targets the asking node itself as invalid_target', async () => {
    const { harness, projectId } = await startEdgeProject(
      {
        fake: {
          coordinatorDecision: {
            action: 'retry',
            target_agent_id: 'implementer',
            reason: 'Retry the asking node.',
          },
        },
      },
      'Gate Invalid Target Project',
    );
    const { app, service } = harness;
    const blocked = await waitFor(
      service,
      projectId,
      (s) => s.agents.implementer?.gate?.blocked_reason === 'invalid_target',
    );
    expect(blocked.agents.implementer.status).toBe('running');
    expect(blocked.agents.implementer.phase).toBe('awaiting_gate');
    expect(blocked.agents.implementer.round).toBe(1);
    expect(blocked.agents.implementer.coordinator.last_error?.code).toBe(
      'target_not_retryable',
    );
    const loop = blocked.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({});
    const events = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string; data?: Record<string, unknown> }>;
    expect(
      events.some(
        (event) =>
          event.type === 'agent.gate.blocked' &&
          event.data?.blocked_reason === 'invalid_target',
      ),
    ).toBe(true);
    expect(events.some((event) => event.type === 'agent.gate.returned')).toBe(false);
  });
});

describe('coordinator gate boundaries', () => {
  it('keeps human review, missing outputs and failures off the gate (AC-2.4 / AC-2.5 / AC-2.6)', async () => {
    const { app, service } = await setup((config) => {
      config.agentProfiles['gate-coord'] = {
        runtime: 'fake',
        options: {
          fake: { coordinatorDecision: { action: 'noop', reason: 'Leave it to the owner.' } },
        },
      };
      config.agentProfiles['broken-writer'] = {
        runtime: 'fake',
        options: { fake: { behavior: 'fail' } },
      };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'gate-boundaries',
      name: 'Gate Boundaries',
      revision: 1,
      agents: [
        {
          id: 'human-review',
          title: 'Human review',
          pass_method: 'review',
          inputs: [],
          outputs: [],
          ai: { agent: 'product-writer', prompt: 'Review the work and write artifacts/review.md.' },
        },
        {
          id: 'missing-output',
          title: 'Missing output',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/expected.md' }],
          ai: { agent: 'product-writer', prompt: 'Write the result to artifacts/actual.md.' },
        },
        {
          id: 'failing-node',
          title: 'Failing node',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [],
          ai: { agent: 'broken-writer', prompt: 'This attempt always fails.' },
        },
      ],
      edges: [],
      coordinator: {
        agent: 'gate-coord',
        prompt: 'Gate coordinator: decide whether the completed agent may continue.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
        gate: { enabled: true, max_returns: 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Gate Boundaries Project', workflowId: 'gate-boundaries' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);

    const settled = await waitFor(
      service,
      projectId,
      (s) =>
        s.agents['human-review']?.phase === 'awaiting_review' &&
        s.agents['missing-output']?.status === 'failed' &&
        s.agents['missing-output']?.failure_reason === 'missing_outputs' &&
        s.agents['failing-node']?.status === 'failed' &&
        // Both failures go through the failure-path coordinator, never the gate.
        s.agents['missing-output']?.coordinator.last_decision?.action === 'noop' &&
        s.agents['failing-node']?.coordinator.last_decision?.action === 'noop',
    );
    expect(settled.agents['human-review'].status).toBe('running');
    expect(settled.agents['human-review'].gate).toBeUndefined();
    expect(settled.agents['missing-output'].gate).toBeUndefined();
    expect(settled.agents['failing-node'].gate).toBeUndefined();

    const detail = await getAgent(app, projectId, 'human-review');
    const approveRes = await action(
      app,
      projectId,
      'human-review',
      'approve',
      detail.state.revision,
    );
    expect(approveRes.statusCode).toBe(200);
    const final = service.getProjectSnapshot(projectId);
    expect(final.agents['human-review'].status).toBe('passed');
    expect(final.agents['human-review'].gate).toBeUndefined();

    const events = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string; agentId?: string; data?: Record<string, unknown> }>;
    expect(events.some((event) => event.type.startsWith('agent.gate.'))).toBe(false);
    expect(
      events.some(
        (event) => event.type === 'coordinator.started' && event.data?.trigger === 'gate',
      ),
    ).toBe(false);
    expect(
      events.find((event) => event.type === 'agent.passed' && event.agentId === 'human-review')
        ?.data?.by,
    ).toBe('owner');
    const loop = final.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({});
    expect(loop.gate_consultations).toBe(0);
  });

  it('treats proceed as an invalid decision in the failure context (AC-3.6)', async () => {
    const { app, service } = await setup((config) => {
      config.agentProfiles['gate-coord'] = {
        runtime: 'fake',
        options: {
          fake: { coordinatorDecision: { action: 'proceed', reason: 'Wrong context.' } },
        },
      };
      config.agentProfiles['broken-writer'] = {
        runtime: 'fake',
        options: { fake: { behavior: 'fail' } },
      };
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'gate-failure-context',
      name: 'Gate Failure Context',
      revision: 1,
      agents: [
        {
          id: 'failing-node',
          title: 'Failing node',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [],
          ai: { agent: 'broken-writer', prompt: 'This attempt always fails.' },
        },
      ],
      edges: [],
      coordinator: {
        agent: 'gate-coord',
        prompt: 'Diagnose the failed agent.',
        timeout_seconds: 30,
        budget: { max_calls: 3 },
      },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Gate Failure Context Project', workflowId: 'gate-failure-context' },
    });
    expect(createdRes.statusCode).toBe(200);
    const created = createdRes.json() as ProjectSnapshot;
    const projectId = created.project.id;
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(created.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);

    const settled = await waitFor(
      service,
      projectId,
      (s) => s.agents['failing-node']?.coordinator.last_error?.code === 'invalid_decision',
    );
    expect(settled.agents['failing-node'].status).toBe('failed');
    expect(settled.agents['failing-node'].round).toBe(1);
    expect(settled.agents['failing-node'].gate).toBeUndefined();
    const events = (
      await app.inject({
        method: 'GET',
        url: `/api/projects/${projectId}/events?after=0&limit=500`,
      })
    ).json().events as Array<{ type: string; data?: Record<string, unknown> }>;
    expect(
      events.some(
        (event) => event.type === 'coordinator.failed' && event.data?.code === 'invalid_decision',
      ),
    ).toBe(true);
    expect(events.some((event) => event.type.startsWith('agent.gate.'))).toBe(false);
    const loop = settled.loops.find((item) => item.segment === 'main')!;
    expect(loop.gate_returns).toEqual({});
    expect(loop.gate_consultations).toBe(0);
  });

  it('stops a gate left waiting across a service restart and waits for the owner', async () => {
    const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-gate-restart-'));
    let first: ProductService | undefined;
    let second: ProductService | undefined;
    try {
      const config = await loadAppConfig(appDataDir);
      config.agentProfiles['gate-coord'] = { runtime: 'fake', options: {} };
      first = (
        await createService({
          appDataDir,
          config,
          hub: new SseHub(),
          toolApiBase: 'http://127.0.0.1:1',
          deferScheduling: true,
        })
      ).service;
      await first.createAgent({
        schema: 'agent/v1',
        id: 'worker',
        name: 'Worker',
        revision: 1,
        pass_method: 'ai_ready',
        inputs: [],
        outputs: [],
        ai: { agent: 'product-writer', prompt: 'Do the work and write artifacts/work.md.' },
      });
      await first.createWorkflow({
        schema: 'workflow-definition/v2',
        id: 'gate-restart',
        name: 'Gate Restart',
        revision: 1,
        agents: ['worker'],
        edges: [],
        coordinator: {
          agent: 'gate-coord',
          prompt: 'Gate coordinator.',
          timeout_seconds: 30,
          budget: { max_calls: 3 },
          gate: { enabled: true, max_returns: 3 },
        },
      });
      const created = await first.createProject({
        name: 'Gate Restart Project',
        workflowId: 'gate-restart',
      });
      const projectPath = (await first.listProjects()).find(
        (project) => project.id === created.project.id,
      )!.path;
      const agent = created.agents.worker;
      // A node left in awaiting_gate with no coordinator attempt and no blocked
      // reason is exactly what a restart in the middle of a consultation leaves.
      await writeFile(
        path.join(projectPath, 'progress', 'agents', 'worker', 'agent.yaml'),
        toYaml({
          ...agent,
          status: 'running',
          round: 1,
          phase: 'awaiting_gate',
          revision: agent.revision + 1,
          gate: {
            role: null,
            peer_agent_id: null,
            returns: 1,
            max_returns: 3,
            blocked_reason: null,
          },
          updated_at: new Date().toISOString(),
        }),
        'utf8',
      );
      await first.shutdown();
      first = undefined;

      const secondConfig = await loadAppConfig(appDataDir);
      secondConfig.agentProfiles['gate-coord'] = { runtime: 'fake', options: {} };
      second = (
        await createService({
          appDataDir,
          config: secondConfig,
          hub: new SseHub(),
          toolApiBase: 'http://127.0.0.1:1',
          deferScheduling: true,
        })
      ).service;
      const recovered = second.getProjectSnapshot(created.project.id);
      expect(recovered.agents.worker.status).toBe('running');
      expect(recovered.agents.worker.phase).toBe('awaiting_gate');
      expect(recovered.agents.worker.gate?.blocked_reason).toBe('coordinator_unavailable');
      expect(recovered.agents.worker.gate?.returns).toBe(1);
      expect(recovered.inbox.items.some((item) => item.kind === 'gate_blocked')).toBe(true);
      const events = await second.getEvents(created.project.id, 0, 200);
      expect(events.find((event) => event.type === 'agent.gate.blocked')?.data).toMatchObject({
        blocked_reason: 'coordinator_unavailable',
        detail: 'coordinator_lost_on_restart',
      });
      expect(events.some((event) => event.type === 'coordinator.started')).toBe(false);
    } finally {
      await second?.shutdown().catch(() => undefined);
      await first?.shutdown().catch(() => undefined);
      await rm(appDataDir, { recursive: true, force: true });
    }
  });
});
