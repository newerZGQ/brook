import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { loadAppConfig, type ProductService, type ProjectSnapshot } from '@brook/core';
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
  const { service } = await createService({
    appDataDir,
    config,
    hub,
    toolApiBase: 'http://127.0.0.1:1',
    log: () => undefined,
  });
  const { app } = await buildApp({ service, hub });
  const harness: Harness = {
    app,
    service,
    appDataDir,
    hub,
    close: async () => {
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
    payload: { name, templateId: 'requirements-development' },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as ProjectSnapshot;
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
    const template = {
      schema: 'workflow-template/v1',
      id: 'timeout-smoke',
      name: 'Timeout Smoke',
      revision: 1,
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
    const templateRes = await app.inject({
      method: 'POST',
      url: '/api/templates',
      payload: { template },
    });
    expect(templateRes.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Timeout Test', templateId: 'timeout-smoke' },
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

  it('manages node card templates and assembles them into a workflow template', async () => {
    const { app } = await setup();
    const builtins = await app.inject({ method: 'GET', url: '/api/node-cards' });
    expect(builtins.statusCode).toBe(200);
    expect(builtins.json().cards.map((card: { id: string }) => card.id)).toEqual(
      expect.arrayContaining(['owner-submit', 'ai-draft', 'review']),
    );

    const create = await app.inject({
      method: 'POST',
      url: '/api/node-cards',
      payload: {
        card: {
          schema: 'node-card/v1',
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

    const cards = await app.inject({ method: 'GET', url: '/api/node-cards' });
    const summary = cards.json().cards.find((card: { id: string }) => card.id === 'analysis-draft');
    expect(summary.defaultAgent).toBe('engineering');
    expect(summary.inputs).toEqual([]);
    expect(summary.outputs).toEqual([{ path: 'artifacts/analysis.md', required: true }]);

    const updated = await app.inject({
      method: 'PUT',
      url: '/api/node-cards/analysis-draft',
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
      url: '/api/node-cards/analysis-draft',
      headers: header(1),
      payload: { ...updated.json(), description: 'stale' },
    });
    expect(stale.statusCode).toBe(409);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/node-cards/validate',
      payload: {
        card: {
          schema: 'node-card/v1',
          id: 'bad-card',
          name: 'Bad',
          pass_method: 'ai_ready',
          inputs: [],
          outputs: [],
        },
      },
    });
    expect(invalid.json().valid).toBe(false);

    const assembled = await app.inject({
      method: 'POST',
      url: '/api/templates',
      payload: {
        template: {
          schema: 'workflow-template/v1',
          id: 'card-assembled',
          name: 'Card Assembled',
          revision: 1,
          nodes: [
            {
              id: 'analysis-draft',
              title: 'Analysis Draft',
              pass_method: 'ai_ready',
              inputs: [],
              outputs: [{ path: 'artifacts/analysis.md', required: true }],
              ai: { agent: 'product-writer', prompt: 'Write the analysis.' },
              card: { id: 'analysis-draft', name: 'Analysis Draft', revision: 2 },
            },
            {
              id: 'review',
              title: 'Review',
              pass_method: 'review',
              inputs: [{ path: 'artifacts/analysis.md', required: true }],
              outputs: [],
              card: { id: 'review', name: 'Review', revision: 1 },
            },
          ],
          edges: [{ from: 'analysis-draft', to: 'review' }],
          rework: { review: 'analysis-draft' },
        },
      },
    });
    expect(assembled.statusCode).toBe(200);
    expect(assembled.json().nodes[0].card.id).toBe('analysis-draft');
    expect(assembled.json().nodes[0].ai.agent).toBe('product-writer');
  });

  it('validates templates and enforces optimistic concurrency', async () => {
    const { app } = await setup();
    const templates = await app.inject({ method: 'GET', url: '/api/templates' });
    expect(templates.json().templates.map((t: { id: string }) => t.id)).toContain(
      'requirements-development',
    );
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/templates/validate',
      payload: {
        schema: 'workflow-template/v1',
        id: 'invalid-template',
        name: 'Invalid',
        revision: 1,
        nodes: [
          { id: 'a', title: 'A', pass_method: 'ai_ready', inputs: [], outputs: [] },
          { id: 'b', title: 'B', pass_method: 'owner_submit', inputs: [], outputs: [] },
        ],
        edges: [{ from: 'a', to: 'b' }],
      },
    });
    expect(invalid.json().valid).toBe(false);
    const codes = invalid
      .json()
      .errors.map((e: { code: string }) => e.code);
    expect(codes).toContain('ai_ready_without_ai');

    const original = await app.inject({ method: 'GET', url: '/api/templates/requirements-development' });
    const template = original.json();
    const updated = await app.inject({
      method: 'PUT',
      url: '/api/templates/requirements-development',
      headers: header(template.revision),
      payload: { ...template, description: 'Updated description' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().revision).toBe(template.revision + 1);

    const stale = await app.inject({
      method: 'PUT',
      url: '/api/templates/requirements-development',
      headers: header(template.revision),
      payload: { ...template, description: 'Stale update' },
    });
    expect(stale.statusCode).toBe(409);
  });
});

async function getProjectPath(service: ProductService, projectId: string): Promise<string> {
  const projects = await service.listProjects();
  const found = projects.find((p) => p.id === projectId);
  if (!found) throw new Error(`project not found: ${projectId}`);
  return found.path;
}
