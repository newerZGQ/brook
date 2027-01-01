import {
  AGENT_PROTOCOL_VERSION,
  type AgentRuntimeRegistry,
  type AttemptHost,
  type AttemptRequest,
  type AttemptResult,
  type WorkerToolset,
} from '@brook/agent-runtime';
import type { ProjectActor } from './project-actor.js';
import { sleep } from './fs.js';
import { missingOutputs } from './workspace-probe.js';
import type { WorkerManager, WorkerReservation } from './worker-manager.js';
import { runtimeSupportsMcpServers } from './mcp.js';

export interface AttemptJob {
  role: 'agent' | 'coordinator';
  attemptId: string;
  projectId: string;
  agentId: string;
  round: number;
  token: string;
  request: AttemptRequest;
  tools: WorkerToolset;
  runtimeDir: string;
  worker: string;
}

/** Why a coordinator attempt runs: a failed agent or a completed-agent gate consultation. */
export type CoordinatorTrigger = 'failure' | 'gate';

export interface AttemptEnqueuer {
  enqueue(projectId: string, agentId: string, round: number): void;
  enqueueCoordinator(
    projectId: string,
    agentId: string,
    trigger?: CoordinatorTrigger,
  ): void;
  /** True while a coordinator job for this agent is queued or running. */
  hasPendingCoordinator?(projectId: string, agentId: string): boolean;
  pauseTimeout?(attemptId: string): void;
  resumeTimeout?(attemptId: string): void;
  abortAttempt?(attemptId: string): void;
  /** Interrupt one attempt because its project was paused (resumable, not a failure). */
  pauseAttempt?(attemptId: string): void;
}

export interface SchedulerOptions {
  concurrency: number;
  getActor(projectId: string): ProjectActor | undefined;
  runtimes: AgentRuntimeRegistry;
  workers?: WorkerManager;
  toolApiBase: string;
  graceMs?: number;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

interface QueueItem {
  key: string;
  role: 'agent' | 'coordinator';
  projectId: string;
  agentId: string;
  round: number;
  coordinatorTrigger?: CoordinatorTrigger;
}

/** Attempt result message used when a project pause interrupts an attempt. */
export const PAUSED_ABORT_MESSAGE = 'paused_by_project';
/** Attempt result message used when a project deletion interrupts an attempt. */
export const PROJECT_DELETED_MESSAGE = 'project_deleted';

function pausedByProject(result: AttemptResult): boolean {
  return result.status === 'aborted' && result.message === PAUSED_ABORT_MESSAGE;
}

/**
 * Give the runtime a short chance to report the session it had open when the
 * pause interrupted it, so the resumed attempt can continue that session.
 */
async function settlePausedAbort(
  runtimePromise: Promise<AttemptResult>,
  graceMs: number,
): Promise<AttemptResult> {
  const settled = await Promise.race([
    runtimePromise.catch(() => undefined),
    sleep(graceMs).then(() => undefined),
  ]);
  const sessionRef = settled?.sessionRef;
  return {
    status: 'aborted',
    message: PAUSED_ABORT_MESSAGE,
    ...(sessionRef ? { sessionRef } : {}),
  };
}

export class AttemptScheduler implements AttemptEnqueuer {
  private readonly queue: QueueItem[] = [];
  private readonly queued = new Set<string>();
  /** Coordinator jobs that are queued OR running, until the job settles. */
  private readonly pendingCoordinators = new Set<string>();
  private readonly stopResolvers = new Map<string, (result: AttemptResult) => void>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly timeoutControls = new Map<
    string,
    { pause: () => void; resume: () => void }
  >();
  private readonly inFlight = new Set<Promise<void>>();
  /** In-flight jobs per project, so one project can be stopped on its own. */
  private readonly projectJobs = new Map<string, Set<Promise<void>>>();
  /** Attempt id -> project id for every attempt that currently has a controller. */
  private readonly attemptProjects = new Map<string, string>();
  /** Projects whose data is being removed; never enqueue work for them again. */
  private readonly stoppedProjects = new Set<string>();
  private readonly unhealthyRuntimes = new Set<string>();
  private running = 0;
  private stopping = false;
  private paused = false;
  /** At most one attempt per project at a time (global cap is separate). */
  private readonly busyProjects = new Set<string>();

