import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { loadAppConfig } from '../src/config.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('application data migration', () => {
  it('renames legacy library keys and directories to workflows and nodes', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-config-migration-'));
    dirs.push(dir);
    await mkdir(path.join(dir, 'templates'));
    await mkdir(path.join(dir, 'node-cards'));
    await mkdir(path.join(dir, 'projects'));
    await writeFile(
      path.join(dir, 'config.yaml'),
      YAML.stringify({
        schema: 'app-config/v1',
        paths: {
          templates: path.join(dir, 'templates'),
          nodeCards: path.join(dir, 'node-cards'),
          projects: path.join(dir, 'projects'),
        },
      }),
    );

    const config = await loadAppConfig(dir);
    expect(config.paths.workflows).toBe(path.join(dir, 'workflows'));
    expect(config.paths.nodes).toBe(path.join(dir, 'nodes'));
    await expect(access(path.join(dir, 'workflows'))).resolves.toBeUndefined();
    await expect(access(path.join(dir, 'nodes'))).resolves.toBeUndefined();
    await expect(access(path.join(dir, 'templates'))).rejects.toThrow();
    await expect(access(path.join(dir, 'node-cards'))).rejects.toThrow();
    const persisted = YAML.parse(await readFile(path.join(dir, 'config.yaml'), 'utf8'));
    expect(persisted.paths.templates).toBeUndefined();
    expect(persisted.paths.nodeCards).toBeUndefined();
    expect(persisted.paths.workflows).toBe(path.join(dir, 'workflows'));
    expect(persisted.paths.nodes).toBe(path.join(dir, 'nodes'));
  });
});
