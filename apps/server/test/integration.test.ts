import { mkdtemp, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { ENV_SECRET_MASK, type AgentSettings, type ReworkImpact } from '@brook/contracts';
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

interface Harness {
  app: FastifyInstance;
  service: ProductService;
  appDataDir: string;
  hub: SseHub;
  close: () => Promise<void>;
}

const harnesses: Harness[] = [];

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
 * Materialize their inline nodes in the node library, then create a v2
 * workflow that references them.
 */
async function createWorkflowFromLegacy(
  app: FastifyInstance,
  definition: {
    schema?: string;
    nodes?: Array<Record<string, any>>;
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
  const nodes = definition.nodes ?? [];
  for (const node of nodes) {
    await ensureTestNode(app, node);
  }
  const { nodes: _nodes, ...rest } = definition;
  const v2 = {
    ...rest,
    schema: 'workflow-definition/v2',
    nodes: nodes.map((node) => node.id),
  };
  return app.inject({
    method: 'POST',
    url: '/api/workflows',
    payload: { workflow: v2 },
  });
}

async function ensureTestNode(
  app: FastifyInstance,
  node: Record<string, any>,
): Promise<void> {
  const nd: Record<string, unknown> = {
    schema: 'node/v1',
    id: node.id,
    name: node.title ?? node.name ?? node.id,
    revision: 1,
    ...(node.description ? { description: node.description } : {}),
    pass_method: node.pass_method,
    inputs: node.inputs ?? [],
    outputs: node.outputs ?? [],
    ...(node.ai ? { ai: { ...node.ai, skills: node.ai.skills ?? [] } } : {}),
    ...(node.script ? { script: node.script } : {}),
    ...(node.push ? { push: node.push } : {}),
    ...(node.pull ? { pull: node.pull } : {}),
    ...(node.max_rounds !== undefined ? { max_rounds: node.max_rounds } : {}),
    ...(node.worker ? { worker: node.worker } : {}),
  };
  const existing = await app.inject({
    method: 'GET',
    url: `/api/nodes/${encodeURIComponent(String(node.id))}`,
  });
  if (existing.statusCode === 200) return;
  const createdNode = await app.inject({
    method: 'POST',
    url: '/api/nodes',
    payload: { node: nd },
  });
  if (createdNode.statusCode !== 200) {
    throw new Error(
      `failed to materialize test node ${String(node.id)}: ${createdNode.statusCode} ${createdNode.body}`,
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

async function getNode(app: FastifyInstance, projectId: string, nodeId: string) {
  const res = await app.inject({
    method: 'GET',
    url: `/api/projects/${projectId}/nodes/${nodeId}`,
  });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    state: { revision: number; status: string; round: number; phase: string | null };
  };
}

async function action(
  app: FastifyInstance,
  projectId: string,
  nodeId: string,
  actionName: string,
  revision: number,
  payload: Record<string, unknown> = {},
) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/nodes/${nodeId}/${actionName}`,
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
    `timed out waiting for state; nodes=${JSON.stringify(
      Object.values(snapshot.nodes).map((n) => ({
        id: n.node_id,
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
  let detail = await getNode(app, projectId, 'requirement-intake');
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
  it('runs the full flow including request changes and records', async () => {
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
    let intake = await getNode(app, projectId, 'requirement-intake');
    expect(intake.state.phase).toBe('human_work');
    let res = await action(app, projectId, 'requirement-intake', 'submit', intake.state.revision);
    expect(res.statusCode).toBe(200);

    // AI drafts the PRD automatically after the intake is submitted.
    await waitFor(service, projectId, (s) => s.nodes['prd-draft']?.status === 'passed');
    await waitFor(
      service,
      projectId,
      (s) =>
        s.nodes['prd-review']?.status === 'running' &&
        s.nodes['prd-review']?.phase === 'awaiting_review',
    );

    let review = await getNode(app, projectId, 'prd-review');
    res = await action(app, projectId, 'prd-review', 'approve', review.state.revision, {
      comment: 'PRD looks good.',
    });
    expect(res.statusCode).toBe(200);

    await waitFor(service, projectId, (s) => s.nodes['technical-design']?.status === 'passed');
    await waitFor(
      service,
      projectId,
      (s) =>
        s.nodes['technical-review']?.status === 'running' &&
        s.nodes['technical-review']?.phase === 'awaiting_review',
    );

    // Request changes on Technical Review sends the flow back to Technical Design.
    let techReview = await getNode(app, projectId, 'technical-review');
    res = await action(
      app,
      projectId,
      'technical-review',
      'request-changes',
      techReview.state.revision,
      { comment: 'Make the metrics section measurable.' },
    );
    expect(res.statusCode).toBe(200);

    await waitFor(
      service,
      projectId,
      (s) =>
        s.nodes['technical-design']?.status === 'passed' &&
        s.nodes['technical-design']?.round === 2 &&
        s.nodes['technical-review']?.round === 2 &&
        s.nodes['technical-review']?.phase === 'awaiting_review',
    );
    const designContent = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/technical-design.md`,
    });
    expect(designContent.statusCode).toBe(200);
    expect(designContent.json().content).toContain('Make the metrics section measurable.');
    const recordDuringChanges = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=records/technical-review.md`,
    });
    expect(recordDuringChanges.json().content).toContain('Changes requested');
    expect(recordDuringChanges.json().content).toContain('Make the metrics section measurable.');

    techReview = await getNode(app, projectId, 'technical-review');
    res = await action(app, projectId, 'technical-review', 'approve', techReview.state.revision, {});
    expect(res.statusCode).toBe(200);
    await waitFor(
      service,
      projectId,
      (s) =>
        s.nodes['final-approval']?.status === 'running' &&
        s.nodes['final-approval']?.phase === 'awaiting_review',
    );
    const finalApproval = await getNode(app, projectId, 'final-approval');
    res = await action(app, projectId, 'final-approval', 'approve', finalApproval.state.revision, {});
    expect(res.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.status === 'passed');

    const snapshot = service.getProjectSnapshot(projectId);
    expect(Object.values(snapshot.nodes).every((n) => n.status === 'passed')).toBe(true);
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
    expect(types).toContain('node.ai.attempt_started');
    expect(types).toContain('node.outputs_committed');
    expect(types).toContain('review.changes_requested');
    expect(types).toContain('change_request.created');
    expect(types).toContain('change_request.resolved');
    expect(types).toContain('review.approved');
    expect(types).toContain('node.passed');

    // AI sessions/runtime state stays inside the project, under progress/runtime.
    const runtimeExists = await readdir(path.join(appDataDir, 'projects', projectId, 'progress', 'runtime'));
    expect(runtimeExists).toContain('attempts');

    // Reopen cascade with impact confirmation and stale-token protection.
    let draft = await getNode(app, projectId, 'prd-draft');
    const impactRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/nodes/prd-draft/reopen-impact`,
    });
    expect(impactRes.statusCode).toBe(200);
    const impact = impactRes.json() as { impactToken: string; affected: Array<{ nodeId: string }> };
    expect(impact.affected.map((plan) => plan.nodeId)).toEqual([
      'prd-draft',
      'prd-review',
      'technical-design',
      'technical-review',
      'final-approval',
    ]);
    // A comment changes the project revision, so the old impact token must be rejected.
    const commentRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/nodes/prd-draft/comments`,
      payload: { body: 'Stale-token check.' },
    });
    expect(commentRes.statusCode).toBe(200);
    const staleReopen = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/nodes/prd-draft/reopen`,
      headers: header(draft.state.revision),
      payload: { impactToken: impact.impactToken },
    });
    expect(staleReopen.statusCode).toBe(409);
    const freshImpactRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/nodes/prd-draft/reopen-impact`,
    });
    const freshImpact = freshImpactRes.json() as { impactToken: string };
    const reopenRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/nodes/prd-draft/reopen`,
      headers: header(draft.state.revision),
      payload: { impactToken: freshImpact.impactToken },
    });
    expect(reopenRes.statusCode).toBe(200);
    await waitFor(
      service,
      projectId,
      (s) =>
        s.nodes['prd-draft']?.round === 2 &&
        s.nodes['prd-draft']?.status === 'passed' &&
        s.nodes['prd-review']?.round === 2 &&
        s.nodes['prd-review']?.phase === 'awaiting_review',
    );
    const reopened = service.getProjectSnapshot(projectId);
    expect(reopened.nodes['technical-design'].round).toBe(3);
    expect(reopened.nodes['technical-design'].phase).toBe('changes_requested');
    expect(reopened.nodes['technical-review'].round).toBe(3);
    expect(reopened.nodes['final-approval'].round).toBe(2);
    expect(reopened.status).toBe('running');
  });

  it('times out an AI attempt and fails with ai_retries_exhausted after retries', async () => {
    const { app, service } = await setup((config) => {
      const profile = config.agentProfiles['product-writer'];
      if (profile) profile.options.fakeDelayMs = 3000;
    });
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'timeout-smoke',
      name: 'Timeout Smoke',
      revision: 1,
      initial_inputs: [{ path: 'inputs/source.md', content: '# Source\nInitial input.' }],
      defaults: { max_rounds: 2, ai_retries: 0, ai_timeout_seconds: 1 },
      nodes: [
        {
          id: 'smoke',
          title: 'Smoke',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/smoke.md', required: true }],
          ai: {
            agent: 'product-writer',
            prompt: 'Write artifacts/smoke.md.',
            retries: 0,
            timeout_seconds: 1,
          },
        },
      ],
      edges: [],
      rework: {},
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
      (s) => s.nodes.smoke?.status === 'failed',
      15000,
    );
    expect(failed.nodes.smoke.failure_reason).toBe('ai_retries_exhausted');
    expect(failed.nodes.smoke.round).toBe(1);
    expect(failed.nodes.smoke.ai.attempt).toBe(1);
    expect(failed.status).toBe('failed');
    const events = await app.inject({
      method: 'GET',
      url: `/api/projects/${snapshot.project.id}/events?after=0&limit=200`,
    });
    const types = events.json().events as Array<{ type: string; data?: Record<string, unknown> }>;
    expect(
      types.some(
        (event) =>
          event.type === 'node.ai.attempt_finished' &&
          event.data?.status === 'failed' &&
          event.data?.code === 'timeout',
      ),
    ).toBe(true);
  });

  it('rejects and retries a review node without advancing downstream', async () => {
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
    const intake = await getNode(app, projectId, 'requirement-intake');
    await action(app, projectId, 'requirement-intake', 'submit', intake.state.revision);
    await waitFor(service, projectId, (s) => s.nodes['prd-review']?.phase === 'awaiting_review');

    let review = await getNode(app, projectId, 'prd-review');
    let res = await action(app, projectId, 'prd-review', 'reject', review.state.revision, {
      comment: 'Not acceptable.',
    });
    expect(res.statusCode).toBe(200);
    let snapshot = service.getProjectSnapshot(projectId);
    expect(snapshot.nodes['prd-review'].status).toBe('failed');
    expect(snapshot.nodes['prd-review'].failure_reason).toBe('rejected');
    expect(snapshot.nodes['technical-design'].status).toBe('not_run');
    expect(snapshot.status).toBe('failed');
    expect(snapshot.inbox.items.some((i) => i.kind === 'node_failed')).toBe(true);

    review = await getNode(app, projectId, 'prd-review');
    res = await action(app, projectId, 'prd-review', 'retry', review.state.revision);
    expect(res.statusCode).toBe(200);
    snapshot = service.getProjectSnapshot(projectId);
    expect(snapshot.nodes['prd-review'].status).toBe('running');
    expect(snapshot.nodes['prd-review'].round).toBe(2);
    expect(snapshot.nodes['prd-review'].phase).toBe('awaiting_review');
    expect(snapshot.nodes['prd-review'].failure_reason).toBeNull();
    expect(snapshot.nodes['technical-design'].status).toBe('not_run');
  });

  it('locks artifact edits while AI is drafting and accepts direct input uploads', async () => {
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
    const intake = await getNode(app, projectId, 'requirement-intake');
    await action(app, projectId, 'requirement-intake', 'submit', intake.state.revision);
    const drafting = await waitFor(service, projectId, (s) => s.nodes['prd-draft']?.phase === 'ai_drafting');
    expect(drafting.nodes['prd-draft'].status).toBe('running');

    const locked = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/files/content`,
      payload: { path: 'artifacts/prd.md', content: 'manual edit during drafting' },
    });
    expect(locked.statusCode).toBe(409);
    // Inputs remain editable while AI runs; the current attempt uses its snapshot.
    const input = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/files/content`,
      payload: { path: 'inputs/requirement-notes.md', content: '# Requirements v2' },
    });
    expect(input.statusCode).toBe(200);

    await waitFor(service, projectId, (s) => s.nodes['prd-draft']?.status === 'passed');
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

  it('manages nodes and assembles them into a workflow', async () => {
    const { app } = await setup();
    const builtins = await app.inject({ method: 'GET', url: '/api/nodes' });
    expect(builtins.statusCode).toBe(200);
    expect(builtins.json().nodes.map((node: { id: string }) => node.id)).toEqual(
      expect.arrayContaining(['owner-submit', 'ai-draft', 'review']),
    );

    const create = await app.inject({
      method: 'POST',
      url: '/api/nodes',
      payload: {
        node: {
          schema: 'node/v1',
          id: 'analysis-draft',
          name: 'Analysis Draft',
          revision: 1,
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/analysis.md', required: true }],
          ai: { agent: 'engineering', prompt: 'Write the analysis.' },
        },
      },
    });
    expect(create.statusCode).toBe(200);
    expect(create.json().id).toBe('analysis-draft');

    const nodes = await app.inject({ method: 'GET', url: '/api/nodes' });
    const summary = nodes.json().nodes.find((node: { id: string }) => node.id === 'analysis-draft');
    expect(summary.defaultAgent).toBe('engineering');
    expect(summary.inputs).toEqual([]);
    expect(summary.outputs).toEqual([{ path: 'artifacts/analysis.md', required: true }]);

    const updated = await app.inject({
      method: 'PUT',
      url: '/api/nodes/analysis-draft',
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
      url: '/api/nodes/analysis-draft',
      headers: header(1),
      payload: { ...updated.json(), description: 'stale' },
    });
    expect(stale.statusCode).toBe(409);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/nodes/validate',
      payload: {
        node: {
          schema: 'node/v1',
          id: 'bad-node',
          name: 'Bad',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [],
        },
      },
    });
    expect(invalid.json().valid).toBe(false);

    const assembled = await createWorkflowFromLegacy(app, {
          schema: 'workflow-definition/v1',
          id: 'node-assembled',
          name: 'Node Assembled',
          revision: 1,
          initial_inputs: [{ path: 'inputs/source.md', content: '# Source\nInitial input.' }],
          nodes: [
            {
              id: 'analysis-draft',
              title: 'Analysis Draft',
              pass_method: 'ai_ready',
              inputs: [],
              outputs: [{ path: 'artifacts/analysis.md', required: true }],
              ai: { agent: 'product-writer', prompt: 'Write the analysis.' },
              node_ref: { id: 'analysis-draft', name: 'Analysis Draft', revision: 2 },
            },
            {
              id: 'review',
              title: 'Review',
              pass_method: 'review',
              inputs: [{ path: 'artifacts/analysis.md', required: true }],
              outputs: [],
              node_ref: { id: 'review', name: 'Review', revision: 1 },
            },
          ],
          edges: [{ from: 'analysis-draft', to: 'review' }],
          rework: { review: 'analysis-draft' },
    });
    expect(assembled.statusCode).toBe(200);
    const assembledDetail = (
      await app.inject({ method: 'GET', url: '/api/workflows/node-assembled' })
    ).json();
    expect(assembledDetail.workflow.nodes[0]).toBe('analysis-draft');
    expect(assembledDetail.nodes[0].ai.agent).toBe('product-writer');
  });

  it('validates workflows and enforces optimistic concurrency', async () => {
    const { app } = await setup();
    const workflows = await app.inject({ method: 'GET', url: '/api/workflows' });
    expect(workflows.json().workflows.map((t: { id: string }) => t.id)).toContain(
      'requirements-development',
    );
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/nodes/validate',
      payload: {
        node: {
          schema: 'node/v1',
          id: 'invalid-node',
          name: 'Invalid Node',
          revision: 1,
          pass_method: 'ai_ready',
          inputs: [{ path: 'inputs/a.md', required: true, rework_carry: true }],
          outputs: [],
        },
      },
    });
    expect(invalid.json().valid).toBe(false);
    const codes = invalid
      .json()
      .errors.map((e: { code: string }) => e.code);
    expect(codes).toContain('ai_ready_without_ai');
    expect(codes).toContain('rework_carry_on_input');
    expect(codes).not.toContain('no_initial_inputs');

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

  it('allows zero or more initial inputs and copies them into new projects', async () => {
    const { app } = await setup();
    await ensureTestNode(app, {
      id: 'stage',
      title: 'Stage',
      pass_method: 'owner_submit',
      inputs: [],
      outputs: [],
    });
    const missing = await app.inject({
      method: 'POST',
      url: '/api/workflows/validate',
      payload: {
        schema: 'workflow-definition/v2',
        id: 'missing-initial-inputs',
        name: 'Missing Initial Inputs',
        revision: 1,
        nodes: ['stage'],
        edges: [],
        rework: {},
      },
    });
    expect(missing.json().valid).toBe(true);

    const badPaths = await app.inject({
      method: 'POST',
      url: '/api/workflows/validate',
      payload: {
        schema: 'workflow-definition/v2',
        id: 'bad-initial-inputs',
        name: 'Bad Initial Inputs',
        revision: 1,
        initial_inputs: [
          { path: '../notes.md', content: 'escapes the workspace' },
          { path: 'inputs/notes.md', content: '# Notes' },
          { path: 'inputs/notes.md', content: '# Notes again' },
          { path: 'inputs/empty.md', content: '' },
        ],
        nodes: ['stage'],
        edges: [],
        rework: {},
      },
    });
    expect(badPaths.json().valid).toBe(false);
    const badCodes = badPaths.json().errors.map((e: { code: string }) => e.code);
    expect(badCodes).toContain('invalid_initial_input_path');
    expect(badCodes).toContain('duplicate_initial_input');
    expect(badCodes).toContain('initial_input_empty');

    const binary = Buffer.from([0, 1, 2, 255]).toString('base64');
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'initial-inputs',
      name: 'Initial Inputs',
      revision: 1,
      initial_inputs: [
        {
          path: 'inputs/notes.md',
          description: 'Starting notes',
          content: '# Notes\nStart here.',
        },
        {
          path: 'inputs/context/data.bin',
          content: binary,
          encoding: 'base64',
        },
      ],
      nodes: [
        {
          id: 'stage',
          title: 'Stage',
          pass_method: 'owner_submit',
          inputs: [{ path: 'inputs/notes.md', required: true }],
          outputs: [],
        },
      ],
      edges: [],
      rework: {},
    };
    const createdWorkflow = await createWorkflowFromLegacy(app, workflow);
    expect(createdWorkflow.statusCode).toBe(200);
    const createdProject = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Initial Inputs Project', workflowId: 'initial-inputs' },
    });
    expect(createdProject.statusCode).toBe(200);
    const projectId = createdProject.json().project.id as string;

    const notes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=inputs/notes.md`,
    });
    expect(notes.statusCode).toBe(200);
    expect(notes.json().content).toBe('# Notes\nStart here.');
    const binaryFile = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=inputs/context/data.bin`,
    });
    expect(binaryFile.statusCode).toBe(200);
    expect(binaryFile.json().binary).toBe(true);
    expect(binaryFile.json().bytes).toBe(4);

    const events = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/events?after=0&limit=10`,
    });
    expect(events.json().events[0].data.initialInputs).toEqual([
      'inputs/notes.md',
      'inputs/context/data.bin',
    ]);
  });

  it('allows arbitrary workspace paths for inputs and outputs', async () => {
    const { app, service } = await setup();
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'arbitrary-paths',
      name: 'Arbitrary Paths',
      revision: 1,
      initial_inputs: [{ path: 'teams/alpha/notes.md', content: '# Notes\nStart here.' }],
      defaults: { max_rounds: 1, ai_retries: 0, ai_timeout_seconds: 20 },
      nodes: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [{ path: 'teams/alpha/notes.md', required: true }],
          outputs: [{ path: 'teams/beta/report.md', required: true }],
          ai: { agent: 'product-writer', prompt: 'Draft the report.' },
        },
      ],
      edges: [],
      rework: {},
    };

    await ensureTestNode(app, workflow.nodes[0]);
    const reserved = await app.inject({
      method: 'POST',
      url: '/api/workflows/validate',
      payload: {
        schema: 'workflow-definition/v2',
        id: 'reserved-paths',
        name: 'Reserved Paths',
        revision: 1,
        nodes: ['draft'],
        edges: [],
        rework: {},
        initial_inputs: [{ path: 'records/notes.md', content: '# Notes' }],
      },
    });
    expect(reserved.json().valid).toBe(false);
    expect(reserved.json().errors.map((e: { code: string }) => e.code)).toContain(
      'invalid_initial_input_path',
    );
    const reservedOutput = await app.inject({
      method: 'POST',
      url: '/api/nodes/validate',
      payload: {
        node: {
          ...workflow.nodes[0],
          schema: 'node/v1',
          id: 'reserved-output-node',
          name: 'Reserved Output Node',
          revision: 1,
          outputs: [{ path: 'records/report.md', required: true }],
        },
      },
    });
    expect(reservedOutput.json().valid).toBe(false);
    expect(
      reservedOutput.json().errors.map((e: { code: string }) => e.code),
    ).toContain('invalid_output_path');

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

    const initial = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=teams/alpha/notes.md`,
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.json().content).toBe('# Notes\nStart here.');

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

    await waitFor(service, projectId, (s) => s.nodes.draft?.status === 'passed');

    const report = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=teams/beta/report.md`,
    });
    expect(report.statusCode).toBe(200);
    expect(report.json().content).toContain('Draft generated by the fake agent');
  });

  it('supports string initial inputs and interpolates them into AI prompts', async () => {
    const { app, service } = await setup();
    await ensureTestNode(app, {
      id: 'stage',
      title: 'Stage',
      pass_method: 'owner_submit',
      inputs: [],
      outputs: [],
    });
    const bad = await app.inject({
      method: 'POST',
      url: '/api/workflows/validate',
      payload: {
        schema: 'workflow-definition/v2',
        id: 'bad-string-inputs',
        name: 'Bad String Inputs',
        revision: 1,
        initial_inputs: [
          { type: 'string', path: 'inputs/missing-name.json', value: 'missing name' },
          { type: 'string', path: 'inputs/tone.json', name: 'tone', value: 'formal' },
          { type: 'string', path: 'inputs/tone-2.json', name: 'tone', value: 'casual' },
          { type: 'string', path: 'inputs/empty.json', name: 'empty', value: '' },
          { type: 'string', path: 'inputs/has-space.json', name: 'has space', value: 'value' },
        ],
        nodes: ['stage'],
        edges: [],
        rework: {},
      },
    });
    expect(bad.json().valid).toBe(false);
    const badCodes = bad.json().errors.map((e: { code: string }) => e.code);
    expect(badCodes).toContain('invalid_initial_input_name');
    expect(badCodes).toContain('duplicate_initial_input');
    expect(badCodes).toContain('initial_input_empty');

    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'string-input-smoke',
      name: 'String Input Smoke',
      revision: 1,
      initial_inputs: [
        { type: 'file', path: 'inputs/source.md', content: '# Source\nInitial input.' },
        {
          type: 'string',
          path: 'inputs/tone.json',
          name: 'tone',
          description: 'Tone for the document',
          value: 'concise',
        },
      ],
      defaults: { max_rounds: 1, ai_retries: 0, ai_timeout_seconds: 20 },
      nodes: [
        {
          id: 'draft',
          title: 'String Draft',
          pass_method: 'ai_ready',
          inputs: [{ path: 'inputs/source.md', required: true }],
          outputs: [{ path: 'artifacts/string-input.md', required: true }],
          ai: {
            agent: 'fake',
            prompt: 'tone={{tone}}; missing={{missing}}',
            retries: 0,
            timeout_seconds: 20,
          },
        },
      ],
      edges: [],
      rework: {},
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'String Input Test', workflowId: 'string-input-smoke' },
    });
    expect(created.statusCode).toBe(200);
    const snapshot = created.json() as ProjectSnapshot;
    expect(snapshot.project.string_inputs).toEqual([
      { name: 'tone', path: 'inputs/tone.json' },
    ]);
    expect(snapshot.project.initial_inputs).toEqual([
      { type: 'file', path: 'inputs/source.md' },
      {
        type: 'string',
        path: 'inputs/tone.json',
        name: 'tone',
        description: 'Tone for the document',
      },
    ]);
    const stringInputFile = await app.inject({
      method: 'GET',
      url: `/api/projects/${snapshot.project.id}/files/content?path=inputs/tone.json`,
    });
    expect(stringInputFile.statusCode).toBe(200);
    expect(JSON.parse(stringInputFile.json().content as string)).toEqual({ tone: 'concise' });
    // Prompt values are read from the workspace JSON file, not project metadata.
    const updatedStringInput = await app.inject({
      method: 'PUT',
      url: `/api/projects/${snapshot.project.id}/files/content`,
      payload: { path: 'inputs/tone.json', content: '{"tone":"formal"}\n' },
    });
    expect(updatedStringInput.statusCode).toBe(200);
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${snapshot.project.id}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    expect(startRes.statusCode).toBe(200);
    await waitFor(service, snapshot.project.id, (s) => s.nodes.draft?.status === 'passed');

    const content = await app.inject({
      method: 'GET',
      url: `/api/projects/${snapshot.project.id}/files/content?path=artifacts/string-input.md`,
    });
    expect(content.statusCode).toBe(200);
    const text = content.json().content as string;
    expect(text).toContain('tone=formal');
    expect(text).toContain('missing={{missing}}');
  });

  it('deletes workflows and nodes with revision checks', async () => {
    const { app } = await setup();
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'delete-workflow',
      name: 'Delete Workflow',
      revision: 1,
      initial_inputs: [{ path: 'inputs/notes.md', content: '# Notes\nInitial input.' }],
      nodes: [
        { id: 'stage', title: 'Stage', pass_method: 'owner_submit', inputs: [], outputs: [] },
      ],
      edges: [],
      rework: {},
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

    const node = {
      schema: 'node/v1',
      id: 'delete-node',
      name: 'Delete Node',
      revision: 1,
      pass_method: 'owner_submit',
      inputs: [],
      outputs: [],
    };
    const createdCard = await app.inject({
      method: 'POST',
      url: '/api/nodes',
      payload: { node },
    });
    expect(createdCard.statusCode).toBe(200);
    const staleCardDelete = await app.inject({
      method: 'DELETE',
      url: '/api/nodes/delete-node',
      headers: { 'if-match': '0', 'content-type': 'application/json' },
      payload: {},
    });
    expect(staleCardDelete.statusCode).toBe(409);
    const cardDelete = await app.inject({
      method: 'DELETE',
      url: '/api/nodes/delete-node',
      headers: { 'if-match': '1', 'content-type': 'application/json' },
      payload: {},
    });
    expect(cardDelete.statusCode).toBe(200);
    const missingCard = await app.inject({
      method: 'GET',
      url: '/api/nodes/delete-node',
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

  function singleNodeWorkflow(
    id: string,
    askUserLevel: 'off' | 'low' | 'medium' | 'high' | undefined,
    timeoutSeconds = 30,
    retries = 0,
  ) {
    return {
      schema: 'workflow-definition/v1',
      id,
      name: 'Question Smoke',
      revision: 1,
      initial_inputs: [{ path: 'inputs/source.md', content: '# Source\nInitial input.' }],
      defaults: { max_rounds: 2, ai_retries: retries, ai_timeout_seconds: timeoutSeconds },
      nodes: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/draft.md', required: true }],
          ai: {
            agent: 'product-writer',
            prompt: 'Draft the output.',
            retries,
            timeout_seconds: timeoutSeconds,
            ...(askUserLevel ? { ask_user_level: askUserLevel } : {}),
          },
        },
      ],
      edges: [],
      rework: {},
    };
  }

  async function startSingleNodeProject(
    app: FastifyInstance,
    workflowId: string,
    askUserLevel: 'off' | 'low' | 'medium' | 'high' | undefined,
    timeoutSeconds = 30,
    retries = 0,
  ): Promise<string> {
    const workflowRes = await createWorkflowFromLegacy(
      app,
      singleNodeWorkflow(workflowId, askUserLevel, timeoutSeconds, retries),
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
      url: `/api/projects/${projectId}/nodes/draft`,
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
      outputsLocked: boolean;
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
      url: `/api/projects/${projectId}/nodes/draft/questions/${questionId}/answer`,
      headers: header(detail.state.revision),
      payload: { answer },
    });
  }

  it('persists a question, records the owner answer, and resumes the same attempt', async () => {
    const question = 'Should the PRD cover offline mode?';
    const answer = 'Yes. Include offline cache and conflict handling.';
    const { app, service } = await setup(configureQuestions([question]));
    const projectId = await startSingleNodeProject(app, 'question-happy', 'medium');
    await waitFor(service, projectId, (s) => s.nodes.draft?.phase === 'awaiting_answer');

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
    expect(detail.outputsLocked).toBe(true);
    const lockedWrite = await app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/files/content`,
      payload: { path: 'artifacts/draft.md', content: 'manual edit while waiting' },
    });
    expect(lockedWrite.statusCode).toBe(409);

    const answerRes = await answerDraft(app, projectId, record!.id, answer);
    expect(answerRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.nodes.draft?.status === 'passed');

    const passed = service.getProjectSnapshot(projectId);
    const answered = passed.questions.draft?.find((entry) => entry.id === record!.id);
    expect(answered?.status).toBe('answered');
    expect(answered?.answer).toBe(answer);
    expect(answered?.answered_by).toBe('local-owner');
    expect(answered?.answered_at).toBeTruthy();
    expect(passed.nodes.draft.ai.attempt).toBe(1);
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
    expect(eventTypes).toContain('node.ai.question_asked');
    expect(eventTypes).toContain('node.ai.question_answered');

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
    const projectId = await startSingleNodeProject(app, 'question-timeout', 'medium', 2);
    await waitFor(service, projectId, (s) => s.nodes.draft?.phase === 'awaiting_answer');
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const waiting = service.getProjectSnapshot(projectId);
    expect(waiting.nodes.draft.status).toBe('running');
    expect(waiting.nodes.draft.phase).toBe('awaiting_answer');
    expect(waiting.nodes.draft.failure_reason).toBeNull();
    const detail = await getDraftDetail(app, projectId);
    const answerRes = await answerDraft(app, projectId, detail.questions[0]!.id, 'Answered in time.');
    expect(answerRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.nodes.draft?.status === 'passed');
  });

  it('enforces the low-level per-round question cap', async () => {
    const { app, service } = await setup(configureQuestions(['First question?', 'Second question?']));
    const projectId = await startSingleNodeProject(app, 'question-cap', 'low');
    await waitFor(service, projectId, (s) => s.nodes.draft?.phase === 'awaiting_answer');
    const detail = await getDraftDetail(app, projectId);
    const answerRes = await answerDraft(app, projectId, detail.questions[0]!.id, 'First answer.');
    expect(answerRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.nodes.draft?.status === 'passed');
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
    const projectId = await startSingleNodeProject(app, 'question-legacy', undefined);
    await waitFor(service, projectId, (s) => s.nodes.draft?.status === 'passed');
    const passed = service.getProjectSnapshot(projectId);
    expect(passed.questions.draft ?? []).toHaveLength(0);
    const detail = await getDraftDetail(app, projectId);
    expect(detail.ai.askUserLevel).toBe('off');
    expect(detail.ai.questionLimit).toBe(0);
  });

  it('passes answered questions into the next attempt with their round and attempt context', async () => {
    const { app, service } = await setup((config) => {
      const profile = config.agentProfiles['product-writer'];
      if (profile) {
        profile.options.fake = {
          askQuestions: ['Which regions must the PRD cover?'],
          askQuestionsOnAttempt: 1,
          failAfterQuestions: true,
        };
      }
    });
    const projectId = await startSingleNodeProject(app, 'question-context', 'medium', 30, 1);
    await waitFor(service, projectId, (s) => s.nodes.draft?.phase === 'awaiting_answer');
    const detail = await getDraftDetail(app, projectId);
    const answerRes = await answerDraft(
      app,
      projectId,
      detail.questions[0]!.id,
      'Cover EU and US regions.',
    );
    expect(answerRes.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.nodes.draft?.status === 'passed');
    const passed = service.getProjectSnapshot(projectId);
    expect(passed.nodes.draft.ai.attempt).toBe(2);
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
    }>).filter((event) => event.type === 'node.ai.attempt_finished');
    expect(finished.some((event) => event.data?.status === 'failed')).toBe(true);
    expect(finished.some((event) => event.data?.status === 'succeeded')).toBe(true);
  });

  it('stops a waiting attempt, closes the question, and rejects late answers', async () => {
    const { app, service } = await setup(configureQuestions(['Please answer or stop me.']));
    const projectId = await startSingleNodeProject(app, 'question-stop', 'medium');
    await waitFor(service, projectId, (s) => s.nodes.draft?.phase === 'awaiting_answer');
    const detail = await getDraftDetail(app, projectId);
    const stopRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/nodes/draft/stop-agent`,
      headers: header(detail.state.revision),
      payload: {},
    });
    expect(stopRes.statusCode).toBe(200);
    const stopped = service.getProjectSnapshot(projectId);
    expect(stopped.nodes.draft.status).toBe('failed');
    expect(stopped.nodes.draft.failure_reason).toBe('aborted_by_owner');
    expect(stopped.nodes.draft.phase).toBeNull();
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
    expect(eventTypes).toContain('node.ai.attempt_aborted_by_owner');
    expect(eventTypes).toContain('node.ai.question_closed');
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
      const legacyWorkflow = singleNodeWorkflow('question-restart', 'medium', 30, 1);
      for (const node of legacyWorkflow.nodes) {
        await first.createNode({
          schema: 'node/v1',
          id: node.id,
          name: node.title,
          revision: 1,
          pass_method: node.pass_method,
          inputs: node.inputs,
          outputs: node.outputs,
          ai: { ...node.ai, skills: [] },
        });
      }
      await first.createWorkflow({
        ...legacyWorkflow,
        schema: 'workflow-definition/v2',
        nodes: legacyWorkflow.nodes.map((node) => node.id),
      });
      const created = await first.createProject({
        name: 'Restart Project',
        workflowId: 'question-restart',
      });
      const projectPath = (await first.listProjects()).find(
        (project) => project.id === created.project.id,
      )!.path;
      const node = created.nodes.draft;
      const now = new Date().toISOString();
      await writeFile(
        path.join(projectPath, 'progress', 'nodes', 'draft', 'node.yaml'),
        toYaml({
          ...node,
          status: 'running',
          round: 1,
          phase: 'awaiting_answer',
          revision: node.revision + 1,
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
              node_id: 'draft',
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
      expect(recovered.nodes.draft.status).toBe('running');
      expect(recovered.nodes.draft.phase).toBe('ai_drafting');
      expect(recovered.nodes.draft.ai.active_attempt_id).toBeNull();
      expect(recovered.inbox.items.some((item) => item.kind === 'agent_question')).toBe(false);
    } finally {
      await second?.shutdown().catch(() => undefined);
      await first?.shutdown().catch(() => undefined);
      await rm(appDataDir, { recursive: true, force: true });
    }
  });
});

