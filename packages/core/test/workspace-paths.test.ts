import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assetProposalPaths,
  assertContextPathAllowed,
  assertWithinWorkspace,
  isWithin,
  resolveWorkspacePath,
  workspacePaths,
  workspacesRoot,
} from '../src/workspace-paths.js';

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

describe('workspace paths', () => {
  it('derives the per-workspace layout from the workspace id only', async () => {
    const appDataDir = await tempDir('brook-ws-paths-');
    const layout = workspacePaths(appDataDir, 'ws_default');
    expect(layout.root).toBe(path.join(appDataDir, 'workspaces', 'ws_default'));
    expect(layout.projectsRegistryFile).toBe(path.join(layout.root, 'projects.json'));
    expect(layout.assetProposalsAppliedFile).toBe(
      path.join(layout.root, 'asset-proposals', 'applied.jsonl'),
    );
    expect(layout.assetProposalsBackupsDir).toBe(
      path.join(layout.root, 'asset-proposals', 'backups'),
    );
    expect(assetProposalPaths(layout.root)).toEqual({
      dir: layout.assetProposalsDir,
      appliedFile: layout.assetProposalsAppliedFile,
      backupsDir: layout.assetProposalsBackupsDir,
    });
    expect(layout.dshHomeDir).toBe(path.join(layout.root, 'dsh-home'));
    expect(workspacesRoot(appDataDir)).toBe(path.join(appDataDir, 'workspaces'));
  });

  it('AC-16 / AC-29: rejects traversal, absolute paths and symlink escapes', async () => {
    const appDataDir = await tempDir('brook-ws-guard-');
    const a = workspacePaths(appDataDir, 'ws_a').root;
    const b = workspacePaths(appDataDir, 'ws_b').root;
    await mkdir(path.join(a, 'dir'), { recursive: true });
    await mkdir(b, { recursive: true });
    await writeFile(path.join(b, 'config.yaml'), 'secret: true\n');
    await symlink(path.join(b, 'config.yaml'), path.join(a, 'dir', 'link.yaml'));
    await symlink(b, path.join(a, 'other-workspace'));

    // Inside the workspace works.
    await expect(resolveWorkspacePath(appDataDir, 'ws_a', 'dir/file.txt')).resolves.toBe(
      path.join(a, 'dir', 'file.txt'),
    );
    await expect(resolveWorkspacePath(appDataDir, 'ws_a', '../ws_b/config.yaml')).rejects.toThrow();
    await expect(resolveWorkspacePath(appDataDir, 'ws_a', '/etc/passwd')).rejects.toThrow();
    await expect(resolveWorkspacePath(appDataDir, 'ws_a', '..\\..\\ws_b\\config.yaml')).rejects.toThrow();
    await expect(
      resolveWorkspacePath(appDataDir, 'ws_a', 'dir/link.yaml'),
    ).rejects.toThrow(/symlink/);
    await expect(
      resolveWorkspacePath(appDataDir, 'ws_a', 'other-workspace/config.yaml'),
    ).rejects.toThrow(/symlink/);
    await expect(resolveWorkspacePath(appDataDir, 'not-a-workspace', 'x')).rejects.toThrow(
      /invalid workspace id/,
    );
  });

  it('assertWithinWorkspace rejects paths in another workspace without leaking them', async () => {
    const appDataDir = await tempDir('brook-ws-within-');
    const a = workspacePaths(appDataDir, 'ws_a').root;
    const b = workspacePaths(appDataDir, 'ws_b').root;
    await mkdir(path.join(a, 'nested'), { recursive: true });
    await mkdir(b, { recursive: true });
    await writeFile(path.join(b, 'config.yaml'), 'secret: true\n');
    await expect(assertWithinWorkspace(a, path.join(a, 'nested'))).resolves.toBe(
      await realpathOf(path.join(a, 'nested')),
    );
    await expect(assertWithinWorkspace(a, path.join(b, 'config.yaml'))).rejects.toThrow(
      /outside the workspace/,
    );
  });

  it('AC-9: context paths must not expose workspaces, the app-data root or its ancestors', async () => {
    const appDataDir = await tempDir('brook-context-guard-');
    const workspaces = workspacesRoot(appDataDir);
    await mkdir(path.join(workspaces, 'ws_b'), { recursive: true });
    expect(() => assertContextPathAllowed(appDataDir, path.join(workspaces, 'ws_b'))).toThrow(
      /workspaces directory/,
    );
    expect(() => assertContextPathAllowed(appDataDir, workspaces)).toThrow(/workspaces directory/);
    expect(() => assertContextPathAllowed(appDataDir, appDataDir)).toThrow(/app-data/);
    expect(() => assertContextPathAllowed(appDataDir, path.dirname(appDataDir))).toThrow(
      /ancestor/,
    );
    // A normal repository outside the deployment root stays allowed.
    expect(() => assertContextPathAllowed(appDataDir, path.join(os.tmpdir(), 'some-repo'))).not.toThrow();
  });

  it('isWithin is separator aware', () => {
    expect(isWithin('/a/b', '/a/b/c')).toBe(true);
    expect(isWithin('/a/b', '/a/bc')).toBe(false);
    expect(isWithin('/a/b', '/a/b')).toBe(false);
  });
});

async function realpathOf(target: string): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  return realpath(target);
}
