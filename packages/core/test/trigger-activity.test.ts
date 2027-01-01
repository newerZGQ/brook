import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TriggerActivityStore } from '../src/trigger-activity.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function setupStore(options: Partial<ConstructorParameters<typeof TriggerActivityStore>[0]> = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-trigger-activity-'));
  dirs.push(dir);
  const store = new TriggerActivityStore({ dir, ...options });
  await store.init();
  return { dir, store };
}

describe('TriggerActivityStore', () => {
  it('appends rows and lists them in ascending time order', async () => {
    const { store } = await setupStore();
    await store.append({ trigger_id: 't1', outcome: 'created', source: 'schedule', at: '2026-01-01T00:00:00.000Z', project_id: 'prj_1' });
    await store.append({ trigger_id: 't1', outcome: 'skipped', source: 'schedule', at: '2026-01-02T00:00:00.000Z' });
    await store.append({ trigger_id: 't2', outcome: 'created', source: 'manual', at: '2026-01-01T01:00:00.000Z' });
    const rows = await store.list('t1');
    expect(rows.map((row) => row.outcome)).toEqual(['created', 'skipped']);
    expect(rows[0]?.id).toMatch(/^tga_/);
    expect(await store.list('missing')).toEqual([]);
  });

  it('last() reads only the tail and lastCreated() ignores non-created rows', async () => {
    const { store } = await setupStore();
    await store.append({ trigger_id: 't1', outcome: 'created', source: 'schedule', at: '2026-01-01T00:00:00.000Z', project_id: 'prj_1' });
    await store.append({ trigger_id: 't1', outcome: 'skipped', source: 'schedule', at: '2026-01-01T01:00:00.000Z' });
    await store.append({ trigger_id: 't1', outcome: 'rate_limited', source: 'schedule', at: '2026-01-01T02:00:00.000Z' });

    expect((await store.last('t1'))?.outcome).toBe('rate_limited');
    const created = await store.lastCreated('t1');
    expect(created?.outcome).toBe('created');
    expect(created?.project_id).toBe('prj_1');
  });

  it('lastCreated() falls back to a full scan when the tail is filled with other rows', async () => {
    const { store } = await setupStore();
    await store.append({ trigger_id: 't1', outcome: 'created', source: 'schedule', at: '2026-01-01T00:00:00.000Z', project_id: 'prj_1' });
    for (let index = 0; index < 60; index += 1) {
      await store.append({
        trigger_id: 't1',
        outcome: 'skipped',
        source: 'schedule',
        at: `2026-01-01T01:${String(index).padStart(2, '0')}:00.000Z`,
        reason: 'x'.repeat(200),
      });
    }
    const created = await store.lastCreated('t1');
    expect(created?.project_id).toBe('prj_1');
  });

  it('lastCreated() returns null when nothing was ever created', async () => {
    const { store } = await setupStore();
    await store.append({ trigger_id: 't1', outcome: 'skipped', source: 'schedule' });
    expect(await store.lastCreated('t1')).toBeNull();
  });

  it('claims a dedupe key exactly once', async () => {
    const { store } = await setupStore();
    const [first, second] = await Promise.all([
      store.claim('t1', '2026-01-01T01:00:00.000Z'),
      store.claim('t1', '2026-01-01T01:00:00.000Z'),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(await store.hasClaim('t1', '2026-01-01T01:00:00.000Z')).toBe(true);
    expect(await store.claim('t1', '2026-01-02T01:00:00.000Z')).toBe(true);
  });

  it('counts created rows inside a window and ignores manual runs', async () => {
    const { store } = await setupStore();
    const from = Date.parse('2026-01-01T00:00:00.000Z');
    const to = Date.parse('2026-01-01T01:00:00.000Z');
    await store.append({ trigger_id: 't1', outcome: 'created', source: 'schedule', at: '2026-01-01T00:10:00.000Z', project_id: 'p1' });
    await store.append({ trigger_id: 't1', outcome: 'created', source: 'manual', at: '2026-01-01T00:20:00.000Z', project_id: 'p2' });
    await store.append({ trigger_id: 't1', outcome: 'skipped', source: 'schedule', at: '2026-01-01T00:30:00.000Z' });
    await store.append({ trigger_id: 't1', outcome: 'created', source: 'schedule', at: '2026-01-01T01:10:00.000Z', project_id: 'p3' });
    expect(await store.countCreated('t1', from, to)).toBe(1);
  });

  it('orphan / deferred claims respect the grace period and the activity window', async () => {
    const { dir, store } = await setupStore({ claimGraceMs: 120_000, maxEventsPerTrigger: 4, truncateSlack: 0 });
    await store.claim('t1', 'key-1');
    const claimFile = path.join(dir, 'claims', 't1', (await readdir(path.join(dir, 'claims', 't1')))[0]!);
    const nowMs = Date.parse('2026-01-01T12:00:00.000Z');

    // Fresh claim: inside the grace period, so it is deferred, not orphaned.
    await utimes(claimFile, new Date(nowMs - 10_000), new Date(nowMs - 10_000));
    expect(await store.orphanClaims('t1', { nowMs })).toEqual([]);
    expect(await store.deferredClaims('t1', { nowMs })).toEqual(['key-1']);

    // Past the grace period: now it is a real orphan.
    await utimes(claimFile, new Date(nowMs - 200_000), new Date(nowMs - 200_000));
    const orphans = await store.orphanClaims('t1', { nowMs });
    expect(orphans.map((orphan) => orphan.dedupeKey)).toEqual(['key-1']);
    expect(await store.deferredClaims('t1', { nowMs })).toEqual([]);

    // A claim older than the visible activity window is never judged.
    for (let index = 0; index < 5; index += 1) {
      await store.append({
        trigger_id: 't1',
        outcome: 'created',
        source: 'schedule',
        at: `2026-01-01T${String(index + 1).padStart(2, '0')}:00:00.000Z`,
        project_id: `p${index}`,
      });
    }
    expect(await store.claimWindowFloor('t1')).toBe(Date.parse('2026-01-01T02:00:00.000Z'));
    // The claim predates the visible activity window: never judged an orphan.
    const beforeFloor = new Date(Date.parse('2026-01-01T00:30:00.000Z'));
    await utimes(claimFile, beforeFloor, beforeFloor);
    expect(await store.orphanClaims('t1', { nowMs })).toEqual([]);
  });

  it('prunes expired claims and caps the directory', async () => {
    const { dir, store } = await setupStore({ maxClaimsPerTrigger: 3 });
    for (const key of ['a', 'b', 'c', 'd', 'e']) await store.claim('t1', key);
    const claimDir = path.join(dir, 'claims', 't1');
    const files = await readdir(claimDir);
    const nowMs = Date.parse('2026-01-01T12:00:00.000Z');
    for (let index = 0; index < files.length; index += 1) {
      const at = new Date(nowMs - 5_000 + index * 1000);
      await utimes(path.join(claimDir, files[index]!), at, at);
    }
    const result = await store.pruneClaims('t1', { nowMs });
    expect(result.removed).toBe(2);
    expect(result.kept).toBe(3);
    expect(await readdir(claimDir)).toHaveLength(3);
  });

  it('truncates only after the slack window is exceeded and keeps the newest rows', async () => {
    const { dir, store } = await setupStore({ maxEventsPerTrigger: 5, truncateSlack: 2 });
    for (let index = 0; index < 7; index += 1) {
      await store.append({
        trigger_id: 't1',
        outcome: 'skipped',
        source: 'schedule',
        at: `2026-01-01T00:${String(index).padStart(2, '0')}:00.000Z`,
      });
    }
    const raw = await readFile(path.join(dir, 'events', 't1.jsonl'), 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(7);
    const eighth = await store.append({
      trigger_id: 't1',
      outcome: 'skipped',
      source: 'schedule',
      at: '2026-01-01T00:08:00.000Z',
    });
    expect(eighth.outcome).toBe('skipped');
    const after = (await readFile(path.join(dir, 'events', 't1.jsonl'), 'utf8')).trim().split('\n');
    expect(after).toHaveLength(5);
    const rows = await store.list('t1');
    expect(rows[0]?.at).toBe('2026-01-01T00:03:00.000Z');
  });

  it('rebuilds its line counter from existing files and deletes a trigger completely', async () => {
    const { dir, store } = await setupStore({ maxEventsPerTrigger: 5, truncateSlack: 0 });
    await store.append({ trigger_id: 't1', outcome: 'created', source: 'schedule' });
    await store.claim('t1', 'k1');
    const reopened = new TriggerActivityStore({ dir, maxEventsPerTrigger: 5, truncateSlack: 0 });
    await reopened.init();
    for (let index = 0; index < 5; index += 1) {
      await reopened.append({ trigger_id: 't1', outcome: 'skipped', source: 'schedule' });
    }
    expect((await reopened.list('t1')).length).toBeLessThanOrEqual(6);

    await reopened.deleteTrigger('t1');
    expect(await reopened.list('t1')).toEqual([]);
    expect(await reopened.listTriggerIdsWithClaims()).toEqual([]);
  });

  it('lists trigger ids that still own claim files', async () => {
    const { store } = await setupStore();
    await store.claim('t1', 'k1');
    await store.claim('t2', 'k2');
    expect(await store.listTriggerIdsWithClaims()).toEqual(['t1', 't2']);
  });

  it('skips corrupt activity lines and keeps reading', async () => {
    const { dir, store } = await setupStore();
    await store.append({ trigger_id: 't1', outcome: 'created', source: 'schedule' });
    await writeFile(path.join(dir, 'events', 't1.jsonl'), '{not json}\n', { flag: 'a' });
    await store.append({ trigger_id: 't1', outcome: 'skipped', source: 'schedule' });
    expect((await store.list('t1')).map((row) => row.outcome)).toEqual(['created', 'skipped']);
  });

  it('rejects ids that would leave the activity directory', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'brook-trigger-activity-escape-'));
    dirs.push(root);
    const store = new TriggerActivityStore({ dir: path.join(root, 'triggers-activity') });
    await store.init();
    // Paths these ids would reach if they were joined unchecked.
    const outsideFile = path.join(root, 'outside.jsonl');
    await writeFile(outsideFile, '{"keep":true}\n');
    const victim = path.join(root, 'victim');
    await mkdir(victim, { recursive: true });
    await writeFile(path.join(victim, 'keep.txt'), 'ok');

    for (const id of ['../../outside', '../../victim', 'a/b', '..%2F..%2Foutside', '']) {
      await expect(store.list(id), id).rejects.toMatchObject({ code: 'not_found', httpStatus: 404 });
      await expect(store.claim(id, 'key'), id).rejects.toMatchObject({
        code: 'not_found',
        httpStatus: 404,
      });
      await expect(store.pruneClaims(id), id).rejects.toMatchObject({ code: 'not_found' });
      await expect(store.orphanClaims(id), id).rejects.toMatchObject({ code: 'not_found' });
      await expect(store.deferredClaims(id), id).rejects.toMatchObject({ code: 'not_found' });
      await expect(store.deleteTrigger(id), id).rejects.toMatchObject({ code: 'not_found' });
    }

    expect(await readFile(outsideFile, 'utf8')).toBe('{"keep":true}\n');
    await expect(stat(path.join(victim, 'keep.txt'))).resolves.toBeTruthy();
  });
});