describe('generic rework', () => {
  it('carries marked output documents upstream and lets any node rework any ancestor', async () => {
    const { app, service } = await setup();
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'rework-demo',
      name: 'Rework Demo',
      revision: 1,
      initial_inputs: [{ path: 'inputs/notes.md', content: '# Notes\nInitial input.' }],
      defaults: { max_rounds: 5, ai_retries: 0, ai_timeout_seconds: 30 },
      nodes: [
        {
          id: 'intake',
          title: 'Intake',
          pass_method: 'owner_submit',
          inputs: [{ path: 'inputs/notes.md', required: true }],
          outputs: [{ path: 'artifacts/requirements.md', required: true }],
        },
        {
          id: 'server',
          title: 'Server Design',
          pass_method: 'ai_ready',
          inputs: [{ path: 'artifacts/requirements.md', required: true }],
          outputs: [{ path: 'artifacts/design.md', required: true }],
          ai: {
            agent: 'engineering',
            prompt: 'Draft the technical design from the requirements.',
            retries: 0,
            timeout_seconds: 30,
          },
        },
        {
          id: 'client',
          title: 'Client Review',
          pass_method: 'review',
          inputs: [{ path: 'artifacts/design.md', required: true }],
          outputs: [
            { path: 'artifacts/review-report.md', required: true, rework_carry: true },
          ],
          ai: {
            agent: 'product-writer',
            prompt: 'Write a review report. Flag the missing retry policy.',
            retries: 0,
            timeout_seconds: 30,
          },
        },
      ],
      edges: [
        { from: 'intake', to: 'server' },
        { from: 'server', to: 'client' },
      ],
      rework: { client: 'server' },
    };
    const workflowRes = await createWorkflowFromLegacy(app, workflow);
    expect(workflowRes.statusCode).toBe(200);
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Rework Demo Project', workflowId: 'rework-demo' },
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
    let intake = await getNode(app, projectId, 'intake');
    res = await action(app, projectId, 'intake', 'submit', intake.state.revision);
    expect(res.statusCode).toBe(200);

    await waitFor(service, projectId, (s) => s.nodes.server?.status === 'passed');
    await waitFor(
      service,
      projectId,
      (s) =>
        s.nodes.client?.status === 'running' &&
        s.nodes.client?.phase === 'awaiting_review' &&
        s.nodes.client?.round === 1,
    );

    let client = await getNode(app, projectId, 'client');
    res = await action(app, projectId, 'client', 'request-changes', client.state.revision, {
      comment: 'Please add the retry policy.',
    });
    expect(res.statusCode).toBe(200);

    const afterReviewChanges = await waitFor(
      service,
      projectId,
      (s) =>
        s.nodes.server?.status === 'passed' &&
        s.nodes.server?.round === 2 &&
        s.nodes.client?.round === 2 &&
        s.nodes.client?.phase === 'awaiting_review',
    );
    const designContent = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/design.md`,
    });
    expect(designContent.statusCode).toBe(200);
    expect(designContent.json().content).toContain('Rework documents');
    expect(designContent.json().content).toContain('artifacts/review-report.md');
    expect(designContent.json().content).toContain('Flag the missing retry policy.');
    expect(designContent.json().content).toContain('Please add the retry policy.');

    const reviewRequest = afterReviewChanges.changeRequests.find(
      (cr) => cr.sourceNode === 'client' && cr.targetNode === 'server',
    );
    expect(reviewRequest?.trigger).toBe('review_changes');
    expect(reviewRequest?.documents).toHaveLength(1);
    expect(reviewRequest?.documents[0]?.path).toBe('artifacts/review-report.md');
    expect(reviewRequest?.documents[0]?.content).toContain('Flag the missing retry policy.');
    expect(reviewRequest?.status).toBe('open');

    client = await getNode(app, projectId, 'client');
    res = await action(app, projectId, 'client', 'approve', client.state.revision, {});
    expect(res.statusCode).toBe(200);
    await waitFor(service, projectId, (s) => s.nodes.client?.status === 'passed');
    let snapshot = service.getProjectSnapshot(projectId);
    expect(
      snapshot.changeRequests.find((cr) => cr.id === reviewRequest?.id)?.status,
    ).toBe('resolved');

    // Any node can initiate rework to any ancestor: the AI server node rewinds
    // the human intake node and cascades through its descendants.
    const serverDetail = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/nodes/server`,
    });
    expect(serverDetail.statusCode).toBe(200);
    const serverRevision = (serverDetail.json() as { state: { revision: number } }).state.revision;
    const impactRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/nodes/server/rework-impact`,
    });
    expect(impactRes.statusCode).toBe(200);
    const impact = impactRes.json() as ReworkImpact;
    expect(impact.candidates.map((candidate) => candidate.targetNodeId)).toContain('intake');
    expect(impact.documents).toEqual([]);
    const intakeCandidate = impact.candidates.find(
      (candidate) => candidate.targetNodeId === 'intake',
    );
    expect(intakeCandidate).toBeTruthy();

    res = await action(app, projectId, 'server', 'rework', serverRevision, {
      targetNodeId: 'intake',
      impactToken: intakeCandidate!.impactToken,
      comment: 'Requirements need clarification before rebuilding the design.',
    });
    expect(res.statusCode).toBe(200);
    await waitFor(
      service,
      projectId,
      (s) =>
        s.nodes.intake?.round === 2 &&
        s.nodes.intake?.phase === 'human_work' &&
        s.nodes.server?.round === 3 &&
        s.nodes.server?.phase === 'changes_requested' &&
        s.nodes.client?.round === 3 &&
        s.nodes.client?.phase === 'changes_requested',
    );

    intake = await getNode(app, projectId, 'intake');
    res = await action(app, projectId, 'intake', 'submit', intake.state.revision);
    expect(res.statusCode).toBe(200);
    await waitFor(
      service,
      projectId,
      (s) => s.nodes.server?.status === 'passed' && s.nodes.server?.round === 3,
    );
    snapshot = service.getProjectSnapshot(projectId);
    const manual = snapshot.changeRequests.find(
      (cr) => cr.sourceNode === 'server' && cr.targetNode === 'intake',
    );
    expect(manual?.trigger).toBe('manual');
    expect(manual?.status).toBe('resolved');
  });
});

describe('direct node agent configuration', () => {
  it('runs a node with a direct agent runtime and model without a profile', async () => {
    const { app, service } = await setup();
    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'direct-agent-smoke',
      name: 'Direct Agent Smoke',
      revision: 1,
      initial_inputs: [{ path: 'inputs/source.md', content: '# Source\nInitial input.' }],
      defaults: { max_rounds: 2, ai_retries: 0, ai_timeout_seconds: 30 },
      nodes: [
        {
          id: 'draft',
          title: 'Draft',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/draft.md', required: true }],
          ai: {
            agent: 'fake',
            model: 'fake-direct-model',
            prompt: 'Draft the output.',
            retries: 0,
            timeout_seconds: 30,
          },
        },
      ],
      edges: [],
      rework: {},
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
    await waitFor(service, created.project.id, (s) => s.nodes.draft?.status === 'passed');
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

describe('environment settings, script workers, and prompt interpolation', () => {
  it('persists environment variables, masks secret-looking values, and preserves masks on save', async () => {
    const { app, service, appDataDir } = await setup();

    const put = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [],
        profiles: [],
        env: {
          PUBLIC_URL: 'https://example.com',
          API_TOKEN: 'env-secret-1',
        },
      },
    });
    expect(put.statusCode).toBe(200);
    const saved = put.json() as AgentSettings;
    expect(saved.env.PUBLIC_URL).toBe('https://example.com');
    expect(saved.env.API_TOKEN).toBe(ENV_SECRET_MASK);
    expect(service.getConfig().env.API_TOKEN).toBe('env-secret-1');
    expect(await readFile(path.join(appDataDir, 'config.yaml'), 'utf8')).toContain(
      'env-secret-1',
    );

    const getRes = await app.inject({ method: 'GET', url: '/api/agent-settings' });
    const fetched = getRes.json() as AgentSettings;
    expect(fetched.env.PUBLIC_URL).toBe('https://example.com');
    expect(fetched.env.API_TOKEN).toBe(ENV_SECRET_MASK);

    // Echoing the mask keeps the stored secret; changing another value still saves.
    const keep = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [],
        profiles: [],
        env: { PUBLIC_URL: 'https://changed.example', API_TOKEN: ENV_SECRET_MASK },
      },
    });
    expect(keep.statusCode).toBe(200);
    expect(service.getConfig().env.API_TOKEN).toBe('env-secret-1');
    expect(service.getConfig().env.PUBLIC_URL).toBe('https://changed.example');

    // Omitting a line deletes the variable.
    const remove = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [],
        profiles: [],
        env: { PUBLIC_URL: 'https://changed.example' },
      },
    });
    expect(remove.statusCode).toBe(200);
    expect(service.getConfig().env.API_TOKEN).toBeUndefined();
    expect(await readFile(path.join(appDataDir, 'config.yaml'), 'utf8')).not.toContain(
      'env-secret-1',
    );

    const badName = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: { runtimes: [], profiles: [], env: { 'BAD-NAME': 'x' } },
    });
    expect(badName.statusCode).toBe(400);

    const unknownMask = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: { runtimes: [], profiles: [], env: { NEW_API_TOKEN: ENV_SECRET_MASK } },
    });
    expect(unknownMask.statusCode).toBe(400);
  });

  it('runs TypeScript script workers with configured environment variables and stage context', async () => {
    const { app, service } = await setup();
    const envRes = await app.inject({
      method: 'PUT',
      url: '/api/agent-settings',
      payload: {
        runtimes: [],
        profiles: [],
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
      initial_inputs: [{ path: 'inputs/source.md', content: '# Source\nInitial input.' }],
      defaults: { max_rounds: 1, ai_retries: 0, ai_timeout_seconds: 20 },
      nodes: [
        {
          id: 'stage',
          title: 'Script Stage',
          pass_method: 'ai_ready',
          inputs: [{ path: 'inputs/source.md', required: true }],
          outputs: [{ path: 'artifacts/scripted.md', required: true }],
          script: {
            language: 'typescript',
            source: scriptSource,
            retries: 0,
            timeout_seconds: 20,
          },
        },
      ],
      edges: [],
      rework: {},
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
    await waitFor(service, projectId, (s) => s.nodes.stage?.status === 'passed');

    const content = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/scripted.md`,
    });
    expect(content.statusCode).toBe(200);
    expect(content.json().content).toBe('Input Body|script-secret|Script Label');

    const detail = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/nodes/stage`,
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
      initial_inputs: [],
      defaults: { max_rounds: 1, ai_retries: 0, ai_timeout_seconds: 20 },
      nodes: [
        {
          id: 'stage',
          title: 'Script Stage',
          pass_method: 'ai_ready',
          inputs: [{ path: 'repo/', required: true }],
          outputs: [{ path: 'artifacts/read.md', required: true }],
          script: {
            language: 'typescript',
            source: [
              'export default async function (ctx) {',
              "  const code = await ctx.readInput('repo/src/a.ts');",
              "  await ctx.writeArtifact('artifacts/read.md', code);",
              '}',
            ].join('\n'),
            retries: 0,
            timeout_seconds: 20,
          },
        },
      ],
      edges: [],
      rework: {},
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
    await waitFor(service, projectId, (s) => s.nodes.stage?.status === 'passed');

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
      url: '/api/agent-settings',
      payload: {
        runtimes: [],
        profiles: [],
        env: { PROMPT_TOKEN: 'prompt-secret', PROMPT_LABEL: 'Prompt Label' },
      },
    });
    expect(envRes.statusCode).toBe(200);

    const workflow = {
      schema: 'workflow-definition/v1',
      id: 'prompt-env-smoke',
      name: 'Prompt Env Smoke',
      revision: 1,
      initial_inputs: [{ path: 'inputs/source.md', content: '# Source\nInitial input.' }],
      defaults: { max_rounds: 1, ai_retries: 0, ai_timeout_seconds: 20 },
      nodes: [
        {
          id: 'draft',
          title: 'Prompt Draft',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/prompt.md', required: true }],
          ai: {
            agent: 'fake',
            prompt: 'token=${PROMPT_TOKEN}; label=${PROMPT_LABEL}; missing=${MISSING_VALUE}',
            retries: 0,
            timeout_seconds: 20,
          },
        },
      ],
      edges: [],
      rework: {},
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
    await waitFor(service, snapshot.project.id, (s) => s.nodes.draft?.status === 'passed');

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
  it('shares node/workflow references, snapshots skills per project, and protects referenced objects', async () => {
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

    const createdNode = await app.inject({
      method: 'POST',
      url: '/api/nodes',
      payload: {
        node: {
          schema: 'node/v1',
          id: 'shared-draft',
          name: 'Shared Draft',
          revision: 1,
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'artifacts/draft.md', required: true }],
          ai: {
            agent: 'fake',
            prompt: 'Write the draft.',
            skills: [skill.id],
          },
        },
      },
    });
    expect(createdNode.statusCode).toBe(200);

    const createdWorkflow = await app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        workflow: {
          schema: 'workflow-definition/v2',
          id: 'shared-workflow',
          name: 'Shared Workflow',
          revision: 1,
          nodes: ['shared-draft'],
          edges: [],
          rework: {},
        },
      },
    });
    expect(createdWorkflow.statusCode).toBe(200);
    const workflowDetail = (
      await app.inject({ method: 'GET', url: '/api/workflows/shared-workflow' })
    ).json();
    expect(workflowDetail.workflow.nodes).toEqual(['shared-draft']);
    expect(workflowDetail.nodes[0].ai.skills).toEqual([skill.id]);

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
            { key: 'main', name: 'Main', workflow_id: 'shared-workflow' },
          ],
          handoffs: [],
          rework: [],
        },
      },
    });
    expect(createdBlueprint.statusCode).toBe(200);
    const blueprintDetail = (
      await app.inject({ method: 'GET', url: '/api/blueprints/shared-blueprint' })
    ).json();
    expect(blueprintDetail.segments[0].workflow.id).toBe('shared-workflow');
    expect(blueprintDetail.segments[0].nodes[0].ai.skills).toEqual([skill.id]);

    const projectRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Snapshot Project', blueprintId: 'shared-blueprint' },
    });
    expect(projectRes.statusCode).toBe(200);
    const project = projectRes.json() as ProjectSnapshot;
    expect(project.workflow.nodes[0].ai?.skills).toEqual([skill.id]);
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
    expect(updatedWorkflowDetail.nodes[0].ai.skills).toEqual([skill.id]);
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
    const nodeDelete = await app.inject({
      method: 'DELETE',
      url: '/api/nodes/shared-draft',
      headers: header(1),
      payload: {},
    });
    expect(nodeDelete.statusCode).toBe(422);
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
    const deleteNode = await app.inject({
      method: 'DELETE',
      url: '/api/nodes/shared-draft',
      headers: header(1),
      payload: {},
    });
    expect(deleteNode.statusCode).toBe(200);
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
    node: { id: string; title: string },
    fresh = false,
  ) {
    return {
      schema: 'workflow-definition/v1' as const,
      id,
      name: id,
      revision: 1,
      initial_inputs: [
        {
          type: 'file' as const,
          path: 'inputs/shared.md',
          content: '# Shared\n',
          encoding: 'utf8' as const,
        },
      ],
      defaults: { max_rounds: 3, ai_retries: 2, ai_timeout_seconds: 1800 },
      nodes: [
        {
          id: node.id,
          title: node.title,
          pass_method: id === 'blueprint-a' ? ('ai_ready' as const) : ('owner_submit' as const),
          inputs: [],
          outputs:
            id === 'blueprint-a'
              ? [{ path: fresh ? `artifacts/${id}-new.md` : 'artifacts/a.md', required: true }]
              : [],
          ...(id === 'blueprint-a'
            ? {
                ai: {
                  agent: 'fake',
                  prompt: 'Write the draft.',
                  ask_user_level: 'off' as const,
                },
              }
            : {}),
        },
      ],
      edges: [],
      rework: {},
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
            { key: 'a', name: 'A', workflow_id: 'blueprint-a' },
            { key: 'b', name: 'B', workflow_id: 'blueprint-b' },
          ],
          handoffs: [],
          rework: [],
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
            { key: 'a', name: 'A', workflow_id: 'blueprint-a' },
            { key: 'b', name: 'B', workflow_id: 'blueprint-b' },
          ],
          handoffs: [{ from: { segment: 'a', node: 'draft' }, to: { segment: 'b', node: 'finish' } }],
          rework: [],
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
    expect(project.project.source.segments.map((segment) => segment.workflow.id)).toEqual([
      'blueprint-a',
      'blueprint-b',
    ]);
    expect(project.workflow.nodes.map((node) => node.id)).toEqual([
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
    await ensureTestNode(app, {
      ...revisionThree.nodes[0],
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
        nodes: ['draft-renamed'],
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

  it('refuses conflicting initial inputs while compiling a blueprint', async () => {
    const { app } = await setup();
    const a = workflow('blueprint-a', { id: 'draft', title: 'Draft' });
    const b = {
      ...workflow('blueprint-b', { id: 'finish', title: 'Finish' }),
      initial_inputs: [
        { type: 'file' as const, path: 'inputs/shared.md', content: '# Different\n', encoding: 'utf8' as const },
      ],
    };
    for (const definition of [a, b]) {
      const res = await createWorkflowFromLegacy(app, definition);
      expect(res.statusCode).toBe(200);
    }
    const blueprint = {
      schema: 'blueprint/v2',
      id: 'conflict',
      name: 'Conflict',
      revision: 1,
      segments: [
        { key: 'a', name: 'A', workflow_id: 'blueprint-a' },
        { key: 'b', name: 'B', workflow_id: 'blueprint-b' },
      ],
      handoffs: [{ from: { segment: 'a', node: 'draft' }, to: { segment: 'b', node: 'finish' } }],
      rework: [],
    };
    const validation = await app.inject({
      method: 'POST',
      url: '/api/blueprints/validate',
      payload: { blueprint },
    });
    expect(validation.json().valid).toBe(false);
    expect(validation.json().errors.map((issue: { code: string }) => issue.code)).toContain(
      'initial_input_conflict',
    );
    const createdBlueprint = await app.inject({
      method: 'POST',
      url: '/api/blueprints',
      payload: { blueprint },
    });
    expect(createdBlueprint.statusCode).toBe(422);
    expect(
      createdBlueprint.json().error.details.errors.map((issue: { code: string }) => issue.code),
    ).toContain('initial_input_conflict');
  });
});

describe('execution workers', () => {
  it('waits for a named worker, dispatches the attempt, and keeps remote outputs on the worker', async () => {
    const { app, service } = await setup();
    const workflowRes = await createWorkflowFromLegacy(app, {
          schema: 'workflow-definition/v1',
          id: 'remote-worker-test',
          name: 'Remote Worker Test',
          revision: 1,
          defaults: { max_rounds: 2, ai_retries: 0, ai_timeout_seconds: 1 },
          nodes: [
            {
              id: 'draft',
              title: 'Draft',
              pass_method: 'ai_ready',
              worker: 'worker-a',
              inputs: [],
              outputs: [{ path: 'artifacts/remote.md', required: true }],
              ai: {
                agent: 'fake',
                prompt: 'Draft remotely.',
                ask_user_level: 'off',
              },
            },
          ],
          edges: [],
          rework: {},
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
    await waitFor(service, projectId, (state) => state.nodes.draft?.phase === 'waiting_for_worker');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const stillWaiting = service.getProjectSnapshot(projectId);
    expect(stillWaiting.nodes.draft?.phase).toBe('waiting_for_worker');
    expect(stillWaiting.nodes.draft?.status).toBe('running');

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
      request: { nodeId: string; profile: { runtimeId: string } };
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
    expect(job!.request.nodeId).toBe('draft');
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
        files: [
          {
            path: 'artifacts/remote.md',
            data: Buffer.from('# Created on worker-a\n').toString('base64'),
          },
          {
            path: 'artifacts/extra/worker-note.txt',
            data: Buffer.from('selected extra file\n').toString('base64'),
          },
          {
            path: 'artifacts/unselected.txt',
            data: Buffer.from('must not be committed\n').toString('base64'),
          },
        ],
      },
    });
    expect(complete.statusCode).toBe(200);
    await waitFor(service, projectId, (state) => state.nodes.draft?.status === 'passed');
    const content = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/remote.md`,
    });
    expect(content.statusCode).toBe(404);
    const selectedExtra = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/extra/worker-note.txt`,
    });
    expect(selectedExtra.statusCode).toBe(404);
    const unselectedExtra = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/unselected.txt`,
    });
    expect(unselectedExtra.statusCode).toBe(404);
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
          defaults: { max_rounds: 2, ai_retries: 0, ai_timeout_seconds: 5 },
          nodes: [
            {
              id: 'draft',
              title: 'Draft',
              pass_method: 'ai_ready',
              worker: 'android',
              inputs: [],
              outputs: [{ path: 'artifacts/android.md', required: true }],
              ai: { agent: 'fake', prompt: 'Draft.', ask_user_level: 'off' },
            },
          ],
          edges: [],
          rework: {},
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
      request: { nodeId: string };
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
    await waitFor(service, projectId, (state) => state.nodes.draft?.status === 'passed');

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

  it('cancels a node that is waiting for an absent worker without creating an attempt', async () => {
    const { app, service } = await setup();
    const workflowRes = await createWorkflowFromLegacy(app, {
          schema: 'workflow-definition/v1',
          id: 'worker-cancel-test',
          name: 'Worker Cancel Test',
          revision: 1,
          defaults: { max_rounds: 2, ai_retries: 0, ai_timeout_seconds: 5 },
          nodes: [
            {
              id: 'draft',
              title: 'Draft',
              pass_method: 'ai_ready',
              worker: 'no-such-worker',
              inputs: [],
              outputs: [{ path: 'artifacts/cancel.md', required: true }],
              ai: { agent: 'fake', prompt: 'Draft.', ask_user_level: 'off' },
            },
          ],
          edges: [],
          rework: {},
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
      (state) => state.nodes.draft?.phase === 'waiting_for_worker',
    );
    const detail = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/nodes/draft`,
    });
    expect(detail.json().availableActions).toContain('cancel-waiting');
    const cancelled = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/nodes/draft/cancel-waiting`,
      headers: header(waiting.nodes.draft!.revision),
      payload: {},
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().nodes.draft.status).toBe('failed');
    expect(cancelled.json().nodes.draft.failure_reason).toBe('dispatch_cancelled');
    expect(cancelled.json().nodes.draft.ai.attempt).toBe(0);
  });

  it('passes remote attempts without returning outputs to the coordinator', async () => {
    const { app, service } = await setup();
    const workflowRes = await createWorkflowFromLegacy(app, {
          schema: 'workflow-definition/v1',
          id: 'required-return-test',
          name: 'Required Return Path Test',
          revision: 1,
          defaults: { max_rounds: 2, ai_retries: 0, ai_timeout_seconds: 1 },
          nodes: [
            {
              id: 'draft',
              title: 'Draft',
              pass_method: 'ai_ready',
              worker: 'worker-a',
              inputs: [],
              outputs: [{ path: 'artifacts/remote.md', required: true }],
              ai: { agent: 'fake', prompt: 'Draft.', ask_user_level: 'off' },
            },
          ],
          edges: [],
          rework: {},
    });
    expect(workflowRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Required return project', workflowId: 'required-return-test' },
    });
    const snapshot = created.json() as ProjectSnapshot;
    const projectId = snapshot.project.id;
    await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/start`,
      headers: header(snapshot.project.revision),
      payload: {},
    });
    await waitFor(service, projectId, (state) => state.nodes.draft?.phase === 'waiting_for_worker');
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

    let job: {
      attemptId: string;
      token: string;
      request: { nodeId: string };
    } | null = null;
    for (let index = 0; index < 20 && !job; index += 1) {
      const poll = await app.inject({
        method: 'GET',
        url: '/internal/workers/worker-a/jobs?wait=500',
      });
      job = poll.json().job;
    }
    expect(job).toBeTruthy();
    const complete = await app.inject({
      method: 'POST',
      url: `/internal/workers/worker-a/jobs/${job!.attemptId}/complete`,
      payload: {
        schema: 'worker-completion/v1',
        attemptId: job!.attemptId,
        token: job!.token,
        result: { status: 'succeeded', summary: 'remote draft' },
        files: [
          {
            path: 'artifacts/remote.md',
            data: Buffer.from('# Required output only\n').toString('base64'),
          },
        ],
      },
    });
    expect(complete.statusCode).toBe(200);
    await waitFor(
      service,
      projectId,
      (state) => state.nodes.draft?.status === 'passed',
    );
    const notCommitted = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/files/content?path=artifacts/remote.md`,
    });
    expect(notCommitted.statusCode).toBe(404);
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

