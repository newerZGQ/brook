import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TRIGGER_ID_PATTERN,
  TriggerLibrary,
  assertTriggerId,
  type TriggerWriteInput,
} from '../src/trigger-library.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function setupLibrary(now?: () => string) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-triggers-'));
  dirs.push(dir);
  const logs: Array<{ message: string; details?: Record<string, unknown> }> = [];
  const library = new TriggerLibrary({
    dir,
    ...(now ? { now } : {}),
    log: (message, details) => logs.push({ message, ...(details ? { details } : {}) }),
  });
  await library.init();
  return { dir, library, logs };
}

const daily: TriggerWriteInput = {
  name: 'Daily review',
  description: 'Start the review workflow every morning',
  kind: 'schedule',
  kind_config: {
    schedule: { preset: 'daily', time: '09:00', timezone: 'Asia/Shanghai', overlap: 'skip', max_runs_per_hour: null },
  },
  target: { type: 'workflow', id: 'requirements-development' },
};

describe('TriggerLibrary', () => {
  it('creates, reads back and lists triggers with revision 1', async () => {
    const { dir, library } = await setupLibrary(() => '2026-01-01T08:00:00.000Z');
    const created = await library.create(daily);
    expect(created.id).toBe('daily-review');
    expect(created.revision).toBe(1);
    expect(created.enabled).toBe(true);
    expect(created.created_at).toBe('2026-01-01T08:00:00.000Z');
    expect(created.next_fire_at).toBeNull();
    expect(created.schema).toBe('trigger/v1');

    const restarted = new TriggerLibrary({ dir });
    await restarted.init();
    const listed = await restarted.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe('Daily review');
    expect((await restarted.get(created.id)).kind_config.schedule?.timezone).toBe('Asia/Shanghai');
  });

  it('rejects a duplicate name with a 409 conflict', async () => {
    const { library } = await setupLibrary();
    await library.create(daily);
    await expect(library.create({ ...daily, name: 'daily review' })).rejects.toMatchObject({
      code: 'state_conflict',
      httpStatus: 409,
      message: 'A trigger named “daily review” already exists.',
    });
    expect(await library.list()).toHaveLength(1);
  });

  it('rejects a stale revision with a 412', async () => {
    const { library } = await setupLibrary();
    const created = await library.create(daily);
    await expect(
      library.update(created.id, { ...daily, name: 'Renamed' }, 2),
    ).rejects.toMatchObject({ code: 'revision_conflict', httpStatus: 412 });
    await expect(library.remove(created.id, 5)).rejects.toMatchObject({ httpStatus: 412 });
    await expect(library.setEnabled(created.id, false, 9)).rejects.toMatchObject({
      httpStatus: 412,
    });
    expect((await library.get(created.id)).revision).toBe(1);
  });

  it('bumps revision and updated_at on definition edits but not on runtime state', async () => {
    let clock = '2026-01-01T08:00:00.000Z';
    const { library } = await setupLibrary(() => clock);
    const created = await library.create(daily);
    clock = '2026-01-02T08:00:00.000Z';
    const patched = await library.setRuntimeState(created.id, {
      next_fire_at: '2026-01-02T01:00:00.000Z',
    });
    expect(patched.revision).toBe(1);
    expect(patched.updated_at).toBe('2026-01-01T08:00:00.000Z');
    expect(patched.next_fire_at).toBe('2026-01-02T01:00:00.000Z');

    const updated = await library.update(
      created.id,
      { ...daily, description: 'edited' },
      1,
    );
    expect(updated.revision).toBe(2);
    expect(updated.updated_at).toBe('2026-01-02T08:00:00.000Z');
    expect(updated.created_at).toBe('2026-01-01T08:00:00.000Z');
    expect(updated.next_fire_at).toBeNull();
  });

  it('clears next_fire_at when disabled and keeps enabled on edit', async () => {
    const { library } = await setupLibrary();
    const created = await library.create(daily);
    await library.setRuntimeState(created.id, { next_fire_at: '2026-01-02T01:00:00.000Z' });
    const paused = await library.setEnabled(created.id, false, 1);
    expect(paused.enabled).toBe(false);
    expect(paused.next_fire_at).toBeNull();
    expect(paused.revision).toBe(2);

    // Editing never flips `enabled` back on.
    const updated = await library.update(created.id, { ...daily, name: 'Still paused' }, 2);
    expect(updated.enabled).toBe(false);
  });

  it('rejects a kind_config that does not match the kind and skips corrupt files', async () => {
    const { dir, library, logs } = await setupLibrary();
    await expect(
      library.create({ ...daily, kind_config: { github: { repository: 'a/b', event: 'pull_request', action: null, filters: [], overlap: 'skip', max_runs_per_hour: null } } }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    await writeFile(path.join(dir, 'broken.yaml'), 'schema: trigger/v1\nname: broken\n');
    const listed = await library.list();
    expect(listed).toEqual([]);
    expect(logs.some((entry) => entry.message === 'trigger library init failed')).toBe(true);
  });

  it('finds a trigger by name', async () => {
    const { library } = await setupLibrary();
    const created = await library.create(daily);
    expect((await library.findByName('Daily Review'))?.id).toBe(created.id);
    expect(await library.findByName('nope')).toBeUndefined();
  });

  it('rejects ids that cannot name a file before touching the filesystem', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'brook-triggers-escape-'));
    dirs.push(root);
    const dir = path.join(root, 'triggers');
    const library = new TriggerLibrary({ dir });
    await library.init();
    const outside = path.join(root, 'outside.yaml');
    await writeFile(outside, 'schema: trigger/v1\nid: outside\nname: Outside\n');

    expect(TRIGGER_ID_PATTERN.test('daily-review')).toBe(true);
    expect(TRIGGER_ID_PATTERN.test('../outside')).toBe(false);
    expect(() => assertTriggerId('..%2Foutside')).toThrowError(/trigger not found/);

    for (const id of ['../outside', '..%2Foutside', 'a/b', 'Daily Review', '']) {
      await expect(library.get(id), id).rejects.toMatchObject({
        code: 'not_found',
        httpStatus: 404,
      });
      await expect(library.update(id, daily), id).rejects.toMatchObject({
        code: 'not_found',
        httpStatus: 404,
      });
      await expect(library.setEnabled(id, false, 1), id).rejects.toMatchObject({
        code: 'not_found',
        httpStatus: 404,
      });
      await expect(library.setRuntimeState(id, { next_fire_at: null }), id).rejects.toMatchObject({
        code: 'not_found',
        httpStatus: 404,
      });
      await expect(library.remove(id, 1), id).rejects.toMatchObject({
        code: 'not_found',
        httpStatus: 404,
      });
    }

    // The file beside the library directory was never read or deleted.
    expect(await readFile(outside, 'utf8')).toContain('name: Outside');
    expect(await readdir(dir)).toEqual([]);
    expect((await readdir(root)).sort()).toEqual(['outside.yaml', 'triggers']);
  });
});
