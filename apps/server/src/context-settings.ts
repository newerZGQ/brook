import { lstatSync, realpathSync } from 'node:fs';
import { ENV_SECRET_MASK, type ContextPath, type ContextUpdate, type ContextView } from '@brook/contracts';
import { AppError, type ProductService } from '@brook/core';

function isSecretKey(key: string): boolean {
  return /(api[_-]?key|token|secret|password)/i.test(key);
}

function maskEnvironment(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    out[key] = isSecretKey(key) && value.length > 0 ? ENV_SECRET_MASK : value;
  }
  return out;
}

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

function mergeEnvironment(
  current: Record<string, string>,
  incoming: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (incoming === undefined) return undefined;
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (value === ENV_SECRET_MASK && isSecretKey(key)) {
      if (!Object.prototype.hasOwnProperty.call(current, key)) {
        throw new AppError(
          'bad_request',
          `environment variable ${key} is masked; enter a value before saving`,
          undefined,
          400,
        );
      }
      next[key] = current[key]!;
    } else {
      next[key] = value;
    }
  }
  return next;
}

export function buildContext(service: ProductService): Promise<ContextView> {
  return service.getContext().then((view) => ({
    ...view,
    env: maskEnvironment(view.env),
  }));
}

export async function updateContext(
  service: ProductService,
  input: ContextUpdate,
): Promise<ContextView> {
  const current = await service.getContext();
  const update: ContextUpdate = {};
  const env = mergeEnvironment(current.env, input.env);
  if (env !== undefined) update.env = env;
  if (input.paths !== undefined) update.paths = normalizePaths(input.paths);
  const view = await service.updateContext(update);
  return { ...view, env: maskEnvironment(view.env) };
}
