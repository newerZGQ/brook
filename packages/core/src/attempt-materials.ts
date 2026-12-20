import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AttemptMaterials } from '@brook/agent-runtime';
import { atomicWrite, ensureDir, toJson } from './fs.js';

export interface CreateMaterialsOptions {
  attemptDir: string;
  workspaceDir: string;
}

export async function createAttemptMaterials(
  options: CreateMaterialsOptions,
): Promise<AttemptMaterials> {
  const { attemptDir, workspaceDir } = options;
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