  constructor(private readonly options: SchedulerOptions) {}

  /** Current global attempt limit. */
  get concurrency(): number {
    return this.options.concurrency;
  }

  /**
   * Change the global attempt limit while the coordinator is running. Raising it
   * starts queued attempts immediately; lowering it never interrupts an attempt
   * that already started and only keeps new ones from starting.
   */
  setConcurrency(concurrency: number): void {
    if (!Number.isFinite(concurrency)) return;
    const next = Math.max(1, Math.trunc(concurrency));
    if (this.options.concurrency === next) return;
    this.options.concurrency = next;
    this.options.log?.('attempt concurrency changed', { concurrency: next });
    this.pump();
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.pump();
  }

  wake(): void {
    this.pump();
  }

  enqueue(projectId: string, agentId: string, round: number): void {
    if (this.stopping) return;
    if (this.stoppedProjects.has(projectId)) return;
    const key = `${projectId}:${agentId}:${round}`;
    if (this.queued.has(key)) return;
    this.queued.add(key);
    this.queue.push({ key, role: 'agent', projectId, agentId, round });
    this.pump();
  }

  enqueueCoordinator(
    projectId: string,
    agentId: string,
    trigger: CoordinatorTrigger = 'failure',
  ): void {
    if (this.stopping) return;
    if (this.stoppedProjects.has(projectId)) return;
    const key = `${projectId}:coordinator:${agentId}`;
    if (this.queued.has(key)) return;
    this.queued.add(key);
    this.pendingCoordinators.add(key);
    this.queue.push({
      key,
      role: 'coordinator',
      projectId,
      agentId,
      round: 0,
      coordinatorTrigger: trigger,
    });
    this.pump();
  }

  /**
   * True while a coordinator job for this agent is queued or running. Covers
   * the window between leaving the queue and landing on disk, so the
   * notification layer never misreads a retrying failure as final.
   */
  hasPendingCoordinator(projectId: string, agentId: string): boolean {
    return this.pendingCoordinators.has(`${projectId}:coordinator:${agentId}`);
  }

  pauseTimeout(attemptId: string): void {
    this.timeoutControls.get(attemptId)?.pause();
  }

  resumeTimeout(attemptId: string): void {
    this.timeoutControls.get(attemptId)?.resume();
  }

  abortAttempt(attemptId: string): void {
    this.controllers.get(attemptId)?.abort();
    this.stopResolvers.get(attemptId)?.({
      status: 'failed',
      code: 'aborted_by_owner',
      message: 'attempt stopped by owner',
    });
  }

  pauseAttempt(attemptId: string): void {
    this.controllers.get(attemptId)?.abort();
    this.stopResolvers.get(attemptId)?.({
      status: 'aborted',
      message: PAUSED_ABORT_MESSAGE,
    });
  }

  /**
   * Drop every queued and interrupt every in-flight attempt of one project.
   * Used before a project is deleted so no agent keeps running afterwards.
   */
  async stopProject(projectId: string): Promise<void> {
    this.stoppedProjects.add(projectId);
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const item = this.queue[index]!;
      if (item.projectId !== projectId) continue;
      this.queued.delete(item.key);
      if (item.role === 'coordinator') this.pendingCoordinators.delete(item.key);
      this.queue.splice(index, 1);
    }
    for (const [attemptId, owner] of [...this.attemptProjects]) {
      if (owner !== projectId) continue;
      this.controllers.get(attemptId)?.abort();
      this.stopResolvers.get(attemptId)?.({
        status: 'aborted',
        message: PROJECT_DELETED_MESSAGE,
      });
    }
    const jobs = [...(this.projectJobs.get(projectId) ?? [])];
    if (jobs.length === 0) return;
    await Promise.race([
      Promise.allSettled(jobs),
      sleep(this.options.graceMs ?? 5000),
    ]);
  }

