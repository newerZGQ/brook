import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAttemptMaterials } from '../src/attempt-materials.js';
import { createAttemptTools } from '../src/attempt-tools.js';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function setupAttempt() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'brook-attempt-materials-'));
  roots.push(root);
  const workspaceDir = path.join(root, 'workspace');
  const attemptDir = path.join(root, 'attempt');
  await fs.mkdir(path.join(workspaceDir, 'docs'), { recursive: true });
  await fs.mkdir(path.join(workspaceDir, 'repo', 'src'), { recursive: true });
  await fs.writeFile(path.join(workspaceDir, 'docs', 'notes.md'), 'design notes');
  await fs.writeFile(path.join(workspaceDir, 'repo', 'README.md'), 'repo readme');
  await fs.writeFile(path.join(workspaceDir, 'repo', 'src', 'a.ts'), 'export const a = 1;');
  const inputs = [
    { path: 'docs/notes.md', required: true },
    { path: 'repo/', required: true },
  ];
  const materials = await createAttemptMaterials({ attemptDir, workspaceDir });
  return { workspaceDir, attemptDir, inputs, materials };
}

describe('attempt materials', () => {
  it('never copies declared inputs into attempt materials', async () => {
    const { materials } = await setupAttempt();
    await expect(fs.stat(path.join(materials.inputsDir, 'docs', 'notes.md'))).rejects.toThrow();
    await expect(fs.stat(path.join(materials.inputsDir, 'repo'))).rejects.toThrow();
  });

  it('reads, writes, and lists declared workspace paths directly', async () => {
    const { workspaceDir, inputs } = await setupAttempt();
    const { tools } = createAttemptTools({ workspaceDir, inputs });
    const statuses = await tools.listInputs();
    const repo = statuses.find((status) => status.path === 'repo/');
    expect(repo?.exists).toBe(true);
    expect(repo?.bytes).toBeUndefined();
    await expect(tools.readInput('repo/src/a.ts')).resolves.toBe('export const a = 1;');
    await expect(tools.readInput('repo/../docs/notes.md')).rejects.toMatchObject({
      code: 'invalid_path',
    });

    await tools.writeArtifact('docs/notes.md', 'updated design notes');
    await tools.writeArtifact('repo/src/a.ts', 'export const a = 2;');
    await tools.writeArtifact('artifacts/out.md', '# Output\n');
    await tools.writeArtifact('outdir/file.txt', 'directory output\n');
    await expect(fs.readFile(path.join(workspaceDir, 'docs', 'notes.md'), 'utf8')).resolves.toBe(
      'updated design notes',
    );
    await expect(fs.readFile(path.join(workspaceDir, 'repo', 'src', 'a.ts'), 'utf8')).resolves.toBe(
      'export const a = 2;',
    );
    await expect(tools.readArtifact('artifacts/out.md')).resolves.toBe('# Output\n');
    await expect(tools.readArtifact('outdir/file.txt')).resolves.toBe('directory output\n');
    await tools.writeArtifact('undeclared.txt', 'allowed');
    await expect(fs.readFile(path.join(workspaceDir, 'undeclared.txt'), 'utf8')).resolves.toBe(
      'allowed',
    );
    await expect(tools.writeArtifact('records/out.md', 'nope')).rejects.toMatchObject({
      code: 'invalid_path',
    });
    await expect(tools.writeArtifact('../escape.txt', 'nope')).rejects.toMatchObject({
      code: 'invalid_path',
    });
  });
});
