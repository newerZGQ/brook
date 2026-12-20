import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  WorkerInfo,
} from '@brook/contracts';
import type {
  AttemptRequest,
  AttemptResult,
  ResolvedAgentProfile,
  TaskPackage,
} from '@brook/agent-runtime';
import { AppError, badRequest, notFound } from './errors.js';

export const WORKER_PROTOCOL_VERSION = 3;
export const LOCAL_WORKER_NAME = 'local';

export interface WorkerRegistration {
  name: string;
  protocolVersion: number;
  version?: string;
  runtimes: string[];
  concurrency: number;
}

export interface WorkerJobFile {
  kind: 'input' | 'current';
  path: string;
  data: string;
}

export interface WorkerJobRequest {
  attemptId: string;
  projectId: string;
  nodeId: string;
  round: number;
  attempt: number;
  profile: ResolvedAgentProfile;
  task: TaskPackage;
  timeoutMs: number;
}

export interface WorkerJobPayload {
  schema: 'worker-job/v1';
  worker: string;
  attemptId: string;
  token: string;
  request: WorkerJobRequest;
  files: WorkerJobFile[];
  returnPaths: string[];
}

export interface WorkerReturnedFile {
  path: string;
  data: string;
}

export interface WorkerCompletionPayload {
  schema: 'worker-completion/v1';
  attemptId: string;
  token: string;
  result: AttemptResult;
  files?: WorkerReturnedFile[];
  logs?: WorkerReturnedFile[];
  sessions?: WorkerReturnedFile[];
}

export interface RemoteDispatchJob {
  worker: string;
  attemptId: string;
  token: string;
  request: AttemptRequest;
  returnPaths: string[];
  onAccepted?: () => void;
  signal?: AbortSignal;
  reservation?: WorkerReservation;
}

export interface WorkerReservation {
  readonly worker: string;
  release(): void;
}

interface PendingJob {
  attemptId: string;
  worker: string;
  payload: WorkerJobPayload;
  onAccepted?: () => void;
  resolve: (result: AttemptResult) => void;
  signal?: AbortSignal;
  cancelled: boolean;
  accepted: boolean;
  context: {
    attemptDir: string;
    stagingDir: string;
    outputPaths: Set<string>;
  };
}

interface DeliveredJob {
  pending: PendingJob;
  attemptDir: string;
  stagingDir: string;
  outputPaths: Set<string>;
}

interface Waiter {
  resolve: (job: WorkerJobPayload | null) => void;
  timer: NodeJS.Timeout;
}

interface WorkerState {
  name: string;
  online: boolean;
  local: boolean;
  protocolVersion: number;
  version?: string;
  runtimes: string[];
  concurrency: number;
  lastSeen: string | null;
  active: Map<string, DeliveredJob>;
  pending: PendingJob[];
  waiters: Waiter[];
  reserved: number;
}

export interface WorkerManagerOptions {
  now?: () => Date;
  offlineAfterMs?: number;
  sweepIntervalMs?: number;
  localRuntimes?: string[];
  localConcurrency?: number;
  onChange?: () => void;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

function safeRelativePath(input: string): string {
  if (!input || input.includes('\0') || input.includes('\\') || path.posix.isAbsolute(input)) {
    throw badRequest(`invalid worker file path: ${input}`);
  }
  const normalized = path.posix.normalize(input);
  if (normalized === '..' || normalized.startsWith('../') || normalized === '.') {
    throw badRequest(`worker file path escapes the attempt: ${input}`);
  }
  return normalized;
}

function resolveInside(base: string, rel: string): string {
  const normalized = safeRelativePath(rel);
  const root = path.resolve(base);
  const abs = path.resolve(root, normalized);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw badRequest(`worker file path escapes the attempt: ${rel}`);
  }
  return abs;
}

async function collectFiles(
  root: string,
  kind: WorkerJobFile['kind'],
): Promise<WorkerJobFile[]> {
  const out: WorkerJobFile[] = [];
  const walk = async (dir: string, prefix: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(abs, rel);
      } else if (entry.isFile()) {
        out.push({
          kind,
          path: rel,
          data: (await fs.readFile(abs)).toString('base64'),
        });
      }
    }
  };
  await walk(root, '');
  return out;
}

/**
 * Registry of worker processes and the bridge that delivers coordinator-side
 * attempts to them. Workers connect outbound through long polling; they never
 * receive project state or open inbound network ports.
 */
export class WorkerManager {
  private readonly workers = new Map<string, WorkerState>();
  private readonly jobs = new Map<string, PendingJob>();
  private readonly sweepTimer: NodeJS.Timeout;
  private disposed = false;