  private pump(): void {
    if (this.paused) return;
    while (!this.stopping && this.running < this.options.concurrency) {
      // Pick the earliest queued agent whose project has no active attempt.
      // A project's own queue stays in FIFO order because the earlier item for
      // that project is always chosen before its later items.
      const index = this.queue.findIndex((item) => !this.busyProjects.has(item.projectId));
      if (index === -1) break;
      const [item] = this.queue.splice(index, 1);
      this.queued.delete(item.key);
      this.busyProjects.add(item.projectId);
      this.running += 1;
      const promise = this.startJob(item)
        .catch((err) => {
          this.options.log?.('attempt job crashed', { error: String((err as Error)?.message ?? err) });
        })
        .finally(() => {
          this.running -= 1;
          this.busyProjects.delete(item.projectId);
          if (item.role === 'coordinator') this.pendingCoordinators.delete(item.key);
          this.inFlight.delete(promise);
          const projectSet = this.projectJobs.get(item.projectId);
          projectSet?.delete(promise);
          if (projectSet && projectSet.size === 0) this.projectJobs.delete(item.projectId);
          this.pump();
        });
      this.inFlight.add(promise);
      const projectSet = this.projectJobs.get(item.projectId) ?? new Set<Promise<void>>();
      projectSet.add(promise);
      this.projectJobs.set(item.projectId, projectSet);
    }
  }

