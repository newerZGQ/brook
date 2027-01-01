import { describe, expect, it } from 'vitest';
import {
  WORKER_PROTOCOL_VERSION,
  WorkerManager,
  type WorkerRegistration,
} from '../src/worker-manager.js';

function registration(overrides: Partial<WorkerRegistration> = {}): WorkerRegistration {
  return {
    instanceId: 'worker-1',
    name: 'android',
    protocolVersion: WORKER_PROTOCOL_VERSION,
    runtimes: ['fake'],
    concurrency: 1,
    workspaceId: 'ws_a',
    ...overrides,
  };
}

describe('worker workspace binding (FR-14)', () => {
  it('bumps the worker protocol version to 5', () => {
    expect(WORKER_PROTOCOL_VERSION).toBe(5);
  });

  it('AC-48 / AC-49: accepts only workers bound to the same workspace', async () => {
    const manager = new WorkerManager({ workspaceId: 'ws_a', sweepIntervalMs: 60_000 });
    try {
      const registered = manager.register(registration());
      expect(registered.name).toBe('android');

      // Missing workspace binding is rejected for protocol v5.
      expect(() =>
        manager.register(registration({ name: 'no-binding', workspaceId: undefined })),
      ).toThrow(/workspaceId/);

      // A worker bound to another workspace is rejected (never dispatched jobs).
      expect(() =>
        manager.register(registration({ name: 'other', workspaceId: 'ws_b' })),
      ).toThrow(/workspace mismatch/);
      expect(manager.list().some((worker) => worker.name === 'other')).toBe(false);
    } finally {
      await manager.shutdown();
    }
  });

  it('keeps legacy single-workspace managers usable without a binding', async () => {
    const manager = new WorkerManager({ sweepIntervalMs: 60_000 });
    try {
      const registered = manager.register(registration({ workspaceId: undefined }));
      expect(registered.name).toBe('android');
    } finally {
      await manager.shutdown();
    }
  });
});
