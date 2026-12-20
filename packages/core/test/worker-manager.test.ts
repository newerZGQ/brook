import { describe, expect, it } from 'vitest';
import {
  WORKER_PROTOCOL_VERSION,
  WorkerManager,
  type WorkerRegistration,
} from '../src/worker-manager.js';

function registration(
  instanceId: string,
  overrides: Partial<WorkerRegistration> = {},
): WorkerRegistration {
  return {
    instanceId,
    name: 'android',
    protocolVersion: WORKER_PROTOCOL_VERSION,
    runtimes: ['fake'],
    concurrency: 1,
    ...overrides,
  };
}

describe('WorkerManager shared worker names', () => {
  it('keeps multiple registrations per name and prefers the latest one', async () => {
    const manager = new WorkerManager({ sweepIntervalMs: 60_000 });
    try {
      manager.register(registration('android-old'));
      manager.register(registration('android-new'));
      expect(manager.list().filter((worker) => worker.name === 'android')).toHaveLength(2);

      const latest = manager.reserve('android');
      expect(latest?.workerId).toBe('android-new');
      // The newest worker has no free slot left, so the next reservation uses
      // the previous registration with the same name.
      const previous = manager.reserve('android');
      expect(previous?.workerId).toBe('android-old');
      latest?.release();
      previous?.release();

      // Re-registering the same process updates its registration instead of
      // adding another entry, and makes it the most recent worker again.
      manager.register(registration('android-old'));
      expect(manager.list().filter((worker) => worker.name === 'android')).toHaveLength(2);
      const refreshed = manager.reserve('android');
      expect(refreshed?.workerId).toBe('android-old');
      refreshed?.release();
    } finally {
      await manager.shutdown();
    }
  });

  it('selects the latest worker that advertises the required runtime', async () => {
    const manager = new WorkerManager({ sweepIntervalMs: 60_000 });
    try {
      manager.register(registration('android-capable', { runtimes: ['fake'] }));
      manager.register(registration('android-other', { runtimes: ['other'] }));
      expect(manager.canRun('android', 'fake')).toBe(true);
      const reservation = manager.reserve('android', 'fake');
      expect(reservation?.workerId).toBe('android-capable');
      reservation?.release();
    } finally {
      await manager.shutdown();
    }
  });
});
