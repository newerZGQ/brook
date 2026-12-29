import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { missingOutputs } from '../src/workspace-probe.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function workspace() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-outputs-'));
  dirs.push(dir);
  return dir;
}

describe('declared outputs', () => {
  it('checks files and non-empty directories', async () => {
    const dir = await workspace();
    await mkdir(path.join(dir, 'artifacts', 'empty'), { recursive: true });
    await mkdir(path.join(dir, 'artifacts', 'full'), { recursive: true });
    await writeFile(path.join(dir, 'artifacts', 'out.md'), 'ok');
    await writeFile(path.join(dir, 'artifacts', 'full', 'part.md'), 'ok');

    expect(
      missingOutputs(dir, [
        { path: 'artifacts/out.md' },
        { path: 'artifacts/full/' },
      ]),
    ).toEqual([]);

    expect(
      missingOutputs(dir, [
        { path: 'artifacts/missing.md' },
        { path: 'artifacts/empty/' },
      ]),
    ).toEqual(['artifacts/missing.md', 'artifacts/empty/']);
  });
});
