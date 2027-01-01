import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { SseEvent } from '@brook/contracts';
import { loadAppConfig, type ProductService } from '@brook/core';
import { buildApp } from '../src/app.js';
import { createService } from '../src/bootstrap.js';
import { SseHub } from '../src/sse.js';

interface Harness {
  app: FastifyInstance;
  service: ProductService;
  hub: SseHub;
  appDataDir: string;
  broadcasts: SseEvent[];
  close: () => Promise<void>;
}

const harnesses: Harness[] = [];

const WEBHOOK_SECRET = 'shhh';

const triggerChanged = (broadcasts: SseEvent[]) =>
  broadcasts.filter((event) => event.type === 'trigger.changed');
const projectChanged = (broadcasts: SseEvent[]) =>
  broadcasts.filter((event) => event.type === 'project.changed');

async function setup(): Promise<Harness> {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-triggers-api-'));
  const config = await loadAppConfig(appDataDir);
  const hub = new SseHub();
  const broadcasts: SseEvent[] = [];
  const originalBroadcast = hub.broadcast.bind(hub);
  hub.broadcast = (event: SseEvent, workspaceId: string) => {
    broadcasts.push(event);
    return originalBroadcast(event, workspaceId);
  };
  const { service } = await createService({
    appDataDir,
    config,
    hub,
    toolApiBase: 'http://127.0.0.1:1',
    log: () => undefined,
    trigger: { tickIntervalMs: 60_000, githubIngressEnabled: true, webhookSecret: WEBHOOK_SECRET },
  });
  const { app } = await buildApp({ service, hub });
  const harness: Harness = {
    app,
    service,
    hub,
    appDataDir,
    broadcasts,
    close: async () => {
      await app.close().catch(() => undefined);
      await service.shutdown().catch(() => undefined);
      await rm(appDataDir, { recursive: true, force: true }).catch(() => undefined);
    },
  };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

const dailyPayload = {
  name: 'Daily review',
  description: 'Start the review workflow every morning',
  kind: 'schedule',
  kind_config: {
    schedule: {
      preset: 'daily',
      time: '09:00',
      timezone: 'Asia/Shanghai',
      overlap: 'skip',
      max_runs_per_hour: null,
    },
  },
  target: { type: 'workflow', id: 'requirements-development' },
};

const githubPayload = {
  name: 'PR review',
  kind: 'github',
  kind_config: {
    github: {
      repository: 'acme/payments',
      event: 'pull_request',
      action: null,
      filters: [],
      overlap: 'skip',
      max_runs_per_hour: null,
    },
  },
  target: { type: 'workflow', id: 'requirements-development' },
};

async function createTrigger(app: FastifyInstance, payload: unknown = dailyPayload) {
  const res = await app.inject({ method: 'POST', url: '/api/triggers', payload: payload as never });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; revision: number; next_fire_at: string | null };
}

function ifMatch(revision: number) {
  return { 'if-match': String(revision) };
}

