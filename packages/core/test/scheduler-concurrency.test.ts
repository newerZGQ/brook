import { describe, expect, it } from 'vitest';
import {
  AGENT_PROTOCOL_VERSION,
  AgentRuntimeRegistry,
  type AgentRuntime,
  type AgentRuntimeDescriptor,
  type AttemptHost,
  type AttemptRequest,
  type AttemptResult,
  type ResolvedAgentProfile,
  type WorkerToolset,
} from '@brook/agent-runtime';
import { AttemptScheduler, type AttemptJob } from '../src/scheduler.js';
import type { ProjectActor } from '../src/project-actor.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Runtime that keeps every attempt in flight until the test releases it. */
class BlockingRuntime implements AgentRuntime {
  readonly id = 'stub';
  readonly adapterVersion = '0.0.1';
  readonly protocolVersion = AGENT_PROTOCOL_VERSION;
  readonly started: string[] = [];
  private readonly releases = new Map<string, () => void>();

  describe(): AgentRuntimeDescriptor {
    return {
      id: this.id,
      displayName: 'Blocking stub',
      capabilities: {
        ioBindings: ['tool-bridge'],
        sessionTrace: 'none',
        progressEvents: true,
        cancellation: 'native',
        userQuestions: false,
      },
    };
  }

  async health(): Promise<{ ok: boolean }> {
    return { ok: true };
  }

  start(request: AttemptRequest, _host: AttemptHost): Promise<AttemptResult> {
    this.started.push(request.attemptId);
    return new Promise<AttemptResult>((resolve) => {
      this.releases.set(request.attemptId, () => resolve({ status: 'succeeded' }));
    });
  }

  release(attemptId: string): void {
    const release = this.releases.get(attemptId);
    if (!release) throw new Error(`attempt is not running: ${attemptId}`);
    this.releases.delete(attemptId);
    release();
  }

  releaseAll(): void {
    for (const release of [...this.releases.values()]) release();
    this.releases.clear();
  }
}

function attemptRequest(attemptId: string, agentId: string): AttemptRequest {
  const profile: ResolvedAgentProfile = {
    id: 'stub-profile',
    runtimeId: 'stub',
    options: {},
    adapterVersion: '0.0.1',
  };
  return {
    attemptId,
    projectId: 'project',
    agentId,
    round: 1,
    attempt: 1,
    profile,
    task: { askUserLevel: 'off', mcp: [], outputs: [] },
    materials: { workspaceDir: '/tmp/brook-scheduler-concurrency-test' },
    timeoutMs: 10_000,
  } as unknown as AttemptRequest;
}

interface Harness {
  scheduler: AttemptScheduler;
  runtime: BlockingRuntime;
  finished: string[];
  close: () => Promise<void>;
}

function setup(concurrency: number): Harness {
  const runtime = new BlockingRuntime();
  const runtimes = new AgentRuntimeRegistry();
  runtimes.register('stub', runtime);
  const finished: string[] = [];

  const actor = {
    workerTarget: () => 'local',
    parkForWorker: async () => undefined,
    prepareAttempt: async (agentId: string, round: number): Promise<AttemptJob> => {
      const attemptId = `${agentId}-r${round}`;
      return {
        role: 'agent',
        attemptId,
        projectId: 'project',
        agentId,
        round,
        token: `token-${attemptId}`,
        request: attemptRequest(attemptId, agentId),
        tools: {} as WorkerToolset,
        runtimeDir: '/tmp/brook-scheduler-concurrency-test/runtime',
        worker: 'local',
      };
    },
    finishAttempt: async (attemptId: string) => {
      finished.push(attemptId);
    },
  } as unknown as ProjectActor;

  const scheduler = new AttemptScheduler({
    concurrency,
    getActor: () => actor,
    runtimes,
    toolApiBase: 'http://127.0.0.1:1',
    graceMs: 20,
  });

  return {
    scheduler,
    runtime,
    finished,
    close: async () => {
      runtime.releaseAll();
      await scheduler.stop();
    },
  };
}

describe('AttemptScheduler live concurrency', () => {
  it('starts queued attempts as soon as the limit is raised', async () => {
    const harness = setup(1);
    try {
      harness.scheduler.enqueue('p1', 'p1-a1', 1);
      harness.scheduler.enqueue('p2', 'p2-a1', 1);
      await waitFor(() => harness.runtime.started.length === 1);
      await flush();
      expect(harness.runtime.started).toEqual(['p1-a1-r1']);

      harness.scheduler.setConcurrency(2);
      expect(harness.scheduler.concurrency).toBe(2);
      await waitFor(() => harness.runtime.started.length === 2);
      expect(harness.runtime.started).toEqual(['p1-a1-r1', 'p2-a1-r1']);
    } finally {
      await harness.close();
    }
  });

  it('lets in-flight attempts finish when the limit is lowered and holds new ones', async () => {
    const harness = setup(2);
    try {
      harness.scheduler.enqueue('p1', 'p1-a1', 1);
      harness.scheduler.enqueue('p2', 'p2-a1', 1);
      await waitFor(() => harness.runtime.started.length === 2);

      harness.scheduler.setConcurrency(1);
      harness.scheduler.enqueue('p3', 'p3-a1', 1);
      await flush();
      // Both running attempts keep running; the new one waits for capacity.
      expect(harness.runtime.started).toEqual(['p1-a1-r1', 'p2-a1-r1']);
      expect(harness.finished).toEqual([]);

      harness.runtime.release('p1-a1-r1');
      await waitFor(() => harness.finished.includes('p1-a1-r1'));
      await flush();
      // One attempt finished, but the lowered limit still holds the queue.
      expect(harness.runtime.started).toEqual(['p1-a1-r1', 'p2-a1-r1']);

      harness.scheduler.setConcurrency(2);
      await waitFor(() => harness.runtime.started.length === 3);
      expect(harness.runtime.started).toEqual(['p1-a1-r1', 'p2-a1-r1', 'p3-a1-r1']);
    } finally {
      await harness.close();
    }
  });

  it('ignores no-op and non-finite limits', async () => {
    const harness = setup(3);
    try {
      harness.scheduler.setConcurrency(3);
      harness.scheduler.setConcurrency(Number.NaN);
      expect(harness.scheduler.concurrency).toBe(3);
      harness.scheduler.setConcurrency(0);
      expect(harness.scheduler.concurrency).toBe(1);
    } finally {
      await harness.close();
    }
  });

  it('passes the coordinator trigger type through the queue', async () => {
    const seen: Array<[string, string | undefined]> = [];
    const actor = {
      prepareCoordinatorAttempt: async (agentId: string, trigger?: string) => {
        seen.push([agentId, trigger]);
        return null;
      },
    } as unknown as ProjectActor;
    const scheduler = new AttemptScheduler({
      concurrency: 1,
      getActor: () => actor,
      runtimes: new AgentRuntimeRegistry(),
      toolApiBase: 'http://127.0.0.1:1',
      graceMs: 20,
    });
    try {
      scheduler.enqueueCoordinator('p1', 'reviewer', 'gate');
      await waitFor(() => seen.length === 1);
      expect(seen[0]).toEqual(['reviewer', 'gate']);
      scheduler.enqueueCoordinator('p1', 'implementer');
      await waitFor(() => seen.length === 2);
      expect(seen[1]).toEqual(['implementer', 'failure']);
    } finally {
      await scheduler.stop();
    }
  });
});
