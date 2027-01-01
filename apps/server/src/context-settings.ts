import { lstatSync, realpathSync } from 'node:fs';
import type { ContextPath, ContextUpdate, ContextView } from '@brook/contracts';
import { AppError, assertContextPathAllowed, type ProductService } from '@brook/core';

function normalizePaths(input: ContextPath[], appDataDir?: string): ContextPath[] {
  const out: ContextPath[] = [];
  const seen = new Set<string>();
  for (const entry of input) {
    const raw = entry.path.trim();
    if (!raw) continue;
    if (!raw.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(raw)) {
      throw new AppError(
        'bad_request',
        `context path must be absolute: ${entry.path}`,
        undefined,
        400,
      );
    }
    let stat;
    try {
      stat = lstatSync(raw);
    } catch {
      throw new AppError(
        'bad_request',
        `context path does not exist: ${entry.path}`,
        undefined,
        400,
      );
    }
    if (stat.isSymbolicLink()) {
      throw new AppError(
        'bad_request',
        `context path must not be a symlink: ${entry.path}`,
        undefined,
        400,
      );
    }
    if (entry.access === 'write' && !stat.isDirectory()) {
      throw new AppError(
        'bad_request',
        `read/write context path must be a directory: ${entry.path}`,
        undefined,
        400,
      );
    }
    const physical = realpathSync(raw);
    // A context path must never expose the deployment root or another
    // workspace's directory to a model.
    if (appDataDir) assertContextPathAllowed(appDataDir, physical);
    if (seen.has(physical)) continue;
    seen.add(physical);
    out.push({ path: physical, access: entry.access, desc: entry.desc.trim() });
  }
  return out;
}

export function buildContext(service: ProductService): Promise<ContextView> {
  return service.getContext();
}

export async function updateContext(
  service: ProductService,
  input: ContextUpdate,
  appDataDir?: string,
): Promise<ContextView> {
  const update: ContextUpdate = {};
  if (input.prompt !== undefined) update.prompt = input.prompt;
  if (input.paths !== undefined) {
    update.paths = normalizePaths(input.paths, appDataDir ?? service.systemInfo().appDataDir);
  }
  return service.updateContext(update);
}
