import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface FileLockOptions {
  /** Maximum time to wait for the lock before giving up. Default 15s. */
  timeoutMs?: number;
  /** Poll interval while waiting. Default 100ms. */
  pollMs?: number;
  /** Age after which an existing lock file is treated as stale. Default 60s. */
  staleMs?: number;
}

export class FileLockTimeoutError extends Error {
  constructor(readonly lockPath: string, timeoutMs: number) {
    super(`timed out waiting for lock ${lockPath} after ${timeoutMs}ms`);
    this.name = 'FileLockTimeoutError';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run `fn` while holding an exclusive lock file at `lockPath`.
 *
 * The lock is an exclusively-created file (`wx`) containing `${pid}:${ISO}`.
 * Existing locks are polled for up to `timeoutMs`; a lock older than `staleMs`
 * (for example left behind by a crashed process) is removed once and retried.
 * The lock file is always removed in `finally`, ignoring ENOENT.
 */
export async function withFileLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const pollMs = options.pollMs ?? 100;
  const staleMs = options.staleMs ?? 60_000;
  const started = Date.now();
  let staleRemoved = false;

  await fs.mkdir(path.dirname(lockPath), { recursive: true });

  for (;;) {
    try {
      const handle = await fs.open(lockPath, 'wx');
      try {
        await handle.writeFile(`${process.pid}:${new Date().toISOString()}\n`);
      } finally {
        await handle.close();
      }
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw err;
      if (!staleRemoved) {
        const stat = await fs.stat(lockPath).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > staleMs) {
          await fs.rm(lockPath, { force: true });
          staleRemoved = true;
          continue;
        }
      }
      if (Date.now() - started >= timeoutMs) {
        throw new FileLockTimeoutError(lockPath, timeoutMs);
      }
      await sleep(pollMs);
    }
  }

  try {
    return await fn();
  } finally {
    await fs.rm(lockPath, { force: true }).catch(() => undefined);
  }
}
