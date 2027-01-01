import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_WORKSPACE_ID,
  WORKSPACES_INDEX_FILE,
  WorkspaceRegistry,
  workspacesIndexPath,
} from '../src/workspace-registry.js';
import { workspacePaths } from '../src/workspace-paths.js';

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

async function seedWorkspace(appDataDir: string, id: string, name: string): Promise<void> {
  const root = workspacePaths(appDataDir, id).root;
  await mkdir(root, { recursive: true });
  await writeFile(
    path.join(root, 'workspace.yaml'),
    YAML.stringify({
      schema: 'workspace/v1',
      id,
      name,
      createdAt: '2027-01-01T00:00:00.000Z',
    }),
  );
}

describe('WorkspaceRegistry', () => {
  it('AC-5: falls back to the default workspace when current is invalid and logs a warning', async () => {
    const appDataDir = await tempDir('brook-registry-');
    await seedWorkspace(appDataDir, DEFAULT_WORKSPACE_ID, '默认工作区');
    await seedWorkspace(appDataDir, 'ws_other', 'Other');
    await writeFile(
      workspacesIndexPath(appDataDir),
      YAML.stringify({
        schema: 'workspace-registry/v1',
        defaultWorkspace: DEFAULT_WORKSPACE_ID,
        current: 'ws_missing',
        workspaces: [
          { id: DEFAULT_WORKSPACE_ID, name: '默认工作区', createdAt: '2027-01-01T00:00:00.000Z', status: 'active' },
          { id: 'ws_other', name: 'Other', createdAt: '2027-01-02T00:00:00.000Z', status: 'active' },
        ],
      }),
    );
    const logs: Array<{ message: string; details?: Record<string, unknown> }> = [];
    const registry = await WorkspaceRegistry.load(appDataDir, (message, details) => {
      logs.push({ message, details });
    });
    expect(registry.currentId()).toBe(DEFAULT_WORKSPACE_ID);
    expect(registry.defaultId()).toBe(DEFAULT_WORKSPACE_ID);
    expect(logs.some((entry) => /current invalid/.test(entry.message))).toBe(true);
    const saved = YAML.parse(await readFile(workspacesIndexPath(appDataDir), 'utf8')) as {
      current: string;
    };
    expect(saved.current).toBe(DEFAULT_WORKSPACE_ID);
  });

  it('rebuilds an invalid registry from the workspace directories', async () => {
    const appDataDir = await tempDir('brook-registry-rebuild-');
    await seedWorkspace(appDataDir, DEFAULT_WORKSPACE_ID, '默认工作区');
    await seedWorkspace(appDataDir, 'ws_b', 'B');
    await writeFile(workspacesIndexPath(appDataDir), 'not: [valid');
    const logs: string[] = [];
    const registry = await WorkspaceRegistry.load(appDataDir, (message) => logs.push(message));
    expect(registry.list().map((entry) => entry.id).sort()).toEqual([DEFAULT_WORKSPACE_ID, 'ws_b'].sort());
    expect(registry.currentId()).toBe(DEFAULT_WORKSPACE_ID);
    expect(logs.some((message) => /rebuilding from disk/.test(message))).toBe(true);
  });

  it('adds and switches workspaces while persisting the registry file', async () => {
    const appDataDir = await tempDir('brook-registry-add-');
    await seedWorkspace(appDataDir, DEFAULT_WORKSPACE_ID, '默认工作区');
    await writeFile(
      workspacesIndexPath(appDataDir),
      YAML.stringify({
        schema: 'workspace-registry/v1',
        defaultWorkspace: DEFAULT_WORKSPACE_ID,
        current: DEFAULT_WORKSPACE_ID,
        workspaces: [
          { id: DEFAULT_WORKSPACE_ID, name: '默认工作区', createdAt: '2027-01-01T00:00:00.000Z', status: 'active' },
        ],
      }),
    );
    const registry = await WorkspaceRegistry.load(appDataDir);
    // Duplicate names are allowed; the id distinguishes them (AC-6).
    await registry.add(
      { id: 'ws_one', name: 'Same name', createdAt: '2027-01-02T00:00:00.000Z', status: 'active' },
      { makeCurrent: true },
    );
    await registry.add(
      { id: 'ws_two', name: 'Same name', createdAt: '2027-01-03T00:00:00.000Z', status: 'active' },
      { makeCurrent: true },
    );
    expect(registry.currentId()).toBe('ws_two');
    expect(registry.list().filter((entry) => entry.name === 'Same name')).toHaveLength(2);
    const onDisk = YAML.parse(await readFile(path.join(appDataDir, WORKSPACES_INDEX_FILE), 'utf8')) as {
      current: string;
      workspaces: Array<{ id: string }>;
    };
    expect(onDisk.current).toBe('ws_two');
    expect(onDisk.workspaces).toHaveLength(3);

    await registry.setCurrent('ws_one');
    expect(registry.currentId()).toBe('ws_one');
    await expect(registry.setCurrent('ws_missing')).rejects.toThrow(/not found/);
  });

  it('throws when the registry file is missing so the layout step can run', async () => {
    const appDataDir = await tempDir('brook-registry-missing-');
    await expect(WorkspaceRegistry.load(appDataDir)).rejects.toThrow(/registry missing/);
  });

  it('removes a non-current workspace and moves the default pointer when the default is removed', async () => {
    const appDataDir = await tempDir('brook-registry-remove-');
    await seedWorkspace(appDataDir, DEFAULT_WORKSPACE_ID, '默认工作区');
    await seedWorkspace(appDataDir, 'ws_other', 'Other');
    await writeFile(
      workspacesIndexPath(appDataDir),
      YAML.stringify({
        schema: 'workspace-registry/v1',
        defaultWorkspace: DEFAULT_WORKSPACE_ID,
        current: 'ws_other',
        workspaces: [
          { id: DEFAULT_WORKSPACE_ID, name: '默认工作区', createdAt: '2027-01-01T00:00:00.000Z', status: 'active' },
          { id: 'ws_other', name: 'Other', createdAt: '2027-01-02T00:00:00.000Z', status: 'active' },
        ],
      }),
    );
    const registry = await WorkspaceRegistry.load(appDataDir);
    await expect(registry.remove('ws_other')).rejects.toThrow(/current workspace/);
    await expect(registry.remove('ws_missing')).rejects.toThrow(/not found/);

    await registry.remove(DEFAULT_WORKSPACE_ID);
    expect(registry.list().map((entry) => entry.id)).toEqual(['ws_other']);
    expect(registry.defaultId()).toBe('ws_other');
    expect(registry.currentId()).toBe('ws_other');
    const onDisk = YAML.parse(await readFile(workspacesIndexPath(appDataDir), 'utf8')) as {
      defaultWorkspace: string;
      current: string;
      workspaces: Array<{ id: string }>;
    };
    expect(onDisk.defaultWorkspace).toBe('ws_other');
    expect(onDisk.current).toBe('ws_other');
    expect(onDisk.workspaces.map((entry) => entry.id)).toEqual(['ws_other']);

    // The last remaining workspace cannot be removed.
    await expect(registry.remove('ws_other')).rejects.toThrow(/current workspace|last workspace/);
  });
});
