import { afterEach, describe, expect, it } from 'vitest';
import { runWorker } from '../src/worker.js';

const original = {
  name: process.env.BROOK_WORKER_NAME,
  workspaceId: process.env.BROOK_WORKSPACE_ID,
  coordinator: process.env.BROOK_COORDINATOR_URL,
};

afterEach(() => {
  for (const [key, value] of Object.entries({
    BROOK_WORKER_NAME: original.name,
    BROOK_WORKSPACE_ID: original.workspaceId,
    BROOK_COORDINATOR_URL: original.coordinator,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('worker workspace binding (FR-14)', () => {
  it('AC-50: fails with a readable error when BROOK_WORKSPACE_ID is missing', async () => {
    process.env.BROOK_WORKER_NAME = 'worker-a';
    process.env.BROOK_COORDINATOR_URL = 'http://127.0.0.1:8787';
    delete process.env.BROOK_WORKSPACE_ID;
    await expect(runWorker()).rejects.toThrow(/BROOK_WORKSPACE_ID is required/);
  });

  it('AC-50: rejects a malformed BROOK_WORKSPACE_ID', async () => {
    process.env.BROOK_WORKER_NAME = 'worker-a';
    process.env.BROOK_COORDINATOR_URL = 'http://127.0.0.1:8787';
    process.env.BROOK_WORKSPACE_ID = 'not-a-workspace';
    await expect(runWorker()).rejects.toThrow(/invalid BROOK_WORKSPACE_ID/);
  });
});
