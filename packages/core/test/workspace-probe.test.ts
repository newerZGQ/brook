import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { missingInputs, missingOutputs } from '../src/workspace-probe.js';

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

describe('missingInputs', () => {
  it('matches the inputsSatisfied and parametersSatisfied rules', async () => {
    const dir = await workspace();
    await mkdir(path.join(dir, 'inputs', 'empty'), { recursive: true });
    await mkdir(path.join(dir, 'inputs', 'full'), { recursive: true });
    await writeFile(path.join(dir, 'inputs', 'notes.md'), 'notes');
    await writeFile(path.join(dir, 'inputs', 'full', 'a.md'), 'a');
    await writeFile(
      path.join(dir, 'inputs', 'params.json'),
      JSON.stringify({ tone: 'formal', audience: '' }),
    );
    const params = {
      path: 'inputs/params.json',
      entries: [
        { name: 'tone', value: 'formal', description: '', required: true },
        { name: 'audience', value: '', description: '', required: true },
        { name: 'optional', value: '', description: '', required: false },
      ],
    };
    expect(
      missingInputs(
        dir,
        [
          { path: 'inputs/notes.md', required: true },
          { path: 'inputs/full/', required: true },
          { path: 'inputs/missing.md', required: false },
          { path: 'inputs/empty/', required: false },
        ],
        params,
      ),
    ).toEqual([{ path: 'inputs/params.json', type: 'string_param', param_name: 'audience' }]);

    expect(
      missingInputs(dir, [
        { path: 'inputs/missing.md', required: true },
        { path: 'inputs/empty/', required: true },
      ]),
    ).toEqual([
      { path: 'inputs/missing.md', type: 'file' },
      { path: 'inputs/empty/', type: 'directory' },
    ]);
  });

  it('reports every required parameter when the parameter file is missing or invalid', async () => {
    const dir = await workspace();
    const params = {
      path: 'inputs/params.json',
      entries: [{ name: 'tone', value: 'formal', description: '', required: true }],
    };
    expect(missingInputs(dir, [], params)).toEqual([
      { path: 'inputs/params.json', type: 'string_param', param_name: 'tone' },
    ]);
    await mkdir(path.join(dir, 'inputs'), { recursive: true });
    await writeFile(path.join(dir, 'inputs', 'params.json'), '[]');
    expect(missingInputs(dir, [], params)).toEqual([
      { path: 'inputs/params.json', type: 'string_param', param_name: 'tone' },
    ]);
  });
});