  constructor(private readonly options: WorkerManagerOptions = {}) {
    this.workers.set(LOCAL_WORKER_NAME, {
      name: LOCAL_WORKER_NAME,
      online: true,
      local: true,
      protocolVersion: WORKER_PROTOCOL_VERSION,
      runtimes: [...(options.localRuntimes ?? [])],
      concurrency: Math.max(1, options.localConcurrency ?? 1),
      lastSeen: this.now().toISOString(),
      active: new Map(),
      pending: [],
      waiters: [],
      reserved: 0,
    });
    this.sweepTimer = setInterval(
      () => this.sweepOffline(),
      options.sweepIntervalMs ?? 5000,
    );
    this.sweepTimer.unref?.();
  }

  private now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  private changed(): void {
    try {
      this.options.onChange?.();
    } catch (err) {
      this.options.log?.('worker availability callback failed', {
        error: String((err as Error).message ?? err),
      });
    }
  }

  setLocalRuntimes(runtimes: string[]): void {
    const local = this.workers.get(LOCAL_WORKER_NAME);
    if (local) local.runtimes = [...runtimes];
    this.changed();
  }

  list(): WorkerInfo[] {
    return [...this.workers.values()]
      .map((worker) => ({
        name: worker.name,
        online: worker.online,
        local: worker.local,
        runtimes: [...worker.runtimes],
        concurrency: worker.concurrency,
        activeAttempts: worker.local ? 0 : worker.active.size,
        lastSeen: worker.lastSeen,
        ...(worker.version ? { version: worker.version } : {}),
        ...(!worker.local ? { protocolVersion: worker.protocolVersion } : {}),
      }))
      .sort((a, b) => (a.local ? -1 : b.local ? 1 : a.name.localeCompare(b.name)));
  }

  isAvailable(name: string): boolean {
    if (name === LOCAL_WORKER_NAME) return true;
    const worker = this.workers.get(name);
    if (!worker || !worker.online) return false;
    // A worker with free capacity can accept work. Pending deliveries count so
    // several projects cannot all reserve the same slot.
    return worker.active.size + worker.pending.length + worker.reserved < worker.concurrency;
  }

  canRun(name: string, runtimeId: string): boolean {
    if (name === LOCAL_WORKER_NAME) return true;
    const worker = this.workers.get(name);
    return Boolean(worker && worker.online && worker.runtimes.includes(runtimeId));
  }

