import { createHash, randomBytes } from 'node:crypto';
import { promises as fs, existsSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export function existsSyncSafe(p: string): boolean {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}

export function dirNonEmptySync(p: string): boolean {
  try {
    return statSync(p).isDirectory() && readdirSync(p).length > 0;
  } catch {
    return false;
  }
}

export function fileNonEmptySync(p: string): boolean {
  try {
    const st = statSync(p);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

export function fileExistsSync(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Write a file atomically: temp file + fsync + rename (+ directory fsync best effort). */
export async function atomicWrite(filePath: string, content: string | Buffer): Promise<void> {
  const dir = path.dirname(filePath);
  await ensureDir(dir);
  const tmp = path.join(dir, `.tmp-${path.basename(filePath)}-${process.pid}-${randomBytes(6).toString('hex')}`);
  const handle = await fs.open(tmp, 'w');
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, filePath);
  try {
    const dh = await fs.open(dir, 'r');
    try {
      await dh.sync();
    } finally {
      await dh.close();
    }
  } catch {
    // Directory fsync is not available on every platform/filesystem.
  }
}

export async function appendLinesFsync(filePath: string, lines: string[]): Promise<void> {
  if (lines.length === 0) return;
  await ensureDir(path.dirname(filePath));
  const handle = await fs.open(filePath, 'a');
  try {
    await handle.writeFile(lines.map((l) => l.endsWith('\n') ? l : `${l}\n`).join(''));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function readYaml<T>(filePath: string, fallback?: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return YAML.parse(raw) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
}

export async function readJson<T>(filePath: string, fallback?: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
}

export function toYaml(data: unknown): string {
  return YAML.stringify(data);
}

export function toJson(data: unknown): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

export function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export function randomId(prefix: string): string {
  const time = Date.now().toString(36);
  const rand = randomBytes(8).toString('hex');
  return `${prefix}_${time}${rand}`;
}

export function randomToken(): string {
  return randomBytes(32).toString('hex');
}

/**
 * Resolve `rel` inside `root`, rejecting absolute paths, `..` traversal and
 * symlink escapes. Returns the resolved absolute path.
 */
export async function safeResolve(root: string, rel: string): Promise<string> {
  if (!rel || typeof rel !== 'string') throw new Error('path is required');
  if (path.isAbsolute(rel)) throw new Error('absolute paths are not allowed');
  if (rel.includes('\0')) throw new Error('invalid path');
  const normalized = path.posix.normalize(rel.replaceAll('\\', '/'));
  if (normalized === '..' || normalized.startsWith('../')) throw new Error('path escapes root');
  if (normalized.startsWith('/')) throw new Error('absolute paths are not allowed');
  const rootReal = await fs.realpath(root).catch(async () => {
    await ensureDir(root);
    return fs.realpath(root);
  });
  const candidate = path.resolve(rootReal, normalized);
  // For non-existent paths walk up to the nearest existing ancestor and check it.
  let probe = candidate;
  while (true) {
    const real = await fs.realpath(probe).catch(() => null);
    if (real) {
      if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
        throw new Error('path escapes root via symlink');
      }
      break;
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  return candidate;
}

export async function listFilesRecursive(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const rel = path.relative(base, abs).replaceAll(path.sep, '/');
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(abs, base)));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
