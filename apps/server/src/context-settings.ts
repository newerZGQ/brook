import { lstatSync, realpathSync } from 'node:fs';
import type { ContextPath, ContextUpdate, ContextView } from '@brook/contracts';
import { AppError, type ProductService } from '@brook/core';

function normalizePaths(input: ContextPath[]): ContextPath[] {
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
): Promise<ContextView> {
  const update: ContextUpdate = {};
  if (input.prompt !== undefined) update.prompt = input.prompt;
  if (input.paths !== undefined) update.paths = normalizePaths(input.paths);
  return service.updateContext(update);
}
