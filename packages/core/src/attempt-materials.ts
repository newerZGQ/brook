import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { NodeDefinition } from '@brook/contracts';
import type { AttemptMaterials } from '@brook/agent-runtime';
import { atomicWrite, ensureDir, toJson } from './fs.js';

async function copyRegularFile(src: string, dest: string): Promise<boolean> {
  const st = await fs.lstat(src).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isFile()) return false;
  await ensureDir(path.dirname(dest));
  await fs.copyFile(src, dest);
  return true;
}

async function copyDirectoryContents(srcDir: string, destDir: string): Promise<void> {
  const st = await fs.lstat(srcDir).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
  await ensureDir(destDir);
  for (const entry of await fs.readdir(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await copyDirectoryContents(src, dest);
    } else if (entry.isFile()) {
      await ensureDir(path.dirname(dest));
      await fs.copyFile(src, dest);
    }
  }
}

function resolveWorkspacePath(workspaceDir: string, rel: string): string {
  const candidate = path.resolve(workspaceDir, rel);
  const root = path.resolve(workspaceDir);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    throw new Error(`path escapes workspace: ${rel}`);
  }
  return candidate;
}

export interface CreateMaterialsOptions {
  attemptDir: string;
  workspaceDir: string;
  nodeDef: NodeDefinition;
}

export async function createAttemptMaterials(
  options: CreateMaterialsOptions,
): Promise<AttemptMaterials> {
  const { attemptDir, workspaceDir, nodeDef } = options;
  const materials: AttemptMaterials = {
    attemptDir,
    inputsDir: path.join(attemptDir, 'inputs'),
    currentDir: path.join(attemptDir, 'current'),
    stagingDir: path.join(attemptDir, 'staging'),
    workspaceDir,
  };
  await fs.rm(attemptDir, { recursive: true, force: true });
  await ensureDir(materials.inputsDir);
  await ensureDir(materials.currentDir);
  await ensureDir(materials.stagingDir);

  for (const input of nodeDef.inputs) {
    const src = resolveWorkspacePath(workspaceDir, input.path);
    const st = await fs.lstat(src).catch(() => null);
    if (!st || st.isSymbolicLink()) continue;
    if (input.path.endsWith('/')) {
      if (st.isDirectory()) {
        await copyDirectoryContents(src, path.join(materials.inputsDir, input.path));
      }
    } else if (st.isFile()) {
      await copyRegularFile(src, path.join(materials.inputsDir, input.path));
    }
  }

  for (const output of nodeDef.outputs) {
    const src = resolveWorkspacePath(workspaceDir, output.path);
    const st = await fs.lstat(src).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;
    await copyRegularFile(src, path.join(materials.currentDir, output.path));
  }

  return materials;
}

export async function cleanupAttemptMaterials(attemptDir: string): Promise<void> {
  for (const dir of ['inputs', 'current', 'staging']) {
    await fs.rm(path.join(attemptDir, dir), { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function writeManifest(attemptDir: string, manifest: unknown): Promise<void> {
  await atomicWrite(path.join(attemptDir, 'manifest.json'), toJson(manifest));
}
