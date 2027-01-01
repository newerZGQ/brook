import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  triggerActivitySchema,
  TRIGGER_ID_PATTERN,
  type TriggerActivity,
  type TriggerActivityOutcome,
  type TriggerActivitySource,
} from '@brook/contracts';
import { badRequest, notFound } from './errors.js';
import { appendLinesFsync, atomicWrite, ensureDir } from './fs.js';
import { withFileLock } from './fs-locks.js';

/**
 * Activity and claim files are named after the trigger id, so an id outside
 * `^[a-z0-9][a-z0-9-]*$` can never address one — reject before touching fs.
 */
function assertTriggerId(triggerId: string): void {
  if (typeof triggerId !== 'string' || !TRIGGER_ID_PATTERN.test(triggerId)) {
    throw notFound(`trigger not found: ${triggerId}`);
  }
}

export interface TriggerActivityStoreOptions {
  /** `<workspace>/triggers-activity` */
  dir: string;
  /** `<workspace>/locks` (cross-process guard for truncation rewrites). */
  lockDir?: string;
  now?: () => string;
  maxEventsPerTrigger?: number;
  truncateSlack?: number;
  maxEventFileBytes?: number;
  claimGraceMs?: number;
  claimRetainMs?: number;
  maxClaimsPerTrigger?: number;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

export interface NewTriggerActivity {
  trigger_id: string;
  outcome: TriggerActivityOutcome | string;
  reason?: string | null;
  project_id?: string | null;
  source: TriggerActivitySource;
  dedupe_key?: string | null;
  scheduled_at?: string | null;
  delivery_id?: string | null;
  payload_path?: string | null;
  at?: string;
}

const DEFAULT_TAIL_BYTES = 8192;

function hashKey(dedupeKey: string): string {
  return createHash('sha256').update(dedupeKey).digest('hex').slice(0, 24);
}

/**
 * Append-only activity log (`events/<triggerId>.jsonl`) plus the idempotency
 * claim files (`claims/<triggerId>/<hash>.json`) that make a scheduled point
 * and a GitHub delivery fire at most once, across restarts.
 */
export class TriggerActivityStore {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly lineCounts = new Map<string, number>();
  private readonly maxEvents: number;
  private readonly truncateSlack: number;
  private readonly maxEventFileBytes: number;
  private readonly claimGraceMs: number;
  private readonly claimRetainMs: number;
  private readonly maxClaims: number;

  constructor(private readonly options: TriggerActivityStoreOptions) {
    this.maxEvents = options.maxEventsPerTrigger ?? 1000;
    this.truncateSlack = options.truncateSlack ?? 250;
    this.maxEventFileBytes = options.maxEventFileBytes ?? 1_048_576;
    this.claimGraceMs = options.claimGraceMs ?? 120_000;
    this.claimRetainMs = options.claimRetainMs ?? 7 * 24 * 3600_000;
    this.maxClaims = options.maxClaimsPerTrigger ?? 2000;
  }

  private now(): string {
    return this.options.now ? this.options.now() : new Date().toISOString();
  }

  private get dir(): string {
    return this.options.dir;
  }

  private eventsDir(): string {
    return path.join(this.dir, 'events');
  }

  private claimsDir(): string {
    return path.join(this.dir, 'claims');
  }

  private eventFile(triggerId: string): string {
    assertTriggerId(triggerId);
    return path.join(this.eventsDir(), `${triggerId}.jsonl`);
  }

  private claimDir(triggerId: string): string {
    assertTriggerId(triggerId);
    return path.join(this.claimsDir(), triggerId);
  }

  private claimFile(triggerId: string, dedupeKey: string): string {
    return path.join(this.claimDir(triggerId), `${hashKey(dedupeKey)}.json`);
  }

  private enqueue<T>(triggerId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(triggerId) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(triggerId, settled);
    void settled.then(() => {
      if (this.queues.get(triggerId) === settled) this.queues.delete(triggerId);
    });
    return next;
  }

  async init(): Promise<void> {
    await ensureDir(this.eventsDir());
    await ensureDir(this.claimsDir());
    const files = await fs.readdir(this.eventsDir()).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      const triggerId = file.slice(0, -'.jsonl'.length);
      const raw = await fs.readFile(path.join(this.eventsDir(), file), 'utf8').catch(() => '');
      const count = raw ? raw.split('\n').filter((line) => line.trim()).length : 0;
      this.lineCounts.set(triggerId, count);
    }
  }