  register(input: WorkerRegistration): WorkerInfo {
    if (!input || typeof input !== 'object') throw badRequest('worker registration is required');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 80 || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
      throw badRequest('worker name must be at most 80 characters and match ^[a-z0-9][a-z0-9-]*$');
    }
    if (name === LOCAL_WORKER_NAME) throw badRequest('worker name "local" is reserved');
    if (input.protocolVersion !== WORKER_PROTOCOL_VERSION) {
      throw badRequest(
        `unsupported worker protocol version: ${String(input.protocolVersion)}`,
      );
    }
    const concurrency = Number(input.concurrency ?? 1);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
      throw badRequest('worker concurrency must be an integer between 1 and 64');
    }
    const existing = this.workers.get(name);
    if (existing?.online) {
      throw new AppError(
        'state_conflict',
        `worker name is already online: ${name}`,
        undefined,
        409,
      );
    }
    const worker: WorkerState = {
      name,
      online: true,
      local: false,
      protocolVersion: WORKER_PROTOCOL_VERSION,
      ...(typeof input.version === 'string' ? { version: input.version } : {}),
      runtimes: Array.isArray(input.runtimes)
        ? input.runtimes.filter((item): item is string => typeof item === 'string')
        : [],
      concurrency,
      lastSeen: this.now().toISOString(),
      active: new Map(),
      pending: [],
      waiters: [],
      reserved: 0,
    };
    this.workers.set(name, worker);
    this.changed();
    return this.list().find((item) => item.name === name)!;
  }

  heartbeat(name: string): WorkerInfo {
    const worker = this.workerOrThrow(name);
    worker.lastSeen = this.now().toISOString();
    return this.list().find((item) => item.name === name)!;
  }

  private workerOrThrow(name: string): WorkerState {
    const worker = this.workers.get(name);
    if (!worker || worker.local) throw notFound(`worker not registered: ${name}`);
    return worker;
  }

  /**
   * Reserve one execution slot before an attempt is prepared. This keeps two
   * projects from taking the same worker slot during a scheduler race.
   */
  reserve(name: string): WorkerReservation | null {
    const worker = this.workers.get(name);
    if (!worker || worker.local || !worker.online) return null;
    if (worker.active.size + worker.pending.length + worker.reserved >= worker.concurrency) {
      return null;
    }
    worker.reserved += 1;
    let released = false;
    return {
      worker: name,
      release: () => {
        if (released) return;
        released = true;
        const current = this.workers.get(name);
        if (!current || current !== worker) return;
        current.reserved = Math.max(0, current.reserved - 1);
        this.changed();
      },
    };
  }

  async poll(name: string, waitMs = 25000): Promise<WorkerJobPayload | null> {
    const worker = this.workerOrThrow(name);
    if (!worker.online) throw notFound(`worker is offline: ${name}`);
    worker.lastSeen = this.now().toISOString();
    if (worker.pending.length > 0 && worker.active.size < worker.concurrency) {
      return this.deliverPending(worker);
    }
    return new Promise<WorkerJobPayload | null>((resolve) => {
      const waiter: Waiter = {
        resolve: (job) => {
          clearTimeout(waiter.timer);
          resolve(job);
        },
        timer: setTimeout(() => {
          const index = worker.waiters.indexOf(waiter);
          if (index >= 0) worker.waiters.splice(index, 1);
          resolve(null);
        }, Math.max(0, waitMs)),
      };
      worker.waiters.push(waiter);
      this.pumpWorker(worker);
    });
  }

  private deliverPending(worker: WorkerState): WorkerJobPayload | null {
    if (worker.active.size >= worker.concurrency) return null;
    for (const waiter of [...worker.waiters]) {
      if (worker.pending.length === 0) break;
      if (worker.active.size >= worker.concurrency) break;
      const pending = worker.pending.shift()!;
      if (pending.cancelled) {
        pending.resolve({
          status: 'failed',
          code: 'aborted_by_owner',
          message: 'attempt stopped before a worker accepted it',
        });
        this.jobs.delete(pending.attemptId);
        this.changed();
        continue;
      }
      const waiterIndex = worker.waiters.indexOf(waiter);
      if (waiterIndex >= 0) worker.waiters.splice(waiterIndex, 1);
      clearTimeout(waiter.timer);
      worker.active.set(pending.attemptId, {
        pending,
        attemptDir: pending.context.attemptDir,
        stagingDir: pending.context.stagingDir,
        outputPaths: pending.context.outputPaths,
      });
      pending.accepted = true;
      pending.onAccepted?.();
      worker.lastSeen = this.now().toISOString();
      waiter.resolve(pending.payload);
      return pending.payload;
    }
    return null;
  }

  private pumpWorker(worker: WorkerState): void {
    if (!worker.online) return;
    while (
      worker.waiters.length > 0 &&
      worker.pending.length > 0 &&
      worker.active.size < worker.concurrency
    ) {
      const before = worker.active.size;
      this.deliverPending(worker);
      if (worker.active.size === before) break;
    }
  }

  dispatch(job: RemoteDispatchJob): Promise<AttemptResult> {
    const worker = this.workers.get(job.worker);
    if (!worker || !worker.online) {
      return Promise.resolve({
        status: 'failed',
        code: 'worker_unavailable',
        message: `worker is not available: ${job.worker}`,
      });
    }
    if (!worker.local && !worker.runtimes.includes(job.request.profile.runtimeId)) {
      return Promise.resolve({
        status: 'failed',
        code: 'agent_unavailable',
        message: `worker ${job.worker} does not advertise runtime ${job.request.profile.runtimeId}`,
      });
    }
    return new Promise<AttemptResult>((resolve) => {
      void this.createPendingJob(job, worker, resolve).catch((err) => {
        resolve({
          status: 'failed',
          code: 'worker_dispatch_failed',
          message: String((err as Error).message ?? err),
        });
      });
    });
  }

  private async createPendingJob(
    job: RemoteDispatchJob,
    worker: WorkerState,
    resolve: (result: AttemptResult) => void,
  ): Promise<void> {
    const { materials, ...request } = job.request;
    const files = [
      ...(await collectFiles(materials.inputsDir, 'input')),
      ...(await collectFiles(materials.currentDir, 'current')),
    ];
    const pending: PendingJob = {
      attemptId: job.attemptId,
      worker: job.worker,
      payload: {
        schema: 'worker-job/v1',
        worker: job.worker,
        attemptId: job.attemptId,
        token: job.token,
        request: request as WorkerJobRequest,
        files,
        returnPaths: job.returnPaths,
      },
      onAccepted: job.onAccepted,
      resolve,
      signal: job.signal,
      cancelled: false,
      accepted: false,
      context: {
        attemptDir: materials.attemptDir,
        stagingDir: materials.stagingDir,
        outputPaths: new Set(job.request.task.outputs.map((output) => output.path)),
      },
    };
    if (!worker.online || this.workers.get(job.worker) !== worker) {
      pending.resolve({
        status: 'failed',
        code: 'worker_unavailable',
        message: `worker is not available: ${job.worker}`,
      });
      job.reservation?.release();
      return;
    }
    this.jobs.set(job.attemptId, pending);
    worker.pending.push(pending);
    job.reservation?.release();
    if (job.signal) {
      if (job.signal.aborted) this.cancelJob(pending);
      else job.signal.addEventListener('abort', () => this.cancelJob(pending), { once: true });
    }
    this.pumpWorker(worker);
  }

  private cancelJob(pending: PendingJob): void {
    if (pending.cancelled) return;
    pending.cancelled = true;
    if (!pending.accepted) {
      const worker = this.workers.get(pending.worker);
      if (worker) {
        const index = worker.pending.indexOf(pending);
        if (index >= 0) worker.pending.splice(index, 1);
        this.finishPending(worker, pending, {
          status: 'failed',
          code: 'aborted_by_owner',
          message: 'attempt stopped before a worker accepted it',
        });
        this.changed();
      }
    }
  }

  private finishPending(worker: WorkerState, pending: PendingJob, result: AttemptResult): void {
    this.jobs.delete(pending.attemptId);
    pending.resolve(result);
    const index = worker.pending.indexOf(pending);
    if (index >= 0) worker.pending.splice(index, 1);
  }

  async complete(
    name: string,
    attemptId: string,
    payload: WorkerCompletionPayload,
  ): Promise<void> {
    const worker = this.workerOrThrow(name);
    const delivered = worker.active.get(attemptId);
    if (!delivered) throw notFound(`attempt is not active on worker: ${attemptId}`);
    if (payload.token !== delivered.pending.payload.token) {
      throw badRequest('attempt credential mismatch');
    }
    worker.active.delete(attemptId);
    this.jobs.delete(attemptId);
    if (!delivered.pending.cancelled) {
      for (const file of payload.files ?? []) {
        const target = resolveInside(delivered.stagingDir, file.path);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, Buffer.from(file.data, 'base64'));
      }
      for (const file of payload.logs ?? []) {
        const target = resolveInside(path.join(delivered.attemptDir, 'logs'), file.path);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, Buffer.from(file.data, 'base64'));
      }
      for (const file of payload.sessions ?? []) {
        const target = resolveInside(path.join(delivered.attemptDir, 'session-records'), file.path);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, Buffer.from(file.data, 'base64'));
      }
    }
    delivered.pending.resolve(
      delivered.pending.cancelled
        ? {
            status: 'failed',
            code: 'aborted_by_owner',
            message: 'attempt was stopped before completion',
          }
        : payload.result,
    );
    this.pumpWorker(worker);
    this.changed();
  }

  jobStatus(name: string, attemptId: string, token: string): { cancel: boolean } {
    const worker = this.workerOrThrow(name);
    const delivered = worker.active.get(attemptId);
    if (!delivered) return { cancel: true };
    if (delivered.pending.payload.token !== token) throw badRequest('attempt credential mismatch');
    worker.lastSeen = this.now().toISOString();
    return { cancel: delivered.pending.cancelled };
  }


  private sweepOffline(): void {
    if (this.disposed) return;
    const now = this.now().getTime();
    let changed = false;
    const threshold = this.options.offlineAfterMs ?? 30000;
    for (const worker of this.workers.values()) {
      if (worker.local || !worker.online) continue;
      const lastSeen = worker.lastSeen ? new Date(worker.lastSeen).getTime() : 0;
      if (now - lastSeen <= threshold) continue;
      worker.online = false;
      changed = true;
      for (const waiter of worker.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.resolve(null);
      }
      for (const pending of worker.pending.splice(0)) {
        this.finishPending(worker, pending, {
          status: 'failed',
          code: 'worker_unavailable',
          message: `worker ${worker.name} disconnected before accepting the attempt`,
        });
      }
      for (const [attemptId, delivered] of [...worker.active.entries()]) {
        worker.active.delete(attemptId);
        this.jobs.delete(attemptId);
        delivered.pending.resolve({
          status: 'failed',
          code: 'worker_lost',
          message: `worker ${worker.name} lost connection`,
        });
      }
    }
    if (changed) {
      this.changed();
    }
  }

  async shutdown(): Promise<void> {
    this.disposed = true;
    clearInterval(this.sweepTimer);
    for (const worker of this.workers.values()) {
      for (const pending of worker.pending.splice(0)) {
        this.finishPending(worker, pending, {
          status: 'failed',
          code: 'service_stopping',
          message: 'service stopping',
        });
      }
      for (const waiter of worker.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.resolve(null);
      }
      for (const [attemptId, delivered] of [...worker.active.entries()]) {
        worker.active.delete(attemptId);
        this.jobs.delete(attemptId);
        delivered.pending.resolve({
          status: 'failed',
          code: 'service_stopping',
          message: 'service stopping',
        });
      }
    }
  }
}
