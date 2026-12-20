import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  copyTransferLocal,
  listTransfer,
  readTransfer,
  transferManifest,
  writeTransfer,
  type TransferContext,
} from '../src/transfer.js';

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'brook-transfer-test-'));
}

describe('transfer operations', () => {
  it('writes a push target in chunks and verifies the final content', async () => {
    const dir = await tempDir();
    try {
      const content = Buffer.from('hello transfer');
      const split = 5;
      const context: TransferContext = {
        kind: 'push',
        source: 'unused',
        target: 'out/report.txt',
        workspaceDir: dir,
      };
      const hash = createHash('sha256').update(content).digest('hex');
      await writeTransfer(context, {
        path: '',
        data: content.subarray(0, split).toString('base64'),
        offset: 0,
        final: false,
      });
      await writeTransfer(context, {
        path: '',
        data: content.subarray(split).toString('base64'),
        offset: split,
        final: true,
        sha256: hash,
      });
      expect(await readFile(path.join(dir, 'out/report.txt'), 'utf8')).toBe('hello transfer');
      await expect(
        writeTransfer(context, {
          path: '',
          data: '',
          offset: 999,
          final: false,
        }),
      ).rejects.toThrow();
      await expect(
        writeTransfer(context, {
          path: '',
          data: content.toString('base64'),
          offset: 0,
          final: true,
          sha256: 'not-the-hash',
        }),
      ).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('lists pull sources and reads them in chunks', async () => {
    const dir = await tempDir();
    try {
      await mkdir(path.join(dir, 'source', 'nested'), { recursive: true });
      await writeFile(path.join(dir, 'source', 'a.txt'), 'alpha');
      await writeFile(path.join(dir, 'source', 'nested', 'b.txt'), 'beta');
      const context: TransferContext = {
        kind: 'pull',
        source: 'source/',
        target: 'unused',
        workspaceDir: dir,
      };
      const manifest = await transferManifest(dir, context.source);
      expect(manifest.kind).toBe('directory');
      expect(manifest.files.map((file) => file.path)).toEqual(['a.txt', 'nested/b.txt']);
      expect(manifest.directories).toEqual(['nested']);
      expect(await listTransfer(context)).toEqual(manifest);
      const chunk = await readTransfer(context, {
        path: 'nested/b.txt',
        offset: 0,
        length: 2,
      });
      expect(chunk).toEqual({ data: Buffer.from('be').toString('base64'), done: false });
      const rest = await readTransfer(context, {
        path: 'nested/b.txt',
        offset: 2,
        length: 8,
      });
      expect(rest).toEqual({ data: Buffer.from('ta').toString('base64'), done: true });
      await expect(
        readTransfer(context, { path: '../outside.txt', offset: 0, length: 1 }),
      ).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('copies a directory locally and rejects a target inside its source', async () => {
    const dir = await tempDir();
    try {
      await mkdir(path.join(dir, 'from', 'nested'), { recursive: true });
      await writeFile(path.join(dir, 'from', 'a.txt'), 'alpha');
      await writeFile(path.join(dir, 'from', 'nested', 'b.txt'), 'beta');
      const result = await copyTransferLocal(dir, {
        source: 'from/',
        target: 'to/',
      });
      expect(result).toEqual({ files: 2, bytes: 9 });
      expect(await readFile(path.join(dir, 'to', 'a.txt'), 'utf8')).toBe('alpha');
      expect(await readFile(path.join(dir, 'to', 'nested', 'b.txt'), 'utf8')).toBe('beta');
      await expect(
        copyTransferLocal(dir, { source: 'from/', target: 'from/copy/' }),
      ).rejects.toThrow(/inside its source/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
