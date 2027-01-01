import { readdir, utimes } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTriggerHarness, dailyScheduleInput, githubInput, type TriggerHarness } from './trigger-harness.js';

const harnesses: TriggerHarness[] = [];

async function setup(options: Parameters<typeof createTriggerHarness>[0] = {}) {
  const harness = await createTriggerHarness({
    now: '2026-01-02T00:59:00.000Z',
    ...options,
  });
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

const DUE = '2026-01-02T01:00:00.000Z'; // 09:00 Asia/Shanghai
const NEXT = '2026-01-03T01:00:00.000Z';

async function seedDaily(harness: TriggerHarness, overrides: Record<string, unknown> = {}) {
  const trigger = await harness.seed({
    ...dailyScheduleInput,
    kind_config: {
      schedule: {
        preset: 'daily',
        time: '09:00',
        timezone: 'Asia/Shanghai',
        overlap: 'skip',
        max_runs_per_hour: null,
        ...(overrides.schedule as Record<string, unknown> | undefined),
      },
    },
    ...(overrides.name ? { name: overrides.name as string } : {}),
  });
  await harness.library.setRuntimeState(trigger.id, { next_fire_at: DUE });
  return (await harness.library.get(trigger.id));
}

describe('TriggerScheduler', () => {
  it('fires a due point once and advances next_fire_at', async () => {
    const harness = await setup();
    const trigger = await seedDaily(harness);
    harness.setNow('2026-01-02T01:00:05.000Z');
    const summary = await harness.scheduler.tick();
    expect(summary.created).toBe(1);
    expect(summary.evaluated).toBe(1);
    const rows = await harness.activity.list(trigger.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe('created');
    expect(rows[0]?.scheduled_at).toBe(DUE);
    const reloaded = await harness.library.get(trigger.id);
    expect(reloaded.next_fire_at).toBe(NEXT);
    // Runtime writes never bump the definition revision.
    expect(reloaded.revision).toBe(1);
    expect(harness.projects.size).toBe(1);

    // A second tick at the same instant does nothing (idempotent point).
    const again = await harness.scheduler.tick();
    expect(again.evaluated).toBe(0);
    expect(harness.projects.size).toBe(1);
  });

  it('records a missed point instead of running it when the coordinator was offline', async () => {
    const harness = await setup();
    const trigger = await seedDaily(harness);
    harness.setNow('2026-01-05T00:00:00.000Z');
    const summary = await harness.scheduler.tick();
    expect(summary.missed).toBe(1);
    expect(harness.projects.size).toBe(0);
    const rows = await harness.activity.list(trigger.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe('skipped');
    expect(rows[0]?.reason).toBe(
      'Missed while the coordinator was offline: scheduled for 2026-01-02 09:00 (Asia/Shanghai).',
    );
    const reloaded = await harness.library.get(trigger.id);
    expect(Date.parse(reloaded.next_fire_at!)).toBeGreaterThan(Date.parse('2026-01-05T00:00:00.000Z'));
  });

  it('does not fire disabled or github triggers', async () => {
    const harness = await setup();
    const paused = await harness.seed({
      ...dailyScheduleInput,
      name: 'Paused daily',
    });
    await harness.library.setEnabled(paused.id, false, 1);
    const github = await harness.seed({ ...githubInput });
    expect(github.next_fire_at).toBeNull();

    harness.setNow('2026-01-02T01:00:05.000Z');
    const summary = await harness.scheduler.tick();
    expect(summary.evaluated).toBe(0);
    expect(harness.projects.size).toBe(0);
    expect((await harness.library.get(paused.id)).next_fire_at).toBeNull();
  });

  it('enqueues a buffer_one run and drains it on the next tick', async () => {
    const harness = await setup();
    const trigger = await seedDaily(harness, { schedule: { overlap: 'buffer_one' } });
    harness.setNow('2026-01-02T01:00:05.000Z');
    const first = await harness.scheduler.tick();
    expect(first.created).toBe(1);
    expect(harness.projects.size).toBe(1);

    // The previous project is still running, so the next point is queued.
    const queuedPoint = '2026-01-03T01:00:00.000Z';
    await harness.library.setRuntimeState(trigger.id, { next_fire_at: queuedPoint });
    harness.setNow('2026-01-03T01:00:05.000Z');
    const second = await harness.scheduler.tick();
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(1);
    expect(harness.projects.size).toBe(1);
    let reloaded = await harness.library.get(trigger.id);
    expect(reloaded.pending_scheduled_at).toBe(queuedPoint);
    expect(reloaded.next_fire_at).toBe('2026-01-04T01:00:00.000Z');
    // Enqueue wrote no claim and no extra activity row.
    expect(await harness.activity.hasClaim(trigger.id, queuedPoint)).toBe(false);
    expect((await harness.activity.list(trigger.id)).map((row) => row.outcome)).toEqual(['created']);

    // Once the previous project is terminal the queued point drains exactly once.
    harness.projects.get('prj_1')!.status = 'passed';
    harness.setNow('2026-01-03T01:01:00.000Z');
    const third = await harness.scheduler.tick();
    expect(third.created).toBe(1);
    reloaded = await harness.library.get(trigger.id);
    expect(reloaded.pending_scheduled_at).toBeNull();
    const rows = await harness.activity.list(trigger.id);
    expect(rows.map((row) => row.outcome)).toEqual(['created', 'created']);
    expect(rows[1]?.reason).toBe('Queued run · 2026-01-03 09:00 (Asia/Shanghai)');
    expect(harness.projects.size).toBe(2);

    // No duplicate row for the same queued point.
    const fourth = await harness.scheduler.tick();
    expect(fourth.evaluated).toBe(0);
    expect(
      (await harness.activity.list(trigger.id)).filter((row) => row.outcome === 'created'),
    ).toHaveLength(2);
  });

  it('drops a queued point that missed the grace window and explains both misses', async () => {
    const harness = await setup();
    const trigger = await seedDaily(harness, { schedule: { overlap: 'buffer_one' } });
    harness.setNow('2026-01-02T01:00:05.000Z');
    await harness.scheduler.tick();
    const queuedPoint = '2026-01-03T01:00:00.000Z';
    await harness.library.setRuntimeState(trigger.id, { next_fire_at: queuedPoint });
    harness.setNow('2026-01-03T01:00:05.000Z');
    await harness.scheduler.tick();
    expect((await harness.library.get(trigger.id)).pending_scheduled_at).toBe(queuedPoint);

    harness.setNow('2026-01-06T01:00:05.000Z');
    const summary = await harness.scheduler.tick();
    expect(summary.created).toBe(0);
    expect(harness.projects.size).toBe(1);
    const rows = (await harness.activity.list(trigger.id)).filter((row) => row.outcome === 'skipped');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.reason).toMatch(/^Queued run was missed while the coordinator was offline:/);
    expect(rows[1]?.reason).toMatch(/^Missed while the coordinator was offline:/);
    expect(await harness.activity.hasClaim(trigger.id, queuedPoint)).toBe(false);
    const reloaded = await harness.library.get(trigger.id);
    expect(reloaded.pending_scheduled_at).toBeNull();
    expect(Date.parse(reloaded.next_fire_at!)).toBeGreaterThan(Date.parse('2026-01-06T01:00:05.000Z'));
  });

  it('runs one point and folds the points it skipped over after a short stall', async () => {
    const harness = await setup({ now: '2026-01-02T00:59:00.000Z' });
    const trigger = await harness.seed({
      ...dailyScheduleInput,
      name: 'Every minute',
      kind_config: {
        schedule: {
          preset: 'custom',
          cron: '* * * * *',
          timezone: 'UTC',
          overlap: 'skip',
          max_runs_per_hour: null,
        },
      },
    });
    await harness.library.setRuntimeState(trigger.id, { next_fire_at: '2026-01-02T01:00:00.000Z' });
    // 110s after the due point: inside the 120s grace window.
    harness.setNow('2026-01-02T01:01:50.000Z');
    const summary = await harness.scheduler.tick();
    expect(summary.created).toBe(1);
    expect(harness.projects.size).toBe(1);
    const rows = await harness.activity.list(trigger.id);
    expect(rows.map((row) => row.outcome)).toEqual(['created', 'skipped']);
    expect(rows[1]?.reason).toMatch(/^Missed while the coordinator was offline:/);
    const reloaded = await harness.library.get(trigger.id);
    expect(Date.parse(reloaded.next_fire_at!)).toBeGreaterThan(Date.parse(harness.clock.now));
  });

  it('evaluates multiple triggers at the same instant independently', async () => {
    const harness = await setup();
    const first = await seedDaily(harness, { name: 'First daily' });
    const second = await seedDaily(harness, { name: 'Second daily' });
    harness.setNow('2026-01-02T01:00:05.000Z');
    const summary = await harness.scheduler.tick();
    expect(summary.created).toBe(2);
    expect(harness.projects.size).toBe(2);
    expect((await harness.activity.list(first.id))[0]?.outcome).toBe('created');
    expect((await harness.activity.list(second.id))[0]?.outcome).toBe('created');
  });

  it('starts one interval even when start() is called twice, and stops cleanly', async () => {
    const harness = await setup({ tickIntervalMs: 5 });
    const trigger = await seedDaily(harness);
    harness.setNow('2026-01-02T01:00:05.000Z');
    harness.scheduler.start();
    harness.scheduler.start();
    await new Promise((resolve) => setTimeout(resolve, 60));
    await harness.scheduler.stop();
    expect((await harness.activity.list(trigger.id)).filter((row) => row.outcome === 'created')).toHaveLength(1);
    const before = (await harness.activity.list(trigger.id)).length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await harness.activity.list(trigger.id)).length).toBe(before);
  });

  it('reconciles an interrupted claim after the grace period exactly once', async () => {
    const harness = await setup({ now: '2026-01-02T01:00:05.000Z' });
    const trigger = await seedDaily(harness);
    // Simulate a crash right after the claim was written.
    expect(await harness.activity.claim(trigger.id, DUE)).toBe(true);
    const claimDir = path.join(harness.root, 'triggers-activity', 'claims', trigger.id);
    const claimedAt = new Date('2026-01-02T01:00:05.000Z');
    for (const file of await readdir(claimDir)) {
      await utimes(path.join(claimDir, file), claimedAt, claimedAt);
    }

    // Restart within the grace window: reconcile must not add a row yet.
    harness.setNow('2026-01-02T01:00:30.000Z');
    await harness.scheduler.reconcile();
    expect(await harness.activity.list(trigger.id)).toHaveLength(0);

    // After the grace period the next tick records the interruption once.
    harness.setNow('2026-01-02T01:05:00.000Z');
    await harness.scheduler.tick();
    let rows = await harness.activity.list(trigger.id);
    const failed = rows.filter((row) => row.outcome === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.reason).toBe('Interrupted before the run was recorded.');
    expect(failed[0]?.dedupe_key).toBe(DUE);

    await harness.scheduler.tick();
    rows = await harness.activity.list(trigger.id);
    expect(rows.filter((row) => row.outcome === 'failed')).toHaveLength(1);
    // The claim still prevents a second project for the same point.
    expect(harness.projects.size).toBe(0);
  });

  it('prunes old claims and covers github and paused triggers too', async () => {
    const harness = await setup({ now: '2026-01-02T01:00:05.000Z' });
    const github = await harness.seed({ ...githubInput });
    const paused = await harness.seed({ ...dailyScheduleInput, name: 'Paused daily' });
    await harness.library.setEnabled(paused.id, false, 1);
    await harness.activity.claim(github.id, 'delivery-old');
    await harness.activity.claim(paused.id, 'key-old');
    const old = new Date(Date.parse('2025-12-01T00:00:00.000Z'));
    for (const triggerId of [github.id, paused.id]) {
      const dir = path.join(harness.root, 'triggers-activity', 'claims', triggerId);
      for (const file of await readdir(dir)) await utimes(path.join(dir, file), old, old);
    }

    await harness.scheduler.tick();
    for (const triggerId of [github.id, paused.id]) {
      expect(
        await readdir(path.join(harness.root, 'triggers-activity', 'claims', triggerId)),
      ).toEqual([]);
    }
  });

  it('repairs a missing next_fire_at on reconcile without firing immediately', async () => {
    const harness = await setup({ now: '2026-01-02T00:30:00.000Z' });
    const trigger = await harness.seed({ ...dailyScheduleInput, name: 'Fresh daily' });
    expect((await harness.library.get(trigger.id)).next_fire_at).toBeNull();
    await harness.scheduler.reconcile();
    const repaired = await harness.library.get(trigger.id);
    expect(repaired.next_fire_at).toBe(DUE);
    const summary = await harness.scheduler.tick();
    expect(summary.evaluated).toBe(0);
  });
});
