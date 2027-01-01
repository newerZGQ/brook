import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { IoSpec } from '@brook/contracts';
import {
  WorkerToolError,
  type WorkerIoStatus,
  type WorkerToolset,
} from '@brook/agent-runtime';
import { atomicWrite, safeResolve } from './fs.js';
import { isReadOnlyPath } from './workspace-files.js';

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
    throw new WorkerToolError('invalid_path', 'path escapes the workspace');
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

async function resolveWorkspacePath(base: string, rel: string): Promise<string> {
  try {
    return await safeResolve(base, rel);
  } catch {
    throw new WorkerToolError('invalid_path', 'path escapes the workspace');
  }
}

async function readWorkspaceText(base: string, rel: string): Promise<string> {
  const abs = await resolveWorkspacePath(base, rel);
  if (await lstatIsSymlink(abs)) {
    throw new WorkerToolError('invalid_path', 'symbolic links are not readable');
  }
  const st = await fs.stat(abs).catch(() => null);
  if (!st || !st.isFile()) throw new WorkerToolError('not_found', `file not found: ${rel}`);
  const buffer = await fs.readFile(abs);
  return decodeText(buffer);
}

export interface AttemptToolOptions {
  workspaceDir: string;
  inputs: IoSpec[];
}

export interface AttemptTools {
  tools: WorkerToolset;
  written: Set<string>;
}

export function createAttemptTools(options: AttemptToolOptions): AttemptTools {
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
        try {
          const abs = await safeResolve(options.workspaceDir, io.path);
          if (!(await lstatIsSymlink(abs))) {
            const st = await fs.stat(abs).catch(() => null);
            if (isDir && st?.isDirectory()) {
              status.exists = true;
            } else if (!isDir && st?.isFile()) {
              status.exists = true;
              status.bytes = st.size;
            }
          }
        } catch {
          // A missing or escaping path is reported as unavailable.
        }
        result.push(status);
      }
      return result;
    },

    async readInput(p: string): Promise<string> {
      const rel = normalizeToolPath(p);
      const declared = matchesDeclared(options.inputs, rel);
      if (!declared) throw new WorkerToolError('not_declared', `input is not declared: ${rel}`);
      return readWorkspaceText(options.workspaceDir, rel);
    },

    async readArtifact(p: string): Promise<string> {
      const rel = normalizeToolPath(p);
      return readWorkspaceText(options.workspaceDir, rel);
    },

    async writeArtifact(p: string, content: string): Promise<void> {
      const rel = normalizeToolPath(p);
      if (typeof content !== 'string') {
        throw new WorkerToolError('invalid_content', 'artifact content must be a string');
      }
      if (rel.endsWith('/')) {
        throw new WorkerToolError('invalid_path', 'only files can be written');
      }
      if (isReadOnlyPath(rel)) {
        throw new WorkerToolError('invalid_path', `${rel} is system-managed and read-only`);
      }
      const abs = await resolveWorkspacePath(options.workspaceDir, rel);
      const existing = await fs.lstat(abs).catch(() => null);
      if (existing?.isSymbolicLink()) {
        throw new WorkerToolError('invalid_path', 'symbolic links are not writable');
      }
      if (existing?.isDirectory()) {
        throw new WorkerToolError('invalid_path', 'path is a directory');
      }
      await atomicWrite(abs, content);
      written.add(rel);
    },
  };

  return { tools, written };
}
