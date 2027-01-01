import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  WorkerInfo,
} from '@brook/contracts';
import type {
  AttemptRequest,
  AttemptResult,
  AttemptContextPath,
  ResolvedAgentProfile,
  TaskPackage,
} from '@brook/agent-runtime';
import { badRequest, notFound, stateConflict } from './errors.js';
import { safeResolve } from './fs.js';

export const WORKER_PROTOCOL_VERSION = 5;
export const LOCAL_WORKER_NAME = 'local';

export interface WorkerRegistration {
  /** Stable per worker process. Re-registering with the same id keeps the same registration. */
  instanceId?: string;
  name: string;
  protocolVersion: number;
  version?: string;
  runtimes: string[];
  concurrency: number;
  /** Workspace this worker process is bound to (`BROOK_WORKSPACE_ID`). Required since protocol v5. */
  workspaceId?: string;
}

export interface WorkerJobFile {
  kind: 'input' | 'current';
  path: string;
  data: string;
}

export interface WorkerJobRequest {
  attemptId: string;
  /** Existing "project" id (`prj_*`); not a workspace id. */
  projectId: string;
  /** Owning workspace of this job (server-bound; never a tool argument). */
  workspaceId?: string;
  agentId: string;
  round: number;
  attempt: number;
  profile: ResolvedAgentProfile;
  task: TaskPackage;
  /** Optional local writable roots for agents executed remotely. */
  contextPaths?: AttemptContextPath[];
  timeoutMs: number;
}

export interface WorkerJobPayload {
  schema: 'worker-job/v1';
  worker: string;
  attemptId: string;
  token: string;
  request: WorkerJobRequest;
  files: WorkerJobFile[];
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
  logs?: WorkerReturnedFile[];
  sessions?: WorkerReturnedFile[];
}

export interface RemoteDispatchJob {
  worker: string;
  attemptId: string;
  token: string;
  request: AttemptRequest;
  onAccepted?: () => void;
  signal?: AbortSignal;
  reservation?: WorkerReservation;
}

export interface WorkerReservation {
  /** Execution target name (kept for compatibility with older callers). */
  readonly worker: string;
  readonly name: string;
  readonly workerId: string;
  release(): void;
}

interface PendingJob {
  attemptId: string;
  worker: string;
  workerKey: string;
  payload: WorkerJobPayload;
  onAccepted?: () => void;
  resolve: (result: AttemptResult) => void;
  signal?: AbortSignal;
  cancelled: boolean;
  accepted: boolean;
  context: {
    attemptDir: string;
    stagingDir: string;
  };
}

interface DeliveredJob {
  pending: PendingJob;
  attemptDir: string;
  stagingDir: string;
}

interface Waiter {
  resolve: (job: WorkerJobPayload | null) => void;
  timer: NodeJS.Timeout;
}

interface WorkerState {
  id: string;
  name: string;
  registeredAt: string;
  registrationSeq: number;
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
  /** Workspace this manager serves. When set, registrations must bind the same workspace. */
  workspaceId?: string;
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

async function collectDeclaredFileInputs(request: AttemptRequest): Promise<WorkerJobFile[]> {
  const out: WorkerJobFile[] = [];
  const root = path.resolve(request.materials.workspaceDir);
  for (const input of request.task.inputs) {
    if (input.path.endsWith('/')) continue;
    let abs: string;
    try {
      abs = await safeResolve(root, input.path);
    } catch {
      continue;
    }
    const st = await fs.lstat(abs).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;
    out.push({
      kind: 'input',
      path: input.path,
      data: (await fs.readFile(abs)).toString('base64'),
    });
  }
  return out;
}

/**
 * Registry of worker processes and the bridge that delivers coordinator-side
 * attempts to them. Workers connect outbound through long polling; they never
 * receive project state or open inbound network ports.
 */
export class WorkerManager {
  private readonly workers = new Map<string, WorkerState>();
  /**
   * Registration keys that were displaced by a newer registration with the
   * same worker name. Requests from these keys are rejected so an old process
   * cannot keep re-registering and fighting the newer process for the name.
   */
  private readonly fenced = new Set<string>();
  private readonly jobs = new Map<string, PendingJob>();
  private readonly sweepTimer: NodeJS.Timeout;
  private disposed = false;
  private nextRegistrationSeq = 0;