  async append(event: NewTriggerActivity): Promise<TriggerActivity> {
    const row = triggerActivitySchema.parse({
      id: `tga_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      trigger_id: event.trigger_id,
      at: event.at ?? this.now(),
      outcome: event.outcome,
      reason: event.reason ?? null,
      project_id: event.project_id ?? null,
      source: event.source,
      dedupe_key: event.dedupe_key ?? null,
      scheduled_at: event.scheduled_at ?? null,
      delivery_id: event.delivery_id ?? null,
      payload_path: event.payload_path ?? null,
    });
    return this.enqueue(event.trigger_id, async () => {
      await appendLinesFsync(this.eventFile(event.trigger_id), [JSON.stringify(row)]);
      const count = (this.lineCounts.get(event.trigger_id) ?? 0) + 1;
      this.lineCounts.set(event.trigger_id, count);
      if (count > this.maxEvents + this.truncateSlack) {
        await this.truncate(event.trigger_id);
      } else {
        const stat = await fs.stat(this.eventFile(event.trigger_id)).catch(() => null);
        if (stat && stat.size > this.maxEventFileBytes) await this.truncate(event.trigger_id);
      }
      return row;
    });
  }

  /** Rewrite the event file to its newest `maxEvents` rows (bounded write amplification). */
  private async truncate(triggerId: string): Promise<void> {
    const run = async () => {
      const rows = await this.list(triggerId);
      const kept = rows.length > this.maxEvents ? rows.slice(rows.length - this.maxEvents) : rows;
      const content = kept.map((row) => `${JSON.stringify(row)}\n`).join('');
      await atomicWrite(this.eventFile(triggerId), content);
      this.lineCounts.set(triggerId, kept.length);
    };
    if (!this.options.lockDir) {
      await run();
      return;
    }
    await withFileLock(
      path.join(this.options.lockDir, `trigger-activity-${triggerId}.lock`),
      run,
      { timeoutMs: 1000, staleMs: 5000 },
    );
  }

  async list(triggerId: string): Promise<TriggerActivity[]> {
    const raw = await fs.readFile(this.eventFile(triggerId), 'utf8').catch(() => '');
    if (!raw) return [];
    const out: TriggerActivity[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = triggerActivitySchema.safeParse(JSON.parse(line));
        if (parsed.success) out.push(parsed.data);
        else this.options.log?.('trigger activity row skipped', { triggerId });
      } catch {
        this.options.log?.('trigger activity row skipped', { triggerId });
      }
    }
    return out;
  }

  /** Read only the tail of the events file (1 stat + 1 bounded read). */
  private async readTail(triggerId: string, maxBytes: number): Promise<string[]> {
    const file = this.eventFile(triggerId);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || stat.size === 0) return [];
    const start = Math.max(0, stat.size - maxBytes);
    const length = stat.size - start;
    const handle = await fs.open(file, 'r');
    try {
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      const text = buffer.toString('utf8');
      const lines = text.split('\n').filter((line) => line.trim());
      // The first line is partial when the read started mid-file.
      if (start > 0) lines.shift();
      return lines.reverse();
    } finally {
      await handle.close();
    }
  }

  private parseRow(line: string, triggerId: string): TriggerActivity | null {
    try {
      const parsed = triggerActivitySchema.safeParse(JSON.parse(line));
      if (parsed.success) return parsed.data;
    } catch {
      // fall through
    }
    this.options.log?.('trigger activity row skipped', { triggerId });
    return null;
  }

  /** Newest row of any outcome — used for `last_activity`, never for overlap checks. */
  async last(triggerId: string, maxBytes = DEFAULT_TAIL_BYTES): Promise<TriggerActivity | null> {
    for (const line of await this.readTail(triggerId, maxBytes)) {
      const row = this.parseRow(line, triggerId);
      if (row) return row;
    }
    return null;
  }

  /**
   * Newest `outcome === 'created'` row. This is the only source for the
   * "previous run" overlap check: rows with a null `project_id` (skipped,
   * rate limited, paused, filtered, duplicate) must not hide the active run.
   */
  async lastCreated(triggerId: string): Promise<TriggerActivity | null> {
    for (const line of await this.readTail(triggerId, DEFAULT_TAIL_BYTES)) {
      const row = this.parseRow(line, triggerId);
      if (row && row.outcome === 'created') return row;
    }
    const rows = await this.list(triggerId);
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index]!;
      if (row.outcome === 'created') return row;
    }
    return null;
  }

  /** Atomically claim a dedupe key. Returns false when another run already holds it. */
  async claim(triggerId: string, dedupeKey: string): Promise<boolean> {
    if (!dedupeKey) throw badRequest('dedupe key is required');
    await ensureDir(this.claimDir(triggerId));
    const file = this.claimFile(triggerId, dedupeKey);
    try {
      const handle = await fs.open(file, 'wx');
      try {
        await handle.writeFile(
          `${JSON.stringify({
            schema: 'trigger-claim/v1',
            dedupe_key: dedupeKey,
            claimed_at: this.now(),
          })}\n`,
        );
      } finally {
        await handle.close();
      }
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw err;
    }
  }

  async hasClaim(triggerId: string, dedupeKey: string): Promise<boolean> {
    return fs
      .access(this.claimFile(triggerId, dedupeKey))
      .then(() => true)
      .catch(() => false);
  }

  async findByDedupeKey(
    triggerId: string,
    dedupeKey: string,
  ): Promise<TriggerActivity | undefined> {
    const rows = await this.list(triggerId);
    return rows.find((row) => row.dedupe_key === dedupeKey);
  }

  /** Count created rows (`source !== 'manual'`) inside [fromMs, toMs). */
  async countCreated(triggerId: string, fromMs: number, toMs: number): Promise<number> {
    const rows = await this.list(triggerId);
    let count = 0;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index]!;
      const atMs = Date.parse(row.at);
      if (Number.isNaN(atMs)) continue;
      if (atMs < fromMs) break;
      if (atMs >= toMs) continue;
      if (row.outcome === 'created' && row.source !== 'manual') count += 1;
    }
    return count;
  }

  /** Oldest visible activity instant; 0 while the events file has never been truncated. */
  async claimWindowFloor(triggerId: string): Promise<number> {
    const rows = await this.list(triggerId);
    if (rows.length < this.maxEvents) return 0;
    const first = rows[0];
    const atMs = first ? Date.parse(first.at) : Number.NaN;
    return Number.isNaN(atMs) ? 0 : atMs;
  }

  private async claimFiles(triggerId: string): Promise<Array<{ file: string; mtimeMs: number }>> {
    const dir = this.claimDir(triggerId);
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    const out: Array<{ file: string; mtimeMs: number }> = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(dir, name);
      const stat = await fs.stat(file).catch(() => null);
      if (stat) out.push({ file, mtimeMs: stat.mtimeMs });
    }
    out.sort((a, b) => a.mtimeMs - b.mtimeMs);
    return out;
  }

  private async readClaimKey(file: string): Promise<string | null> {
    try {
      const data = JSON.parse(await fs.readFile(file, 'utf8')) as { dedupe_key?: unknown };
      return typeof data.dedupe_key === 'string' ? data.dedupe_key : null;
    } catch {
      return null;
    }
  }

  /**
   * Claims that look orphaned: no activity row for the key, older than the
   * grace period (not mid-execution) and inside the visible activity window.
   */
  async orphanClaims(
    triggerId: string,
    options: { nowMs?: number } = {},
  ): Promise<Array<{ dedupeKey: string; claimedAt: string }>> {
    const nowMs = options.nowMs ?? Date.now();
    const floor = await this.claimWindowFloor(triggerId);
    const rows = await this.list(triggerId);
    const seen = new Set(rows.map((row) => row.dedupe_key).filter(Boolean) as string[]);
    const out: Array<{ dedupeKey: string; claimedAt: string }> = [];
    for (const claim of await this.claimFiles(triggerId)) {
      if (claim.mtimeMs >= nowMs - this.claimGraceMs) continue;
      if (claim.mtimeMs < floor) continue;
      const dedupeKey = await this.readClaimKey(claim.file);
      if (!dedupeKey || seen.has(dedupeKey)) continue;
      out.push({ dedupeKey, claimedAt: new Date(claim.mtimeMs).toISOString() });
    }
    return out;
  }

  /** Claims still inside the grace period: cannot be judged yet, re-checked on later ticks. */
  async deferredClaims(triggerId: string, options: { nowMs?: number } = {}): Promise<string[]> {
    const nowMs = options.nowMs ?? Date.now();
    const floor = await this.claimWindowFloor(triggerId);
    const rows = await this.list(triggerId);
    const seen = new Set(rows.map((row) => row.dedupe_key).filter(Boolean) as string[]);
    const out: string[] = [];
    for (const claim of await this.claimFiles(triggerId)) {
      if (claim.mtimeMs < nowMs - this.claimGraceMs) continue;
      if (claim.mtimeMs < floor) continue;
      const dedupeKey = await this.readClaimKey(claim.file);
      if (!dedupeKey || seen.has(dedupeKey)) continue;
      out.push(dedupeKey);
    }
    return out;
  }

  /** Drop expired claims, then cap the directory at `maxClaimsPerTrigger`. */
  async pruneClaims(
    triggerId: string,
    options: { nowMs?: number } = {},
  ): Promise<{ removed: number; kept: number }> {
    const nowMs = options.nowMs ?? Date.now();
    const files = await this.claimFiles(triggerId);
    const keep: Array<{ file: string; mtimeMs: number }> = [];
    let removed = 0;
    for (const claim of files) {
      if (claim.mtimeMs < nowMs - this.claimRetainMs) {
        await fs.rm(claim.file, { force: true });
        removed += 1;
      } else {
        keep.push(claim);
      }
    }
    const excess = keep.length - this.maxClaims;
    if (excess > 0) {
      for (const claim of keep.slice(0, excess)) {
        await fs.rm(claim.file, { force: true });
        removed += 1;
      }
    }
    return { removed, kept: Math.min(keep.length, this.maxClaims) };
  }

  async deleteTrigger(triggerId: string): Promise<void> {
    assertTriggerId(triggerId);
    this.lineCounts.delete(triggerId);
    await fs.rm(this.eventFile(triggerId), { force: true });
    await fs.rm(this.claimDir(triggerId), { recursive: true, force: true });
  }

  async listTriggerIdsWithClaims(): Promise<string[]> {
    const entries = await fs.readdir(this.claimsDir(), { withFileTypes: true }).catch(() => []);
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  }
}