describe('triggers API', () => {
  it('creates, reads, lists and deletes a trigger with SSE notifications', async () => {
    const harness = await setup();
    const empty = await harness.app.inject({ method: 'GET', url: '/api/triggers' });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ triggers: [], meta: { receives_events: true } });

    const created = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers',
      payload: dailyPayload,
    });
    expect(created.statusCode).toBe(201);
    const view = created.json();
    expect(view).toMatchObject({
      id: 'daily-review',
      name: 'Daily review',
      kind: 'schedule',
      enabled: true,
      revision: 1,
      timezone: 'Asia/Shanghai',
      schedule_summary: 'Every day at 09:00 (Asia/Shanghai)',
      receives_events: true,
      pending_scheduled_at: null,
      last_activity: null,
      target: { type: 'workflow', id: 'requirements-development', name: expect.any(String) },
    });
    expect(typeof view.next_fire_at).toBe('string');
    expect(new Date(view.next_fire_at as string).toISOString()).toBe(view.next_fire_at);
    // Exactly one change event per mutation — never one from the service *and* one from the route.
    expect(triggerChanged(harness.broadcasts)).toHaveLength(1);
    const changed = triggerChanged(harness.broadcasts)[0]!;
    expect(changed.triggerId).toBe('daily-review');
    expect(new Date(changed.at).toISOString()).toBe(changed.at);

    const detail = await harness.app.inject({ method: 'GET', url: '/api/triggers/daily-review' });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().kind_config.schedule.timezone).toBe('Asia/Shanghai');

    const listed = await harness.app.inject({ method: 'GET', url: '/api/triggers' });
    expect(listed.json().triggers).toHaveLength(1);

    const missing = await harness.app.inject({ method: 'GET', url: '/api/triggers/nope' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('not_found');

    const removed = await harness.app.inject({
      method: 'DELETE',
      url: '/api/triggers/daily-review',
      headers: ifMatch(1),
      payload: {},
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ ok: true });
    expect((await harness.app.inject({ method: 'GET', url: '/api/triggers' })).json().triggers).toEqual([]);
    expect(triggerChanged(harness.broadcasts)).toHaveLength(2);
    expect(triggerChanged(harness.broadcasts)[1]).toMatchObject({ triggerId: 'daily-review' });
  });

  it('rejects duplicate names with 409 and a field hint', async () => {
    const harness = await setup();
    await createTrigger(harness.app);
    const duplicate = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers',
      payload: { ...dailyPayload, name: 'daily review' },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error).toMatchObject({
      code: 'state_conflict',
      message: 'A trigger named “daily review” already exists.',
      details: { field: 'name', reason: 'name_conflict' },
    });
  });

  it('requires If-Match and rejects stale revisions with 412', async () => {
    const harness = await setup();
    await createTrigger(harness.app);
    const noHeader = await harness.app.inject({
      method: 'PUT',
      url: '/api/triggers/daily-review',
      payload: dailyPayload,
    });
    expect(noHeader.statusCode).toBe(400);
    expect(noHeader.json().error.code).toBe('bad_request');

    const stale = await harness.app.inject({
      method: 'PUT',
      url: '/api/triggers/daily-review',
      headers: ifMatch(5),
      payload: dailyPayload,
    });
    expect(stale.statusCode).toBe(412);
    expect(stale.json().error.code).toBe('revision_conflict');

    for (const [method, url] of [
      ['POST', '/api/triggers/daily-review/pause'],
      ['POST', '/api/triggers/daily-review/resume'],
      ['POST', '/api/triggers/daily-review/run-now'],
      ['DELETE', '/api/triggers/daily-review'],
    ] as const) {
      const res = await harness.app.inject({ method, url, headers: ifMatch(9), payload: {} });
      expect(res.statusCode).toBe(412);
    }
    // Nothing changed.
    const detail = (await harness.app.inject({ method: 'GET', url: '/api/triggers/daily-review' })).json();
    expect(detail.revision).toBe(1);
    expect(detail.enabled).toBe(true);
  });

  it('keeps enabled untouched when a paused trigger is edited', async () => {
    const harness = await setup();
    await createTrigger(harness.app);
    const paused = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers/daily-review/pause',
      headers: ifMatch(1),
      payload: {},
    });
    expect(paused.statusCode).toBe(200);
    expect(paused.json()).toMatchObject({ enabled: false, revision: 2, next_fire_at: null });

    const updated = await harness.app.inject({
      method: 'PUT',
      url: '/api/triggers/daily-review',
      headers: ifMatch(2),
      payload: { ...dailyPayload, name: 'Daily review (edited)' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({ enabled: false, next_fire_at: null, revision: 3 });

    const resumed = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers/daily-review/resume',
      headers: ifMatch(3),
      payload: {},
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().enabled).toBe(true);
    expect(typeof resumed.json().next_fire_at).toBe('string');
  });

  it('maps shape problems to 400 and semantic problems to 422 with details.field', async () => {
    const harness = await setup();
    const post = (payload: unknown) =>
      harness.app.inject({ method: 'POST', url: '/api/triggers', payload: payload as never });

    const unknownKey = await post({
      ...dailyPayload,
      kind_config: { schedule: { preset: 'daily', time: '09:00', timezone: 'UTC', prest: 'x' } },
    });
    expect(unknownKey.statusCode).toBe(400);
    expect(JSON.stringify(unknownKey.json().error.details.issues)).toContain('unrecognized_keys');

    const kindMismatch = await post({
      ...dailyPayload,
      kind: 'schedule',
      kind_config: { github: githubPayload.kind_config.github },
    });
    expect(kindMismatch.statusCode).toBe(422);
    expect(kindMismatch.json().error.details).toEqual({ field: 'kind_config', reason: 'kind_mismatch' });

    const neverRuns = await post({
      ...dailyPayload,
      kind_config: {
        schedule: { preset: 'custom', cron: '0 0 30 2 *', timezone: 'Asia/Shanghai' },
      },
    });
    expect(neverRuns.statusCode).toBe(422);
    expect(neverRuns.json().error).toMatchObject({
      code: 'business_precondition',
      message: 'This expression never runs.',
      details: { field: 'kind_config.schedule.cron', reason: 'never_runs' },
    });

    const emptyTime = await post({
      ...dailyPayload,
      kind_config: { schedule: { preset: 'daily', time: '', timezone: 'Asia/Shanghai' } },
    });
    expect(emptyTime.statusCode).toBe(422);
    expect(emptyTime.json().error.details).toEqual({
      field: 'kind_config.schedule.time',
      reason: 'time_required',
    });

    const badMinute = await post({
      ...dailyPayload,
      kind_config: { schedule: { preset: 'hourly', minute: 61, timezone: 'Asia/Shanghai' } },
    });
    expect(badMinute.statusCode).toBe(422);
    expect(badMinute.json().error.details).toEqual({
      field: 'kind_config.schedule.minute',
      reason: 'minute_invalid',
    });

    const badWeekday = await post({
      ...dailyPayload,
      kind_config: {
        schedule: { preset: 'weekly', weekday: 9, time: '09:00', timezone: 'Asia/Shanghai' },
      },
    });
    expect(badWeekday.statusCode).toBe(422);
    expect(badWeekday.json().error.details).toEqual({
      field: 'kind_config.schedule.weekday',
      reason: 'weekday_invalid',
    });

    const badTimezone = await post({
      ...dailyPayload,
      kind_config: { schedule: { preset: 'daily', time: '09:00', timezone: 'Mars/Phobos' } },
    });
    expect(badTimezone.statusCode).toBe(422);
    expect(badTimezone.json().error.details).toEqual({
      field: 'kind_config.schedule.timezone',
      reason: 'invalid_timezone',
    });

    const badRepo = await post({
      ...githubPayload,
      kind_config: { github: { ...githubPayload.kind_config.github, repository: 'not-a-repo' } },
    });
    expect(badRepo.statusCode).toBe(422);
    expect(badRepo.json().error.details).toEqual({
      field: 'kind_config.github.repository',
      reason: 'invalid_repository',
    });

    const emptyRepo = await post({
      ...githubPayload,
      kind_config: { github: { ...githubPayload.kind_config.github, repository: '' } },
    });
    expect(emptyRepo.statusCode).toBe(422);
    expect(emptyRepo.json().error.details.reason).toBe('repository_required');

    const missingTimezone = await post({
      ...dailyPayload,
      kind_config: { schedule: { preset: 'daily', time: '09:00' } },
    });
    expect(missingTimezone.statusCode).toBe(400);

    const missingTarget = await post({
      ...dailyPayload,
      target: { type: 'workflow', id: 'no-such-workflow' },
    });
    expect(missingTarget.statusCode).toBe(422);
    expect(missingTarget.json().error.details).toEqual({
      field: 'target.id',
      reason: 'target_missing',
    });

    // None of the rejected requests created anything.
    expect((await harness.app.inject({ method: 'GET', url: '/api/triggers' })).json().triggers).toEqual([]);
  });

  it('previews schedules, including never-runs and validation errors', async () => {
    const harness = await setup();
    const preview = (schedule: unknown) =>
      harness.app.inject({
        method: 'POST',
        url: '/api/triggers/preview-schedule',
        payload: { schedule } as never,
      });

    const ok = await preview({ preset: 'daily', time: '09:00', timezone: 'Asia/Shanghai' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      never_runs: false,
      schedule_cron: '0 9 * * *',
      summary: 'Every day at 09:00 (Asia/Shanghai)',
    });
    expect(typeof ok.json().next_fire_at).toBe('string');

    const never = await preview({ preset: 'custom', cron: '0 0 30 2 *', timezone: 'Asia/Shanghai' });
    expect(never.statusCode).toBe(200);
    expect(never.json()).toMatchObject({ next_fire_at: null, never_runs: true });

    const invalid = await preview({ preset: 'custom', cron: '61 * * * *', timezone: 'Asia/Shanghai' });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json().error.details).toEqual({
      field: 'kind_config.schedule.cron',
      reason: 'invalid_cron',
    });

    const emptyTime = await preview({ preset: 'daily', time: '', timezone: 'Asia/Shanghai' });
    expect(emptyTime.statusCode).toBe(422);
    expect(emptyTime.json().error.details).toEqual({
      field: 'kind_config.schedule.time',
      reason: 'time_required',
    });

    const emptyCron = await preview({ preset: 'custom', cron: '', timezone: 'Asia/Shanghai' });
    expect(emptyCron.statusCode).toBe(422);
    expect(emptyCron.json().error.details.reason).toBe('cron_required');

    const badMinute = await preview({ preset: 'hourly', minute: 61, timezone: 'Asia/Shanghai' });
    expect(badMinute.statusCode).toBe(422);
    expect(badMinute.json().error.details.reason).toBe('minute_invalid');

    const badWeekday = await preview({
      preset: 'weekly',
      weekday: 9,
      time: '09:00',
      timezone: 'Asia/Shanghai',
    });
    expect(badWeekday.statusCode).toBe(422);
    expect(badWeekday.json().error.details.reason).toBe('weekday_invalid');

    const missingTimezone = await preview({ preset: 'daily', time: '09:00' });
    expect(missingTimezone.statusCode).toBe(400);
  });

  it('runs a trigger now: creates and starts a project, records a manual row, keeps the trigger unchanged', async () => {
    const harness = await setup();
    await createTrigger(harness.app);
    const before = (await harness.app.inject({ method: 'GET', url: '/api/triggers/daily-review' })).json();

    const res = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers/daily-review/run-now',
      headers: ifMatch(1),
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.project_id).toBeTruthy();
    expect(body.activity).toMatchObject({
      outcome: 'created',
      source: 'manual',
      project_id: body.project_id,
    });
    expect(body.activity.project_status).toBeTruthy();
    expect(body.activity.reason).toBe('Manual run · Daily review');
    // create + run-now, one event each; the project's own start commit adds one more.
    expect(triggerChanged(harness.broadcasts)).toHaveLength(2);
    const projectEvents = projectChanged(harness.broadcasts).filter(
      (event) => event.projectId === body.project_id,
    );
    expect(projectEvents).toHaveLength(2);
    expect(projectEvents.filter((event) => event.at === body.activity.at)).toHaveLength(1);

    const project = await harness.app.inject({
      method: 'GET',
      url: `/api/projects/${body.project_id}`,
    });
    expect(project.statusCode).toBe(200);
    expect(project.json().project.id).toBe(body.project_id);

    const after = (await harness.app.inject({ method: 'GET', url: '/api/triggers/daily-review' })).json();
    expect(after.enabled).toBe(before.enabled);
    expect(after.next_fire_at).toBe(before.next_fire_at);
    expect(after.revision).toBe(before.revision);
    expect(after.last_activity).toMatchObject({ outcome: 'created', project_id: body.project_id });
  });

  it('serves activity with view filters, pagination and ordering', async () => {
    const harness = await setup();
    await createTrigger(harness.app);
    for (const [index, outcome] of (['skipped', 'created', 'filtered', 'skipped'] as const).entries()) {
      await harness.service.triggerActivity.append({
        trigger_id: 'daily-review',
        outcome,
        source: 'schedule',
        reason: `row-${index}`,
        project_id: outcome === 'created' ? 'prj_x' : null,
        at: `2026-01-0${index + 1}T00:00:00.000Z`,
      });
    }

    const all = await harness.app.inject({ method: 'GET', url: '/api/triggers/daily-review/activity' });
    expect(all.statusCode).toBe(200);
    expect(all.json().total).toBe(4);
    expect(all.json().activity.map((row: { reason: string }) => row.reason)).toEqual([
      'row-3',
      'row-2',
      'row-1',
      'row-0',
    ]);

    const asc = await harness.app.inject({
      method: 'GET',
      url: '/api/triggers/daily-review/activity?order=asc',
    });
    expect(asc.json().activity.map((row: { reason: string }) => row.reason)).toEqual([
      'row-0',
      'row-1',
      'row-2',
      'row-3',
    ]);

    const created = await harness.app.inject({
      method: 'GET',
      url: '/api/triggers/daily-review/activity?view=created',
    });
    expect(created.json().total).toBe(1);
    expect(created.json().activity[0].project_status).toBeNull();

    const notRun = await harness.app.inject({
      method: 'GET',
      url: '/api/triggers/daily-review/activity?view=not_run',
    });
    expect(notRun.json().total).toBe(3);

    const paged = await harness.app.inject({
      method: 'GET',
      url: '/api/triggers/daily-review/activity?limit=2&offset=0',
    });
    expect(paged.json().activity).toHaveLength(2);
    expect(paged.json().has_more).toBe(true);

    const badView = await harness.app.inject({
      method: 'GET',
      url: '/api/triggers/daily-review/activity?view=bogus',
    });
    expect(badView.statusCode).toBe(400);
    const badOrder = await harness.app.inject({
      method: 'GET',
      url: '/api/triggers/daily-review/activity?order=bogus',
    });
    expect(badOrder.statusCode).toBe(400);
  });

  it('deletes activity with the trigger but keeps projects created by it', async () => {
    const harness = await setup();
    await createTrigger(harness.app);
    const run = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers/daily-review/run-now',
      headers: ifMatch(1),
      payload: {},
    });
    const projectId = run.json().project_id as string;

    const removed = await harness.app.inject({
      method: 'DELETE',
      url: '/api/triggers/daily-review',
      headers: ifMatch(1),
      payload: {},
    });
    expect(removed.statusCode).toBe(200);
    expect((await harness.app.inject({ method: 'GET', url: `/api/projects/${projectId}` })).statusCode).toBe(200);
    const activityDir = path.join(harness.appDataDir, 'triggers-activity', 'events');
    expect(await readdir(activityDir)).toEqual([]);
  });

  it('evaluates GitHub deliveries end to end through the ingress', async () => {
    const harness = await setup();
    await createTrigger(harness.app, githubPayload);

    const payload = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/payments' },
      sender: { login: 'octocat' },
      pull_request: {
        number: 123,
        title: 'Add refund webhook',
        body: 'body',
        html_url: 'https://github.com/acme/payments/pull/123',
        labels: [{ name: 'needs-review' }],
        draft: false,
        merged: false,
        base: { ref: 'main' },
        head: { ref: 'feature/refunds' },
      },
    });
    const signature = `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(payload).digest('hex')}`;
    const deliver = (deliveryId: string, sig = signature) =>
      harness.service.ingestGithubDelivery({
        deliveryId,
        event: 'pull_request',
        signature: sig,
        rawBody: Buffer.from(payload),
        receivedAt: '2026-01-01T00:00:00.000Z',
      });

    const first = await deliver('delivery-1');
    expect(first).toEqual({ status: 202, body: { accepted: true, evaluated: 1 } });
    const rows = await harness.service.triggerActivity.list('pr-review');
    expect(rows.map((row) => row.outcome)).toEqual(['created']);
    const projectId = rows[0]!.project_id!;
    const eventFile = await readFile(
      path.join(harness.appDataDir, 'projects', projectId, 'workspace', 'inputs', 'trigger-event.json'),
      'utf8',
    );
    expect(JSON.parse(eventFile)).toMatchObject({
      schema: 'trigger-event/v1',
      untrusted: true,
      delivery_id: 'delivery-1',
      repository: 'acme/payments',
    });

    // A redelivery of the same delivery id never creates a second project.
    const second = await deliver('delivery-1');
    expect(second.status).toBe(202);
    const afterSecond = await harness.service.triggerActivity.list('pr-review');
    expect(afterSecond.map((row) => row.outcome)).toEqual(['created', 'duplicate']);

    // A bad signature is rejected and attributed to the matching trigger.
    const rejected = await deliver('delivery-2', 'sha256=deadbeef');
    expect(rejected.status).toBe(401);
    const afterRejected = await harness.service.triggerActivity.list('pr-review');
    expect(afterRejected.at(-1)).toMatchObject({
      outcome: 'failed',
      reason: 'Signature verification failed.',
      dedupe_key: null,
    });

    // A delivery for another repository is ignored without any activity row.
    const unknownRepository = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'other/repo' },
      pull_request: { number: 1, title: 'x' },
    });
    const unknownSignature = `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(unknownRepository).digest('hex')}`;
    const ignored = await harness.service.ingestGithubDelivery({
      deliveryId: 'delivery-3',
      event: 'pull_request',
      signature: unknownSignature,
      rawBody: Buffer.from(unknownRepository),
      receivedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(ignored).toEqual({ status: 202, body: { accepted: true, ignored: true } });
    expect((await harness.service.triggerActivity.list('pr-review')).length).toBe(3);
  });

  it('filters GitHub deliveries by event, action and filters', async () => {
    const harness = await setup();
    await createTrigger(harness.app, {
      ...githubPayload,
      name: 'Base main only',
      kind_config: {
        github: {
          repository: 'acme/payments',
          event: 'pull_request',
          action: 'opened',
          filters: [{ field: 'base_branch', operator: 'equals', value: 'main' }],
          overlap: 'parallel',
          max_runs_per_hour: null,
        },
      },
    });

    const deliver = async (deliveryId: string, body: unknown) => {
      const raw = JSON.stringify(body);
      const signature = `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex')}`;
      return harness.service.ingestGithubDelivery({
        deliveryId,
        event: 'pull_request',
        signature,
        rawBody: Buffer.from(raw),
        receivedAt: '2026-01-01T00:00:00.000Z',
      });
    };

    await deliver('d-action', {
      action: 'closed',
      repository: { full_name: 'acme/payments' },
      pull_request: { number: 1, title: 'x', base: { ref: 'main' }, head: { ref: 'f' } },
    });
    await deliver('d-filter', {
      action: 'opened',
      repository: { full_name: 'acme/payments' },
      pull_request: { number: 2, title: 'x', base: { ref: 'develop' }, head: { ref: 'f' } },
    });
    await deliver('d-match', {
      action: 'opened',
      repository: { full_name: 'acme/payments' },
      pull_request: { number: 3, title: 'x', base: { ref: 'main' }, head: { ref: 'f' } },
    });

    const rows = await harness.service.triggerActivity.list('base-main-only');
    expect(rows.map((row) => row.outcome)).toEqual(['filtered', 'filtered', 'created']);
    expect(rows[0]?.reason).toBe('Action "closed" did not match "opened".');
    expect(rows[1]?.reason).toBe('Filter "Base branch equals main" did not match.');
  });

  it('records paused deliveries, rate limits and keeps the event file read-only through the API', async () => {
    const harness = await setup();
    await createTrigger(harness.app, {
      ...githubPayload,
      name: 'Limited',
      kind_config: {
        github: {
          ...githubPayload.kind_config.github,
          overlap: 'parallel',
          max_runs_per_hour: 1,
        },
      },
    });
    const raw = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/payments' },
      pull_request: { number: 1, title: 'x', base: { ref: 'main' }, head: { ref: 'f' } },
    });
    const signature = `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex')}`;
    const deliver = (deliveryId: string) =>
      harness.service.ingestGithubDelivery({
        deliveryId,
        event: 'pull_request',
        signature,
        rawBody: Buffer.from(raw),
        receivedAt: '2026-01-01T00:00:00.000Z',
      });

    await deliver('d-1');
    await deliver('d-2');
    const rows = await harness.service.triggerActivity.list('limited');
    expect(rows.map((row) => row.outcome)).toEqual(['created', 'rate_limited']);

    // The event file cannot be overwritten through the project files API.
    const projectId = rows[0]!.project_id!;
    const write = await harness.app.inject({
      method: 'PUT',
      url: `/api/projects/${projectId}/files/content`,
      payload: { path: 'inputs/trigger-event.json', content: 'tampered' },
    });
    expect(write.statusCode).toBe(409);

    // A paused trigger still records the delivery but creates nothing.
    await createTrigger(harness.app, { ...githubPayload, name: 'Paused one' });
    const paused = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers/paused-one/pause',
      headers: ifMatch(1),
      payload: {},
    });
    expect(paused.statusCode).toBe(200);
    await deliver('d-3');
    const pausedRows = await harness.service.triggerActivity.list('paused-one');
    expect(pausedRows.map((row) => row.outcome)).toEqual(['paused']);
    expect(pausedRows[0]?.reason).toBe('Trigger is paused.');
  });

  it('exposes trigger metadata and never registers a webhook route', async () => {
    const harness = await setup();
    const listed = await harness.app.inject({ method: 'GET', url: '/api/triggers' });
    expect(listed.json().meta).toEqual({ receives_events: true });
    const webhook = await harness.app.inject({
      method: 'POST',
      url: ['/api/triggers/github', 'webhook'].join('/'),
      payload: {},
    });
    expect(webhook.statusCode).toBe(404);
  });

  it('emits exactly one SSE event per trigger mutation', async () => {
    const harness = await setup();
    await createTrigger(harness.app);
    expect(triggerChanged(harness.broadcasts)).toHaveLength(1);
    expect(projectChanged(harness.broadcasts)).toHaveLength(0);

    const put = await harness.app.inject({
      method: 'PUT',
      url: '/api/triggers/daily-review',
      headers: ifMatch(1),
      payload: { ...dailyPayload, name: 'Daily review (edited)' },
    });
    expect(put.statusCode).toBe(200);
    expect(triggerChanged(harness.broadcasts)).toHaveLength(2);

    const pause = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers/daily-review/pause',
      headers: ifMatch(2),
      payload: {},
    });
    expect(pause.statusCode).toBe(200);
    expect(triggerChanged(harness.broadcasts)).toHaveLength(3);

    const resume = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers/daily-review/resume',
      headers: ifMatch(3),
      payload: {},
    });
    expect(resume.statusCode).toBe(200);
    expect(triggerChanged(harness.broadcasts)).toHaveLength(4);

    const run = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers/daily-review/run-now',
      headers: ifMatch(4),
      payload: {},
    });
    expect(run.statusCode).toBe(200);
    expect(triggerChanged(harness.broadcasts)).toHaveLength(5);
    // One `project.changed` from the trigger path (stamped with the run's own
    // `at`), plus the project actor's start commit — never a second route event.
    const projectEvents = projectChanged(harness.broadcasts);
    expect(projectEvents).toHaveLength(2);
    expect(projectEvents.filter((event) => event.at === run.json().activity.at)).toHaveLength(1);

    const removed = await harness.app.inject({
      method: 'DELETE',
      url: '/api/triggers/daily-review',
      headers: ifMatch(4),
      payload: {},
    });
    expect(removed.statusCode).toBe(200);
    expect(triggerChanged(harness.broadcasts)).toHaveLength(6);

    for (const event of triggerChanged(harness.broadcasts)) {
      expect(event.triggerId).toBe('daily-review');
      expect(new Date(event.at).toISOString()).toBe(event.at);
    }
  });

  it('rejects trigger ids that cannot name a trigger file (encoded path traversal)', async () => {
    const harness = await setup();
    await createTrigger(harness.app);

    // A trigger-shaped YAML outside `triggers/` must stay unreachable.
    const outside = path.join(harness.appDataDir, 'outside.yaml');
    await writeFile(outside, 'schema: trigger/v1\nid: outside\nname: Outside\n');

    const cases: Array<{ method: 'GET' | 'PUT' | 'DELETE' | 'POST'; url: string }> = [
      { method: 'GET', url: '/api/triggers/..%2F..%2Fetc%2Fpasswd' },
      { method: 'GET', url: '/api/triggers/..%2Foutside' },
      { method: 'PUT', url: '/api/triggers/..%2Foutside' },
      { method: 'DELETE', url: '/api/triggers/..%2Foutside' },
      { method: 'POST', url: '/api/triggers/..%2Foutside/pause' },
      { method: 'POST', url: '/api/triggers/..%2Foutside/resume' },
      { method: 'POST', url: '/api/triggers/..%2Foutside/run-now' },
      { method: 'GET', url: '/api/triggers/a%2Fb/activity' },
    ];
    for (const { method, url } of cases) {
      const res = await harness.app.inject({
        method,
        url,
        headers: ifMatch(1),
        ...(method === 'GET' ? {} : { payload: method === 'PUT' ? dailyPayload : {} }),
      });
      expect(res.statusCode, `${method} ${url}`).toBe(400);
      expect(res.json().error.code, `${method} ${url}`).toBe('bad_request');
    }

    // Nothing was read, deleted, created or written through the rejected ids.
    expect(await readFile(outside, 'utf8')).toContain('name: Outside');
    const listed = await harness.app.inject({ method: 'GET', url: '/api/triggers' });
    expect(listed.json().triggers.map((trigger: { id: string }) => trigger.id)).toEqual([
      'daily-review',
    ]);
    expect(await readdir(path.join(harness.appDataDir, 'triggers-activity', 'events'))).toEqual([]);
    expect(await readdir(path.join(harness.appDataDir, 'triggers-activity', 'claims'))).toEqual([]);
  });
});
