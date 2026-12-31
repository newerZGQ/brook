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

describe('WorkerManager unique worker names', () => {
  it('replaces the previous registration and fences the displaced process', async () => {
    const manager = new WorkerManager({ sweepIntervalMs: 60_000 });
    try {
      manager.register(registration('android-old'));
      manager.register(registration('android-new'));
      const android = manager.list().filter((worker) => worker.name === 'android');
      expect(android).toHaveLength(1);
      expect(android[0]?.id).toBe('android-new');

      const current = manager.reserve('android');
      expect(current?.workerId).toBe('android-new');
      current?.release();

      // The displaced process cannot poll, heartbeat, or register again.
      expect(() => manager.heartbeat('android', 'android-old')).toThrow();
      expect(() => manager.register(registration('android-old'))).toThrow();

      // Re-registering the current process keeps its single registration.
      manager.register(registration('android-new'));
      expect(manager.list().filter((worker) => worker.name === 'android')).toHaveLength(1);
    } finally {
      await manager.shutdown();
    }
  });

  it('reports the runtime of the single registration', async () => {
    const manager = new WorkerManager({ sweepIntervalMs: 60_000 });
    try {
      manager.register(registration('android-capable', { runtimes: ['fake'] }));
      expect(manager.canRun('android', 'fake')).toBe(true);
      manager.register(registration('android-other', { runtimes: ['other'] }));
      expect(manager.canRun('android', 'fake')).toBe(false);
      expect(manager.canRun('android', 'other')).toBe(true);
      const reservation = manager.reserve('android', 'fake');
      expect(reservation).toBeNull();
      reservation?.release();
    } finally {
      await manager.shutdown();
    }
  });

  it('updates the local worker concurrency for the worker listing', async () => {
    let changes = 0;
    const manager = new WorkerManager({
      sweepIntervalMs: 60_000,
      localConcurrency: 1,
      onChange: () => {
        changes += 1;
      },
    });
    try {
      const local = () => manager.list().find((worker) => worker.local);
      expect(local()?.concurrency).toBe(1);

      manager.setLocalConcurrency(4);
      expect(local()?.concurrency).toBe(4);
      expect(changes).toBeGreaterThan(0);

      // Setting the same value again does not notify listeners.
      const seen = changes;
      manager.setLocalConcurrency(4);
      expect(changes).toBe(seen);
    } finally {
      await manager.shutdown();
    }
  });
});
