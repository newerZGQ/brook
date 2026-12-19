import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DshAgentRuntimeOptions } from './config.js';

export function isNodeEntry(file: string): boolean {
  try {
    const st = statSync(file);
    if (!st.isFile()) return false;
  } catch {
    return false;
  }
  if (/\.(?:mjs|cjs|js)$/i.test(file)) return true;
  try {
    const head = readFileSync(file, 'utf8').slice(0, 128);
    return head.startsWith('#!') && /\bnode\b/.test(head.split('\n')[0] ?? '');
  } catch {
    return false;
  }
}

export function resolveExecutable(name: string): string | undefined {
  if (name.includes('/') || path.isAbsolute(name)) {
    const candidate = path.resolve(name);
    return existsSync(candidate) ? candidate : undefined;
  }
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, name);
    if (!existsSync(candidate)) continue;
    try {
      return path.resolve(candidate);
    } catch {
      continue;
    }
  }
  return undefined;
}

export function bundledDshBin(): string {
  const req = createRequire(import.meta.url);
  const sdkPkgPath = req.resolve('@deepseek-ai/dsh-sdk-client/package.json');
  const sdkReq = createRequire(sdkPkgPath);
  const dshPkgPath = sdkReq.resolve('@deepseek-ai/dsh/package.json');
  const manifest = JSON.parse(readFileSync(dshPkgPath, 'utf8')) as {
    version?: string;
    bin?: string | Record<string, string>;
  };
  const bin =
    typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.dsh;
  if (!bin) throw new Error('@deepseek-ai/dsh declares no dsh executable');
  return path.resolve(path.dirname(dshPkgPath), bin);
}

/**
 * Resolve the DSH Node entry used by the SDK client. `explicit` means the
 * deployment configured a path/executable that must exist.
 */
export function resolveDshBin(
  options: DshAgentRuntimeOptions,
): { bin?: string; explicit: boolean } {
  if (options.dshBin !== undefined && options.dshBin !== '') {
    const bin = path.resolve(options.dshBin);
    if (!existsSync(bin)) throw new Error(`dshBin not found: ${bin}`);
    if (!isNodeEntry(bin)) {
      throw new Error(`dshBin is not a Node entry: ${bin}`);
    }
    return { bin, explicit: true };
  }
  if (options.executable !== undefined && options.executable !== '') {
    const resolved = resolveExecutable(options.executable);
    if (!resolved) throw new Error(`cannot execute ${options.executable}`);
    if (!isNodeEntry(resolved)) {
      throw new Error(
        `DSH executable "${options.executable}" is not a Node entry; configure dshBin with the DSH CLI module (for example .../node_modules/@deepseek-ai/dsh/lib/bin.js)`,
      );
    }
    return { bin: resolved, explicit: true };
  }
  return { explicit: false };
}
