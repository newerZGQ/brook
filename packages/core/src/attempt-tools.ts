import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { IoSpec } from '@brook/contracts';
import {
  WorkerToolError,
  type WorkerIoStatus,
  type WorkerToolset,
} from '@brook/agent-runtime';
import { atomicWrite, listFilesRecursive } from './fs.js';

export function normalizeToolPath(p: string): string {
  if (typeof p !== 'string' || p.length === 0) {
    throw new WorkerToolError('invalid_path', 'path is required');
  }
  if (p.includes('\0')) throw new WorkerToolError('invalid_path', 'path contains an invalid character');
  if (path.posix.isAbsolute(p) || path.win32.isAbsolute(p)) {
    throw new WorkerToolError('invalid_path', 'absolute paths are not allowed');
  }
  if (p.includes('\\')) throw new WorkerToolError('invalid_path', 'use forward slashes');
  if (p.split('/').some((seg) => seg === '..')) {
    throw new WorkerToolError('invalid_path', 'path must not contain ".."');
  }
  const norm = path.posix.normalize(p);
  if (norm === '..' || norm.startsWith('../') || norm.startsWith('/')) {
    throw new WorkerToolError('invalid_path', 'path escapes the attempt material area');
  }
  return norm;
}

export function matchesDeclared(ios: IoSpec[], p: string): IoSpec | undefined {
  for (const io of ios) {
    if (io.path.endsWith('/')) {
      if (p.startsWith(io.path) && p.length > io.path.length) return io;
    } else if (p === io.path) {
      return io;
    }
  }
  return undefined;
}

function resolveInside(base: string, rel: string): string {
  const candidate = path.resolve(base, rel);
  const normalizedBase = path.resolve(base);
  if (candidate !== normalizedBase && !candidate.startsWith(normalizedBase + path.sep)) {
    throw new WorkerToolError('invalid_path', 'path escapes the attempt material area');
  }
  return candidate;
}

function decodeText(buffer: Buffer): string {
  if (buffer.includes(0)) {
    throw new WorkerToolError('not_text', 'file is binary and cannot be read as text');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new WorkerToolError('not_text', 'file is not valid UTF-8 text');
  }
}

async function lstatIsSymlink(abs: string): Promise<boolean> {
  try {
    const st = await fs.lstat(abs);
    return st.isSymbolicLink();
  } catch {
    return false;
  }
}

async function readTextSnapshot(base: string, rel: string): Promise<string> {
  const abs = resolveInside(base, rel);
  if (await lstatIsSymlink(abs)) {
    throw new WorkerToolError('invalid_path', 'symbolic links are not readable');
  }
  const st = await fs.stat(abs).catch(() => null);
  if (!st || !st.isFile()) throw new WorkerToolError('not_found', `file not found: ${rel}`);
  const buffer = await fs.readFile(abs);
  return decodeText(buffer);
}

export interface AttemptToolOptions {
  attemptDir: string;
  inputs: IoSpec[];
  outputs: IoSpec[];
}

export interface AttemptTools {
  tools: WorkerToolset;
  written: Set<string>;
}

export function createAttemptTools(options: AttemptToolOptions): AttemptTools {
  const inputsDir = path.join(options.attemptDir, 'inputs');
  const currentDir = path.join(options.attemptDir, 'current');
  const stagingDir = path.join(options.attemptDir, 'staging');
  const written = new Set<string>();

  const tools: WorkerToolset = {
    async listInputs(): Promise<WorkerIoStatus[]> {
      const result: WorkerIoStatus[] = [];
      for (const io of options.inputs) {
        const isDir = io.path.endsWith('/');
        const status: WorkerIoStatus = {
          path: io.path,
          kind: isDir ? 'directory' : 'file',
          required: io.required,
          description: io.description,
          exists: false,
        };
        const abs = resolveInside(inputsDir, io.path);
        if (isDir) {
          const st = await fs.stat(abs).catch(() => null);
          if (st?.isDirectory()) {
            const files = await listFilesRecursive(abs);
            status.exists = true;
            status.bytes = 0;
            for (const f of files) {
              const s = await fs.stat(path.join(abs, f)).catch(() => null);
              status.bytes += s?.size ?? 0;
            }
          }
        } else {
          const st = await fs.stat(abs).catch(() => null);
          if (st?.isFile()) {
            status.exists = true;
            status.bytes = st.size;
          }
        }
        result.push(status);
      }
      return result;
    },

    async readInput(p: string): Promise<string> {
      const rel = normalizeToolPath(p);
      const declared = matchesDeclared(options.inputs, rel);
      if (!declared) throw new WorkerToolError('not_declared', `input is not declared: ${rel}`);
      if (declared.path.endsWith('/')) {
        // Directory inputs are listed, not read as a single text file.
        if (!rel.endsWith('/')) {
          // Reading a file inside a declared directory is allowed.
        }
      }
      return readTextSnapshot(inputsDir, rel);
    },

    async readArtifact(p: string): Promise<string> {
      const rel = normalizeToolPath(p);
      const declared = matchesDeclared(options.outputs, rel);
      if (!declared) throw new WorkerToolError('not_declared', `artifact is not declared: ${rel}`);
      return readTextSnapshot(currentDir, rel);
    },

    async writeArtifact(p: string, content: string): Promise<void> {
      const rel = normalizeToolPath(p);
      const declared = matchesDeclared(options.outputs, rel);
      if (!declared) throw new WorkerToolError('not_declared', `artifact is not declared: ${rel}`);
      if (typeof content !== 'string') {
        throw new WorkerToolError('invalid_content', 'artifact content must be a string');
      }
      if (rel !== declared.path) {
        throw new WorkerToolError('invalid_path', 'artifacts must be written to their exact declared path');
      }
      const abs = resolveInside(stagingDir, rel);
      await atomicWrite(abs, content);
      written.add(rel);
    },
  };

  return { tools, written };
}
