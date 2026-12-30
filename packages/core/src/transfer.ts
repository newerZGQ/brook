import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  AGENT_PROTOCOL_VERSION,
  WorkerToolError,
  type AgentRuntime,
  type AgentRuntimeDescriptor,
  type AttemptHost,
  type AttemptRequest,
  type AttemptResult,
  type RuntimeHealth,
} from '@brook/agent-runtime';
import { ensureDir, safeResolve } from './fs.js';
import { checkIoPath } from './workflow.js';

/** Internal runtime id; transfer agents do not choose a configurable runtime. */
export const TRANSFER_RUNTIME_ID = '__brook_transfer__';
export const TRANSFER_ADAPTER_VERSION = '0.7.0';
export const TRANSFER_CHUNK_BYTES = 512 * 1024;

export interface TransferContext {
  kind: 'push' | 'pull';
  source: string;
  target: string;
  workspaceDir: string;
}

export interface TransferFileEntry {
  /** Relative to the source root. Empty for a single-file source. */
  path: string;
  bytes: number;
}

export interface TransferManifest {
  kind: 'file' | 'directory';
  files: TransferFileEntry[];
  /** Directories below the source root, without a trailing slash. */
  directories: string[];
}

function invalid(message: string): WorkerToolError {
  return new WorkerToolError('invalid_path', message);
}

function assertTransferPath(p: string, side: 'source' | 'target'): void {
  const problem = checkIoPath(p, side === 'target' ? 'output' : 'input');
  if (problem) throw invalid(problem);
  const normalized = path.posix.normalize(p);
  if (normalized === 'records' || normalized.startsWith('records/')) {
    throw invalid('transfer paths cannot use the system-managed records/ folder');
  }
}

function normalizeRelative(p: unknown): string {
  if (typeof p !== 'string') throw invalid('path is required');
  if (p === '') return '';
  if (p.includes('\0') || p.includes('\\') || path.posix.isAbsolute(p)) {
    throw invalid('path must be relative');
  }
  const normalized = path.posix.normalize(p);
  if (normalized === '..' || normalized.startsWith('../') || normalized === '.') {
    throw invalid('path escapes the transfer target');
  }
  if (normalized !== p) throw invalid('path must be normalized');
  return normalized;
}

async function resolveSource(workspaceDir: string, source: string): Promise<string> {
  assertTransferPath(source, 'source');
  const abs = await safeResolve(workspaceDir, source).catch((err) => {
    throw invalid(String((err as Error).message ?? err));
  });
  const st = await fs.lstat(abs).catch(() => null);
  if (!st) throw new WorkerToolError('not_found', `transfer source not found: ${source}`);
  if (st.isSymbolicLink()) throw invalid(`transfer source must not be a symbolic link: ${source}`);
  if (source.endsWith('/')) {
    if (!st.isDirectory()) throw invalid(`transfer source is not a directory: ${source}`);
  } else if (!st.isFile()) {
    throw invalid(`transfer source is not a regular file: ${source}`);
  }
  return abs;
}

async function walkDirectory(
  absDir: string,
  prefix: string,
  manifest: TransferManifest,
): Promise<void> {
  const entries = await fs.readdir(absDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(absDir, entry.name);
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      throw invalid(`transfer source contains a symbolic link: ${relative}`);
    }
    if (entry.isDirectory()) {
      manifest.directories.push(relative);
      await walkDirectory(abs, relative, manifest);
    } else if (entry.isFile()) {
      const st = await fs.stat(abs);
      manifest.files.push({ path: relative, bytes: st.size });
    } else {
      throw invalid(`transfer source contains an unsupported file: ${relative}`);
    }
  }
}

/**
 * List the files and directories a transfer will read. Symlinks and special
 * files are rejected so a transfer can never escape the workspace or copy a
 * live device/socket.
 */
export async function transferManifest(
  workspaceDir: string,
  source: string,
): Promise<TransferManifest> {
  const abs = await resolveSource(workspaceDir, source);
  if (!source.endsWith('/')) {
    const st = await fs.stat(abs);
    return { kind: 'file', files: [{ path: '', bytes: st.size }], directories: [] };
  }
  const manifest: TransferManifest = { kind: 'directory', files: [], directories: [] };
  await walkDirectory(abs, '', manifest);
  return manifest;
}

