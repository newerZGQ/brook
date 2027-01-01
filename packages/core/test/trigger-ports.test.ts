import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAttemptTools } from '../src/attempt-tools.js';
import { ProjectFiles, isReadOnlyPath } from '../src/workspace-files.js';
import { copyWorkspaceAssets } from '../src/workspace-migration.js';

const dirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('read-only paths', () => {
  it('protects records/ and the trigger event file for every external writer', () => {
    expect(isReadOnlyPath('records')).toBe(true);
    expect(isReadOnlyPath('records/plan.md')).toBe(true);
    expect(isReadOnlyPath('inputs/trigger-event.json')).toBe(true);
    expect(isReadOnlyPath('inputs/other.json')).toBe(false);
    expect(isReadOnlyPath('inputs/trigger-event.json.bak')).toBe(false);
  });

  it('rejects HTTP/agent writes but lets the system write the event file', async () => {
    const root = await tempDir('brook-files-');
    const files = new ProjectFiles(root);
    await mkdir(path.join(root, 'inputs'), { recursive: true });

    await expect(files.writeText('inputs/trigger-event.json', '{}')).rejects.toMatchObject({
      code: 'state_conflict',
    });
    await expect(files.writeText('records/plan.md', 'x')).rejects.toMatchObject({
      code: 'state_conflict',
    });

    await files.writeSystemFile('inputs/trigger-event.json', '{"schema":"trigger-event/v1"}');
    expect(await readFile(path.join(root, 'inputs', 'trigger-event.json'), 'utf8')).toBe(
      '{"schema":"trigger-event/v1"}',
    );

    // The privileged writer is not a general escape hatch.
    await expect(files.writeSystemFile('inputs/other.json', 'x')).rejects.toMatchObject({
      code: 'state_conflict',
    });
    await expect(files.writeSystemFile('records/plan.md', 'x')).rejects.toMatchObject({
      code: 'state_conflict',
    });

    const tools = createAttemptTools({ workspaceDir: root, inputs: [] });
    await expect(
      tools.tools.writeArtifact('inputs/trigger-event.json', 'x'),
    ).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(tools.tools.writeArtifact('records/plan.md', 'x')).rejects.toMatchObject({
      code: 'invalid_path',
    });
    // Ordinary artifacts stay writable.
    await tools.tools.writeArtifact('artifacts/report.md', 'ok');
    expect(await readFile(path.join(root, 'artifacts', 'report.md'), 'utf8')).toBe('ok');
  });
});

describe('copyWorkspaceAssets', () => {
  it('copies trigger definitions and strips their runtime fields', async () => {
    const source = await tempDir('brook-src-');
    const target = await tempDir('brook-dst-');
    await mkdir(path.join(source, 'triggers'), { recursive: true });
    await writeFile(
      path.join(source, 'triggers', 'daily-review.yaml'),
      [
        'schema: trigger/v1',
        'id: daily-review',
        'name: Daily review',
        'kind: schedule',
        'revision: 3',
        'next_fire_at: 2026-01-02T01:00:00.000Z',
        'pending_scheduled_at: 2026-01-03T01:00:00.000Z',
        'created_at: 2026-01-01T00:00:00.000Z',
        'updated_at: 2026-01-01T00:00:00.000Z',
        'target:',
        '  type: workflow',
        '  id: requirements-development',
        'kind_config:',
        '  schedule:',
        '    preset: daily',
        '    time: "09:00"',
        '    timezone: Asia/Shanghai',
        '',
      ].join('\n'),
    );
    // Activity history is not an asset and must not be copied.
    await mkdir(path.join(source, 'triggers-activity', 'events'), { recursive: true });
    await writeFile(
      path.join(source, 'triggers-activity', 'events', 'daily-review.jsonl'),
      '{"id":"tga_1"}\n',
    );

    await copyWorkspaceAssets(source, target);

    const copied = await readFile(path.join(target, 'triggers', 'daily-review.yaml'), 'utf8');
    expect(copied).toContain('next_fire_at: null');
    expect(copied).toContain('pending_scheduled_at: null');
    expect(copied).toContain('revision: 3');
    expect(copied).toContain('name: Daily review');
    expect(await readdir(path.join(target, 'triggers-activity')).catch(() => [])).toEqual([]);
  });
});