  constructor(private readonly options: WorkerManagerOptions = {}) {
    this.workers.set(this.workerKey(LOCAL_WORKER_NAME, LOCAL_WORKER_NAME), {
      id: LOCAL_WORKER_NAME,
      name: LOCAL_WORKER_NAME,
      registeredAt: this.now().toISOString(),
      registrationSeq: 0,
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

  private workerKey(name: string, id: string): string {
    return `${name}\u0000${id}`;
  }

  private localKey(): string {
    return this.workerKey(LOCAL_WORKER_NAME, LOCAL_WORKER_NAME);
  }

  private statesForName(name: string): WorkerState[] {
    return [...this.workers.values()].filter((worker) => worker.name === name);
  }

  private onlineForName(name: string): WorkerState[] {
    return this.statesForName(name)
      .filter((worker) => worker.online)
      .sort((a, b) => b.registrationSeq - a.registrationSeq);
  }

  private resolveWorker(name: string, id?: string): WorkerState | undefined {
    if (name === LOCAL_WORKER_NAME) return this.workers.get(this.localKey());
    if (id) return this.workers.get(this.workerKey(name, id));
    // Older callers that do not identify a registration keep targeting the
    // most recently registered online worker for the name.
    const states = this.statesForName(name).sort(
      (a, b) => b.registrationSeq - a.registrationSeq,
    );
    return states.find((worker) => worker.online) ?? states[0];
  }

  private hasCapacity(worker: WorkerState): boolean {
    return worker.active.size + worker.pending.length + worker.reserved < worker.concurrency;
  }

  private info(worker: WorkerState): WorkerInfo {
    return {
      id: worker.id,
      name: worker.name,
      registeredAt: worker.registeredAt,
      online: worker.online,
      local: worker.local,
      runtimes: [...worker.runtimes],
      concurrency: worker.concurrency,
      activeAttempts: worker.local ? 0 : worker.active.size,
      lastSeen: worker.lastSeen,
      ...(worker.version ? { version: worker.version } : {}),
      ...(!worker.local ? { protocolVersion: worker.protocolVersion } : {}),
    };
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
    const local = this.workers.get(this.localKey());
    if (local) local.runtimes = [...runtimes];
    this.changed();
  }

  /**
   * Advertise a new concurrency for the built-in local worker. The scheduler
   * owns the real gate for local attempts; this keeps the worker listing and
   * availability notifications in step with it.
   */
  setLocalConcurrency(concurrency: number): void {
    const local = this.workers.get(this.localKey());
    if (!local || !Number.isFinite(concurrency)) return;
    const next = Math.max(1, Math.trunc(concurrency));
    if (local.concurrency === next) return;
    local.concurrency = next;
    this.changed();
  }

  list(): WorkerInfo[] {
    return [...this.workers.values()]
      .sort((a, b) => {
        if (a.local !== b.local) return a.local ? -1 : 1;
        const byName = a.name.localeCompare(b.name);
        if (byName !== 0) return byName;
        return b.registrationSeq - a.registrationSeq;
      })
      .map((worker) => this.info(worker));
  }

  isAvailable(name: string): boolean {
    if (name === LOCAL_WORKER_NAME) return true;
    // A worker with free capacity can accept work. Pending deliveries count so
    // several projects cannot all reserve the same slot.
    return this.onlineForName(name).some((worker) => this.hasCapacity(worker));
  }

  canRun(name: string, runtimeId: string): boolean {
    if (name === LOCAL_WORKER_NAME) return true;
    return this.onlineForName(name).some((worker) => worker.runtimes.includes(runtimeId));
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
    if (this.options.workspaceId) {
      const registeredWorkspace =
        typeof input.workspaceId === 'string' ? input.workspaceId.trim() : '';
      if (!registeredWorkspace) {
        throw badRequest(
          `worker registration for protocol v${WORKER_PROTOCOL_VERSION} must include workspaceId`,
        );
      }
      if (registeredWorkspace !== this.options.workspaceId) {
        this.options.log?.('worker workspace mismatch', {
          workerName: name,
          workerWorkspaceId: registeredWorkspace,
          requestWorkspaceId: this.options.workspaceId,
        });
        throw badRequest(
          `worker workspace mismatch: worker is bound to ${registeredWorkspace}, this coordinator serves ${this.options.workspaceId}`,
        );
      }
    }
    const concurrency = Number(input.concurrency ?? 1);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
      throw badRequest('worker concurrency must be an integer between 1 and 64');
    }
    const rawInstanceId =
      typeof input.instanceId === 'string' ? input.instanceId.trim() : '';
    if (
      rawInstanceId &&
      (rawInstanceId.length > 120 || !/^[A-Za-z0-9._-]+$/.test(rawInstanceId))
    ) {
      throw badRequest(
        'worker instance id must be at most 120 characters and match ^[A-Za-z0-9._-]+$',
      );
    }
    const instanceId = rawInstanceId || randomUUID();
    const key = this.workerKey(name, instanceId);
    if (this.fenced.has(key)) {
      throw stateConflict(
        `worker registration was superseded by a newer process with the same name: ${name}`,
        { name, instanceId },
      );
    }
    const existing = this.workers.get(key);
    const registeredAt = this.now().toISOString();
    const registrationSeq = ++this.nextRegistrationSeq;
    if (existing) {
      existing.online = true;
      existing.protocolVersion = WORKER_PROTOCOL_VERSION;
      if (typeof input.version === 'string') existing.version = input.version;
      else delete existing.version;
      existing.runtimes = Array.isArray(input.runtimes)
        ? input.runtimes.filter((item): item is string => typeof item === 'string')
        : [];
      existing.concurrency = concurrency;
      existing.lastSeen = registeredAt;
      existing.registeredAt = registeredAt;
      existing.registrationSeq = registrationSeq;
      this.changed();
      return this.info(existing);
    }
    // A worker name identifies one live execution target. A new process using
    // the same name takes over immediately; the previous registration is
    // fenced and its outstanding jobs are failed. A later owner or coordinator
    // retry still targets the same worker name (same persistent workspace by
    // contract).
    for (const previous of this.statesForName(name)) {
      if (previous.local || previous.id === instanceId) continue;
      const previousKey = this.workerKey(previous.name, previous.id);
      this.fenced.add(previousKey);
      this.workers.delete(previousKey);
      for (const waiter of previous.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.resolve(null);
      }
      for (const pending of previous.pending.splice(0)) {
        this.finishPending(previous, pending, {
          status: 'failed',
          code: 'worker_unavailable',
          message: `worker ${name} was replaced before accepting the attempt`,
        });
      }
      for (const [attemptId, delivered] of [...previous.active.entries()]) {
        previous.active.delete(attemptId);
        this.jobs.delete(attemptId);
        delivered.pending.resolve({
          status: 'failed',
          code: 'worker_lost',
          message: `worker ${name} was replaced by a newer registration`,
        });
      }
    }
    const worker: WorkerState = {
      id: instanceId,
      name,
      registeredAt,
      registrationSeq,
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
    this.workers.set(key, worker);
    this.changed();
    return this.info(worker);
  }

  heartbeat(name: string, workerId?: string): WorkerInfo {
    const worker = this.workerOrThrow(name, workerId);
    worker.lastSeen = this.now().toISOString();
    return this.info(worker);
  }

  private workerOrThrow(name: string, workerId?: string): WorkerState {
    const worker = this.resolveWorker(name, workerId);
    if (!worker || worker.local) throw notFound(`worker not registered: ${name}`);
    return worker;
  }

  /**
   * Reserve one execution slot before an attempt is prepared. This keeps two
   * projects from taking the same worker slot during a scheduler race.
   */
  reserve(name: string, runtimeId?: string): WorkerReservation | null {
    if (name === LOCAL_WORKER_NAME) return null;
    const worker = this.onlineForName(name).find(
      (candidate) =>
        this.hasCapacity(candidate) &&
        (!runtimeId || candidate.runtimes.includes(runtimeId)),
    );
    if (!worker) return null;
    const key = this.workerKey(name, worker.id);
    worker.reserved += 1;
    let released = false;
    return {
      worker: name,
      name,
      workerId: worker.id,
      release: () => {
        if (released) return;
        released = true;
        const current = this.workers.get(key);
        if (!current || current !== worker) return;
        current.reserved = Math.max(0, current.reserved - 1);
        this.changed();
      },
    };
  }

  async poll(
    name: string,
    waitMs = 25000,
    workerId?: string,
  ): Promise<WorkerJobPayload | null> {
    const worker = this.workerOrThrow(name, workerId);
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
    const runtimeId = job.request.profile.runtimeId;
    let worker: WorkerState | undefined;
    let reservation = job.reservation;
    if (reservation) {
      const reserved = this.workers.get(
        this.workerKey(reservation.name, reservation.workerId),
      );
      if (
        reserved &&
        reservation.name === job.worker &&
        reserved.online &&
        (reserved.local || reserved.runtimes.includes(runtimeId))
      ) {
        worker = reserved;
      } else {
        // The pre-reserved worker cannot run this attempt (for example its
        // runtime is missing). Re-select among workers sharing the name.
        reservation.release();
        reservation = undefined;
      }
    }
    if (!worker) {
      if (job.worker === LOCAL_WORKER_NAME) {
        worker = this.workers.get(this.localKey());
      } else {
        const acquired = this.reserve(job.worker, runtimeId);
        if (!acquired) {
          return Promise.resolve({
            status: 'failed',
            code: 'worker_unavailable',
            message: `worker is not available: ${job.worker}`,
          });
        }
        reservation = acquired;
        worker = this.workers.get(
          this.workerKey(acquired.name, acquired.workerId),
        );
      }
    }
    if (!worker || !worker.online) {
      reservation?.release();
      return Promise.resolve({
        status: 'failed',
        code: 'worker_unavailable',
        message: `worker is not available: ${job.worker}`,
      });
    }
    if (!worker.local && !worker.runtimes.includes(runtimeId)) {
      reservation?.release();
      return Promise.resolve({
        status: 'failed',
        code: 'agent_unavailable',
        message: `worker ${worker.name} does not advertise runtime ${runtimeId}`,
      });
    }
    return new Promise<AttemptResult>((resolve) => {
      void this.createPendingJob(job, worker!, resolve, reservation).catch((err) => {
        reservation?.release();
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
    reservation?: WorkerReservation,
  ): Promise<void> {
    const { materials, ...request } = job.request;
    const files = await collectDeclaredFileInputs(job.request);
    const pending: PendingJob = {
      attemptId: job.attemptId,
      worker: worker.name,
      workerKey: this.workerKey(worker.name, worker.id),
      payload: {
        schema: 'worker-job/v1',
        worker: worker.name,
        attemptId: job.attemptId,
        token: job.token,
        request: {
          ...(request as WorkerJobRequest),
          ...(this.options.workspaceId ? { workspaceId: this.options.workspaceId } : {}),
        },
        files,
      },
      onAccepted: job.onAccepted,
      resolve,
      signal: job.signal,
      cancelled: false,
      accepted: false,
      context: {
        attemptDir: materials.attemptDir,
        stagingDir: materials.stagingDir,
      },
    };
    if (!worker.online || this.workers.get(pending.workerKey) !== worker) {
      pending.resolve({
        status: 'failed',
        code: 'worker_unavailable',
        message: `worker is not available: ${job.worker}`,
      });
      reservation?.release();
      return;
    }
    this.jobs.set(job.attemptId, pending);
    worker.pending.push(pending);
    reservation?.release();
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
      const worker = this.workers.get(pending.workerKey);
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

  private findDelivered(
    name: string,
    attemptId: string,
    workerId?: string,
  ): { worker: WorkerState; delivered: DeliveredJob } | null {
    if (workerId) {
      const worker = this.workers.get(this.workerKey(name, workerId));
      const delivered = worker?.active.get(attemptId);
      if (worker && delivered) return { worker, delivered };
    }
    for (const worker of this.statesForName(name)) {
      if (worker.local) continue;
      const delivered = worker.active.get(attemptId);
      if (delivered) return { worker, delivered };
    }
    return null;
  }

  async complete(
    name: string,
    attemptId: string,
    payload: WorkerCompletionPayload,
    workerId?: string,
  ): Promise<void> {
    const found = this.findDelivered(name, attemptId, workerId);
    if (!found) throw notFound(`attempt is not active on worker: ${attemptId}`);
    const { worker, delivered } = found;
    if (payload.token !== delivered.pending.payload.token) {
      throw badRequest('attempt credential mismatch');
    }
    worker.active.delete(attemptId);
    this.jobs.delete(attemptId);
    if (!delivered.pending.cancelled) {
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

  jobStatus(
    name: string,
    attemptId: string,
    token: string,
    workerId?: string,
  ): { cancel: boolean } {
    const found = this.findDelivered(name, attemptId, workerId);
    if (!found) return { cancel: true };
    const { worker, delivered } = found;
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
