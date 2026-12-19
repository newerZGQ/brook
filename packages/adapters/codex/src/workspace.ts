import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export function safeResolve(base: string, rel: string): string {
  const candidate = path.resolve(base, rel);
  const root = path.resolve(base);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    throw new Error(`path escapes the attempt sandbox: ${rel}`);
  }
  return candidate;
}

async function copyRegularTree(src: string, dest: string): Promise<void> {
  const st = await fs.lstat(src).catch(() => null);
  if (!st || st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    await fs.mkdir(dest, { recursive: true });
    for (const entry of await fs.readdir(src, { withFileTypes: true })) {
      await copyRegularTree(path.join(src, entry.name), path.join(dest, entry.name));
    }
  } else if (st.isFile()) {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(src, dest);
  }
}

export async function copyPath(srcBase: string, destBase: string, rel: string): Promise<void> {
  const src = safeResolve(srcBase, rel);
  const dest = safeResolve(destBase, rel);
  await copyRegularTree(src, dest);
}

function sha256(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export async function readSandboxFile(
  file: string,
): Promise<{ content: string; hash: string; mtimeMs: number } | null> {
  const st = await fs.lstat(file).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isFile()) return null;
  const buffer = await fs.readFile(file);
  if (buffer.includes(0)) {
    throw new Error(`declared output ${file} is binary; workflow outputs must be text`);
  }
  return { content: buffer.toString('utf8'), hash: sha256(buffer), mtimeMs: st.mtimeMs };
}