describe('push and pull transfer nodes', () => {
  it('copies directories through local push and pull nodes', async () => {
    const { app, service } = await setup();
    const workflowRes = await createWorkflowFromLegacy(app, {
      schema: 'workflow-definition/v1',
      id: 'local-transfer-test',
      name: 'Local Transfer Test',
      revision: 1,
      defaults: { max_rounds: 2, ai_retries: 0, ai_timeout_seconds: 5 },
      worker: 'local',
      nodes: [
        {
          id: 'publish',
          title: 'Publish',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'shared/dir/', required: true }],
          push: {
            source: 'source/dir/',
            target: 'shared/dir/',
            retries: 0,
            timeout_seconds: 5,
          },
        },
        {
          id: 'fetch',
          title: 'Fetch',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [{ path: 'copy/dir/', required: true }],
          pull: {
            source: 'shared/dir/',
            target: 'copy/dir/',
            retries: 0,
            timeout_seconds: 5,
          },
        },
      ],
      edges: [{ from: 'publish', to: 'fetch' }],
      rework: {},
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
        state.nodes.publish?.status === 'passed' && state.nodes.fetch?.status === 'passed',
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
      defaults: { max_rounds: 2, ai_retries: 0, ai_timeout_seconds: 5 },
      nodes: [
        {
          id: 'publish',
          title: 'Publish',
          pass_method: 'ai_ready',
          worker: 'worker-a',
          inputs: [],
          outputs: [{ path: 'shared/report.md', required: true }],
          push: {
            source: 'artifacts/report.md',
            target: 'shared/report.md',
            retries: 0,
            timeout_seconds: 5,
          },
        },
      ],
      edges: [],
      rework: {},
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
    await waitFor(service, projectId, (state) => state.nodes.publish?.status === 'passed');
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
      defaults: { max_rounds: 2, ai_retries: 0, ai_timeout_seconds: 5 },
      nodes: [
        {
          id: 'fetch',
          title: 'Fetch',
          pass_method: 'ai_ready',
          worker: 'worker-b',
          inputs: [],
          outputs: [],
          pull: {
            source: 'shared/report.md',
            target: 'artifacts/pulled.md',
            retries: 0,
            timeout_seconds: 5,
          },
        },
      ],
      edges: [],
      rework: {},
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
    await waitFor(service, projectId, (state) => state.nodes.fetch?.status === 'passed');
  });
});

async function getProjectPath(service: ProductService, projectId: string): Promise<string> {
  const projects = await service.listProjects();
  const found = projects.find((p) => p.id === projectId);
  if (!found) throw new Error(`project not found: ${projectId}`);
  return found.path;
}