async function assertDirectoryTarget(workspaceDir: string, target: string): Promise<string> {
  assertTransferPath(target, 'target');
  const abs = await safeResolve(workspaceDir, target).catch((err) => {
    throw invalid(String((err as Error).message ?? err));
  });
  const st = await fs.lstat(abs).catch(() => null);
  if (st?.isSymbolicLink()) throw invalid(`transfer target must not be a symbolic link: ${target}`);
  if (st && !st.isDirectory()) throw invalid(`transfer target is not a directory: ${target}`);
  await ensureDir(abs);
  return abs;
}

async function assertFileTarget(workspaceDir: string, target: string): Promise<string> {
  assertTransferPath(target, 'target');
  const abs = await safeResolve(workspaceDir, target).catch((err) => {
    throw invalid(String((err as Error).message ?? err));
  });
  const st = await fs.lstat(abs).catch(() => null);
  if (st?.isSymbolicLink()) throw invalid(`transfer target must not be a symbolic link: ${target}`);
  if (st?.isDirectory()) throw invalid(`transfer target is a directory: ${target}`);
  await ensureDir(path.dirname(abs));
  return abs;
}

async function resolveTargetChild(
  targetRoot: string,
  targetIsDirectory: boolean,
  relative: unknown,
): Promise<string> {
  const rel = normalizeRelative(relative);
  if (!targetIsDirectory) {
    if (rel !== '') throw invalid('a file transfer target must use an empty relative path');
    return targetRoot;
  }
  if (rel === '') return targetRoot;
  return safeResolve(targetRoot, rel).catch(() => {
    throw invalid('path escapes the transfer target');
  });
}

async function assertWritableFile(abs: string): Promise<void> {
  const st = await fs.lstat(abs).catch(() => null);
  if (st?.isSymbolicLink()) throw invalid('transfer target must not be a symbolic link');
  if (st?.isDirectory()) throw invalid('transfer target is a directory');
}

async function assertWritableDirectory(abs: string): Promise<void> {
  const st = await fs.lstat(abs).catch(() => null);
  if (st?.isSymbolicLink()) throw invalid('transfer target must not be a symbolic link');
  if (st && !st.isDirectory()) throw invalid('transfer target is not a directory');
  await ensureDir(abs);
}