  private async startJob(item: QueueItem): Promise<void> {
    const actor = this.options.getActor(item.projectId);
    if (!actor) return;
    const target = item.role === 'coordinator' ? 'local' : actor.workerTarget(item.agentId);
    let reservation: WorkerReservation | undefined;
    if (target !== 'local' && this.options.workers) {
      reservation = this.options.workers.reserve(target) ?? undefined;
      if (!reservation) {
        await actor.parkForWorker(item.agentId, item.round);
        return;
      }
    }
    try {
      const job =
        item.role === 'coordinator'
          ? await actor.prepareCoordinatorAttempt(
              item.agentId,
              item.coordinatorTrigger ?? 'failure',
            )
          : await actor.prepareAttempt(item.agentId, item.round);
      if (!job) return;
      const finishAttempt = (attemptId: string, result: AttemptResult) =>
        job.role === 'coordinator'
          ? actor.finishCoordinatorAttempt(attemptId, result)
          : actor.finishAttempt(attemptId, result);

      if (job.worker !== 'local') {
        await this.startRemoteJob(job, actor, reservation);
        return;
      }

    const runtime = this.options.runtimes.get(job.request.profile.runtimeId);
    if (!runtime) {
      await finishAttempt(job.attemptId, {
        status: 'failed',
        code: 'agent_unavailable',
        message: `agent runtime not registered: ${job.request.profile.runtimeId}`,
      });
      return;
    }

    if (
      job.request.task.askUserLevel !== 'off' &&
      runtime.describe().capabilities.userQuestions !== true
    ) {
      await finishAttempt(job.attemptId, {
        status: 'failed',
        code: 'agent_questions_unsupported',
        message: `agent runtime ${runtime.id} does not support owner questions required by ask_user_level ${job.request.task.askUserLevel}`,
      });
      return;
    }
    if (
      job.request.task.mcp &&
      job.request.task.mcp.length > 0 &&
      !runtimeSupportsMcpServers(runtime, job.request.task.mcp)
    ) {
      await finishAttempt(job.attemptId, {
        status: 'failed',
        code: 'mcp_unsupported_runtime',
        message: `agent runtime ${runtime.id} cannot enforce the selected MCP servers`,
      });
      return;
    }

    if (this.unhealthyRuntimes.has(runtime.id)) {
      const health = await runtime.health(job.request.profile).catch(() => ({ ok: false }));
      if (!health.ok) {
        await finishAttempt(job.attemptId, {
          status: 'failed',
          code: 'agent_unavailable',
          message: `agent runtime is unhealthy: ${runtime.id}`,
        });
        return;
      }
      this.unhealthyRuntimes.delete(runtime.id);
    }

    const controller = new AbortController();
    this.controllers.set(job.attemptId, controller);
    this.attemptProjects.set(job.attemptId, job.projectId);
    const host: AttemptHost = {
      signal: controller.signal,
      tools: job.tools,
      askUser: (question, signal) => actor.askQuestionAndWait(job.attemptId, question, signal),
      runtimeDir: job.runtimeDir,
      report: () => undefined,
      toolBridge: {
        baseUrl: this.options.toolApiBase.replace(/\/$/, ''),
        attemptId: job.attemptId,
        token: job.token,
        protocolVersion: AGENT_PROTOCOL_VERSION,
      },
    };

    let timeoutHandle: NodeJS.Timeout | undefined;
    let timedOut = false;
    let timeoutRemainingMs = job.request.timeoutMs;
    let timeoutStartedAt: number | null = null;
    let timeoutPaused = false;
    let timeoutSettled = false;
    let resolveTimeout: (result: AttemptResult) => void = () => undefined;
    const armTimeout = () => {
      if (timeoutSettled || timeoutPaused) return;
      timeoutStartedAt = Date.now();
      timeoutHandle = setTimeout(() => {
        if (timeoutSettled) return;
        timeoutHandle = undefined;
        timeoutStartedAt = null;
        timeoutRemainingMs = 0;
        timedOut = true;
        controller.abort();
        resolveTimeout({
          status: 'failed',
          code: 'timeout',
          message: `attempt timed out after ${job.request.timeoutMs}ms`,
        });
      }, Math.max(0, timeoutRemainingMs));
    };
    const pauseTimeout = () => {
      if (timeoutSettled || timeoutPaused) return;
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      if (timeoutStartedAt !== null) {
        timeoutRemainingMs = Math.max(0, timeoutRemainingMs - (Date.now() - timeoutStartedAt));
        timeoutStartedAt = null;
      }
      timeoutPaused = true;
    };
    const resumeTimeout = () => {
      if (timeoutSettled || !timeoutPaused) return;
      timeoutPaused = false;
      armTimeout();
    };
    this.timeoutControls.set(job.attemptId, { pause: pauseTimeout, resume: resumeTimeout });
    const runtimePromise: Promise<AttemptResult> = Promise.resolve()
      .then(() => runtime.start(job.request, host))
      .catch(
        (err): AttemptResult => ({
          status: 'failed',
          code: 'adapter_error',
          message: String((err as Error)?.message ?? err),
        }),
      );
    const timeoutPromise = new Promise<AttemptResult>((resolve) => {
      resolveTimeout = resolve;
    });
    const stopPromise = new Promise<AttemptResult>((resolve) => {
      this.stopResolvers.set(job.attemptId, resolve);
    });
    armTimeout();

    let result = await Promise.race([runtimePromise, timeoutPromise, stopPromise]);
    timeoutSettled = true;
    if (timeoutHandle) clearTimeout(timeoutHandle);
    this.timeoutControls.delete(job.attemptId);
    this.stopResolvers.delete(job.attemptId);
    this.controllers.delete(job.attemptId);
    this.attemptProjects.delete(job.attemptId);

    if (!timedOut && pausedByProject(result)) {
      result = await settlePausedAbort(runtimePromise, this.options.graceMs ?? 5000);
    }

    if (timedOut || result.status === 'failed' && result.code === 'service_stopping') {
      // The attempt has already lost its token; wait briefly for the adapter to
      // stop the underlying process, then record the failure.
      const graceMs = this.options.graceMs ?? 5000;
      const settled = await Promise.race([
        runtimePromise.then(() => true),
        sleep(graceMs).then(() => false),
      ]);
      if (!settled) {
        this.unhealthyRuntimes.add(runtime.id);
        this.options.log?.('attempt did not settle within grace period', {
          attemptId: job.attemptId,
          runtimeId: runtime.id,
        });
      }
      result = timedOut
        ? {
            status: 'failed',
            code: 'timeout',
            message: `attempt timed out after ${job.request.timeoutMs}ms`,
          }
        : { status: 'failed', code: 'service_stopping', message: 'service stopping' };
    }

    if (
      result.status === 'succeeded' &&
      job.role === 'agent' &&
      !job.request.task.transfer &&
      job.request.task.outputs.length > 0
    ) {
      const missing = missingOutputs(
        job.request.materials.workspaceDir,
        job.request.task.outputs,
      );
      if (missing.length > 0) {
        result = {
          status: 'failed',
          code: 'missing_outputs',
          message: `declared outputs are missing: ${missing.join(', ')}`,
        };
      }
    }

      await finishAttempt(job.attemptId, result);
    } finally {
      reservation?.release();
    }
  }