async function sha256File(abs: string): Promise<string> {
  const hash = createHash('sha256');
  const handle = await fs.open(abs, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let position = 0;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

function decodeChunk(data: unknown): Buffer {
  if (typeof data !== 'string') throw invalid('data must be base64 text');
  const buffer = Buffer.from(data, 'base64');
  if (buffer.length > 8 * 1024 * 1024) throw invalid('transfer chunk is too large');
  return buffer;
}

export interface TransferWriteArgs {
  path?: string;
  directory?: boolean;
  data?: string;
  offset?: number;
  final?: boolean;
  sha256?: string;
}

/**
 * Coordinator side of a push: write one chunk (or create one directory) into
 * the push target. Paths are relative to the target root.
 */
export async function writeTransfer(
  context: TransferContext,
  args: TransferWriteArgs,
): Promise<{ files: number; bytes: number }> {
  if (context.kind !== 'push') {
    throw new WorkerToolError('forbidden', 'transferWrite is only available to push agents');
  }
  const targetIsDirectory = context.target.endsWith('/');
  const targetRoot = targetIsDirectory
    ? await assertDirectoryTarget(context.workspaceDir, context.target)
    : await assertFileTarget(context.workspaceDir, context.target);
  const abs = await resolveTargetChild(targetRoot, targetIsDirectory, args.path ?? '');
  if (args.directory === true) {
    if (!targetIsDirectory) throw invalid('a directory target requires a directory transfer target');
    await assertWritableDirectory(abs);
    return { files: 0, bytes: 0 };
  }
  if (!targetIsDirectory && args.path !== '' && args.path !== undefined) {
    throw invalid('a file transfer target must use an empty relative path');
  }
  if (targetIsDirectory && (args.path ?? '') === '') {
    throw invalid('a directory transfer target requires a file name');
  }
  const offset = typeof args.offset === 'number' ? args.offset : 0;
  if (!Number.isInteger(offset) || offset < 0) throw invalid('offset must be a non-negative integer');
  const buffer = decodeChunk(args.data ?? '');
  await ensureDir(path.dirname(abs));
  await assertWritableFile(abs);
  const st = await fs.lstat(abs).catch(() => null);
  if (offset === 0) {
    const handle = await fs.open(abs, 'w');
    try {
      if (buffer.length > 0) await handle.write(buffer, 0, buffer.length, 0);
    } finally {
      await handle.close();
    }
  } else {
    if (!st || st.size !== offset) {
      throw new WorkerToolError(
        'transfer_offset_mismatch',
        `target size does not match transfer offset for ${String(args.path ?? '')}`,
      );
    }
    const handle = await fs.open(abs, 'r+');
    try {
      if (buffer.length > 0) await handle.write(buffer, 0, buffer.length, offset);
    } finally {
      await handle.close();
    }
  }
  if (args.final === true) {
    const finalStat = await fs.stat(abs);
    if (finalStat.size !== offset + buffer.length) {
      throw new WorkerToolError('transfer_size_mismatch', 'transfer size did not match its final offset');
    }
    if (typeof args.sha256 === 'string' && args.sha256) {
      const actual = await sha256File(abs);
      if (actual !== args.sha256) {
        throw new WorkerToolError('transfer_hash_mismatch', 'transfer content hash did not match');
      }
    }
  }
  return { files: 0, bytes: buffer.length };
}

export async function listTransfer(
  context: TransferContext,
): Promise<TransferManifest> {
  if (context.kind !== 'pull') {
    throw new WorkerToolError('forbidden', 'transferList is only available to pull agents');
  }
  return transferManifest(context.workspaceDir, context.source);
}

export async function readTransfer(
  context: TransferContext,
  args: { path?: string; offset?: number; length?: number },
): Promise<{ data: string; done: boolean }> {
  if (context.kind !== 'pull') {
    throw new WorkerToolError('forbidden', 'transferRead is only available to pull agents');
  }
  const sourceIsDirectory = context.source.endsWith('/');
  const sourceRoot = await resolveSource(context.workspaceDir, context.source);
  const relative = normalizeRelative(args.path ?? '');
  if (!sourceIsDirectory && relative !== '') {
    throw invalid('a file transfer source must use an empty relative path');
  }
  if (sourceIsDirectory && relative === '') {
    throw invalid('a directory transfer source requires a file name');
  }
  const abs = sourceIsDirectory
    ? await safeResolve(sourceRoot, relative).catch(() => {
        throw invalid('path escapes the transfer source');
      })
    : sourceRoot;
  const st = await fs.lstat(abs).catch(() => null);
  if (!st) throw new WorkerToolError('not_found', `transfer source file not found: ${relative}`);
  if (st.isSymbolicLink()) throw invalid('transfer source must not be a symbolic link');
  if (!st.isFile()) throw invalid('transfer source is not a regular file');
  const offset = typeof args.offset === 'number' ? args.offset : 0;
  const requested = typeof args.length === 'number' ? args.length : TRANSFER_CHUNK_BYTES;
  if (!Number.isInteger(offset) || offset < 0) throw invalid('offset must be a non-negative integer');
  if (!Number.isInteger(requested) || requested <= 0 || requested > TRANSFER_CHUNK_BYTES) {
    throw invalid(`length must be between 1 and ${TRANSFER_CHUNK_BYTES} bytes`);
  }
  if (offset >= st.size) return { data: '', done: true };
  const length = Math.min(requested, st.size - offset);
  const buffer = Buffer.allocUnsafe(length);
  const handle = await fs.open(abs, 'r');
  try {
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    const data = buffer.subarray(0, bytesRead);
    return {
      data: data.toString('base64'),
      done: offset + bytesRead >= st.size,
    };
  } finally {
    await handle.close();
  }
}

async function copyFileAtomic(sourceAbs: string, targetAbs: string): Promise<void> {
  const st = await fs.lstat(targetAbs).catch(() => null);
  if (st?.isSymbolicLink()) throw invalid('transfer target must not be a symbolic link');
  if (st?.isDirectory()) throw invalid('transfer target is a directory');
  await ensureDir(path.dirname(targetAbs));
  const temp = path.join(
    path.dirname(targetAbs),
    `.brook-transfer-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  try {
    await fs.copyFile(sourceAbs, temp);
    await fs.rename(temp, targetAbs);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => undefined);
  }
}

/**
 * Copy a transfer within one workspace. This is what the built-in `local`
 * worker uses: push and pull are both a local file copy between the same
 * coordinator workspace paths.
 */
export async function copyTransferLocal(
  workspaceDir: string,
  transfer: { source: string; target: string },
  signal?: AbortSignal,
): Promise<{ files: number; bytes: number }> {
  assertTransferPath(transfer.source, 'source');
  assertTransferPath(transfer.target, 'target');
  const sourceAbs = await resolveSource(workspaceDir, transfer.source);
  const targetIsDirectory = transfer.target.endsWith('/');
  const targetAbs = targetIsDirectory
    ? await assertDirectoryTarget(workspaceDir, transfer.target)
    : await assertFileTarget(workspaceDir, transfer.target);
  if (sourceAbs === targetAbs) return { files: 0, bytes: 0 };
  if (!transfer.source.endsWith('/')) {
    if (targetIsDirectory) throw invalid('file source requires a file target');
    if (signal?.aborted) throw new Error('transfer aborted');
    await copyFileAtomic(sourceAbs, targetAbs);
    return { files: 1, bytes: (await fs.stat(sourceAbs)).size };
  }
  if (targetAbs.startsWith(sourceAbs + path.sep)) {
    throw new WorkerToolError(
      'transfer_overlap',
      'a directory transfer target cannot be inside its source directory',
    );
  }
  const manifest = await transferManifest(workspaceDir, transfer.source);
  for (const directory of manifest.directories) {
    if (signal?.aborted) throw new Error('transfer aborted');
    const abs = await safeResolve(targetAbs, directory).catch(() => {
      throw invalid('path escapes the transfer target');
    });
    await assertWritableDirectory(abs);
  }
  let bytes = 0;
  for (const file of manifest.files) {
    if (signal?.aborted) throw new Error('transfer aborted');
    const sourceFile = await safeResolve(sourceAbs, file.path).catch(() => {
      throw invalid('path escapes the transfer source');
    });
    const targetFile = await safeResolve(targetAbs, file.path).catch(() => {
      throw invalid('path escapes the transfer target');
    });
    await copyFileAtomic(sourceFile, targetFile);
    bytes += file.bytes;
  }
  return { files: manifest.files.length, bytes };
}

export class TransferRuntime implements AgentRuntime {
  readonly id = TRANSFER_RUNTIME_ID;
  readonly adapterVersion = TRANSFER_ADAPTER_VERSION;
  readonly protocolVersion = AGENT_PROTOCOL_VERSION;

  describe(): AgentRuntimeDescriptor {
    return {
      id: this.id,
      displayName: 'Coordinator file transfer',
      capabilities: {
        ioBindings: ['sandbox-fs'],
        sessionTrace: 'project-files',
        progressEvents: false,
        cancellation: 'process',
        userQuestions: false,
      },
    };
  }

  async health(): Promise<RuntimeHealth> {
    return { ok: true, version: TRANSFER_ADAPTER_VERSION, checkedAt: new Date().toISOString() };
  }

  async start(request: AttemptRequest, host: AttemptHost): Promise<AttemptResult> {
    const transfer = request.task.transfer;
    if (!transfer) {
      return {
        status: 'failed',
        code: 'transfer_invalid',
        message: 'transfer agent has no transfer specification',
      };
    }
    if (host.signal.aborted) {
      return { status: 'failed', code: 'aborted', message: 'transfer stopped before it started' };
    }
    try {
      const result = await copyTransferLocal(
        request.materials.workspaceDir,
        transfer,
        host.signal,
      );
      return {
        status: 'succeeded',
        summary: `${transfer.kind === 'push' ? 'Pushed' : 'Pulled'} ${result.files} file(s) (${result.bytes} bytes)`,
      };
    } catch (err) {
      if (host.signal.aborted) {
        return { status: 'failed', code: 'aborted', message: 'transfer stopped' };
      }
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code: unknown }).code)
          : 'transfer_failed';
      return {
        status: 'failed',
        code,
        message: String((err as Error)?.message ?? err),
      };
    }
  }
}