  private async startRemoteJob(
    job: AttemptJob,
    actor: ProjectActor,
    reservation?: WorkerReservation,
  ): Promise<void> {
    const workers = this.options.workers;
    if (!workers) {
      await actor.finishAttempt(job.attemptId, {
        status: 'failed',
        code: 'worker_unavailable',
        message: 'worker dispatch is not configured',
      });
      return;
    }
    if (!workers.canRun(job.worker, job.request.profile.runtimeId)) {
      await actor.finishAttempt(job.attemptId, {
        status: 'failed',
        code: 'agent_unavailable',
        message: `worker ${job.worker} cannot run ${job.request.profile.runtimeId}`,
      });
      return;
    }

    const controller = new AbortController();
    this.controllers.set(job.attemptId, controller);
    this.attemptProjects.set(job.attemptId, job.projectId);
    let timeoutHandle: NodeJS.Timeout | undefined;
    let timedOut = false;
    let timeoutRemainingMs = job.request.timeoutMs;
    let timeoutStartedAt: number | null = null;
    let timeoutPaused = false;
    let timeoutSettled = false;
    let resolveTimeout: (result: AttemptResult) => void = () => undefined;
    const armTimeout = () => {
      if (timeoutSettled || timeoutPaused) return;
      timeoutStartedAt = Date.now();
      timeoutHandle = setTimeout(() => {
        if (timeoutSettled) return;
        timeoutHandle = undefined;
        timeoutStartedAt = null;
        timeoutRemainingMs = 0;
        timedOut = true;
        controller.abort();
        resolveTimeout({
          status: 'failed',
          code: 'timeout',
          message: `attempt timed out after ${job.request.timeoutMs}ms`,
        });
      }, Math.max(0, timeoutRemainingMs));
    };
    const pauseTimeout = () => {
      if (timeoutSettled || timeoutPaused) return;
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      if (timeoutStartedAt !== null) {
        timeoutRemainingMs = Math.max(0, timeoutRemainingMs - (Date.now() - timeoutStartedAt));
        timeoutStartedAt = null;
      }
      timeoutPaused = true;
    };
    const resumeTimeout = () => {
      if (timeoutSettled || !timeoutPaused) return;
      timeoutPaused = false;
      armTimeout();
    };
    this.timeoutControls.set(job.attemptId, { pause: pauseTimeout, resume: resumeTimeout });
    const timeoutPromise = new Promise<AttemptResult>((resolve) => {
      resolveTimeout = resolve;
    });
    const stopPromise = new Promise<AttemptResult>((resolve) => {
      this.stopResolvers.set(job.attemptId, resolve);
    });
    const runtimePromise: Promise<AttemptResult> = workers
      .dispatch({
        worker: job.worker,
        attemptId: job.attemptId,
        token: job.token,
        request: job.request,
        onAccepted: () => armTimeout(),
        signal: controller.signal,
        reservation,
      })
      .catch(
        (err): AttemptResult => ({
          status: 'failed',
          code: 'worker_dispatch_failed',
          message: String((err as Error)?.message ?? err),
        }),
      );

    const raced = await Promise.race([runtimePromise, timeoutPromise, stopPromise]);
    timeoutSettled = true;
    if (timeoutHandle) clearTimeout(timeoutHandle);
    this.timeoutControls.delete(job.attemptId);
    this.stopResolvers.delete(job.attemptId);
    this.controllers.delete(job.attemptId);
    this.attemptProjects.delete(job.attemptId);
    const result =
      !timedOut && pausedByProject(raced)
        ? await settlePausedAbort(runtimePromise, this.options.graceMs ?? 5000)
        : raced;
    // The remote attempt may still be running on the worker. finishAttempt
    // revokes its token and the worker will observe the cancellation through
    // its status poll. The worker manager owns any late completion payload.
    await actor.finishAttempt(
      job.attemptId,
      timedOut
        ? {
            status: 'failed',
            code: 'timeout',
            message: `attempt timed out after ${job.request.timeoutMs}ms`,
          }
        : result,
    );
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.pendingCoordinators.clear();
    for (const [attemptId, resolve] of this.stopResolvers) {
      this.controllers.get(attemptId)?.abort();
      resolve({ status: 'failed', code: 'service_stopping', message: 'service stopping' });
    }
    this.stopResolvers.clear();
    if (this.inFlight.size > 0) {
      await Promise.race([
        Promise.allSettled([...this.inFlight]),
        sleep(this.options.graceMs ?? 5000),
      ]);
    }
  }

  pendingCount(): number {
    return this.queue.length + this.running;
  }
}
