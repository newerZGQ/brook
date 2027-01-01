import path from 'node:path';
import type { ProjectStatus, Trigger } from '@brook/contracts';
import { FileLockTimeoutError, withFileLock } from './fs-locks.js';
import type { TriggerActivityStore } from './trigger-activity.js';
import { compileSchedule, formatLocalDateTime, nextFireAt } from './trigger-cron.js';
import type { TriggerLibrary } from './trigger-library.js';
import {
  isActiveStatus,
  projectStatusOf,
  type TriggerRunResult,
  type TriggerRunner,
} from './trigger-runner.js';
import { truncateForReason } from './trigger-kinds.js';

export interface TriggerSchedulerOptions {
  library: TriggerLibrary;
  activity: TriggerActivityStore;
  runner: TriggerRunner;
  /** `<workspace>/locks` */
  lockDir: string;
  projectStatus: (projectId: string) => ProjectStatus | null;
  tickIntervalMs?: number;
  missedGraceMs?: number;
  now?: () => string;
  onChanged?: (triggerId: string) => void;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

export interface TriggerTickSummary {
  evaluated: number;
  created: number;
  failed: number;
  skipped: number;
  rateLimited: number;
  missed: number;
  at: string;
}

const PRUNE_INTERVAL_MS = 86_400_000;

function emptySummary(at: string): TriggerTickSummary {
  return { evaluated: 0, created: 0, failed: 0, skipped: 0, rateLimited: 0, missed: 0, at };
}

/**
 * Coordinator-only scheduling loop: scans schedule triggers every
 * `tickIntervalMs`, fires due points through `TriggerRunner`, and records
 * missed / queued points. Everything it needs lives on disk; a restart
 * rebuilds the same view from the trigger files and the activity log.
 */
export class TriggerScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<unknown> | null = null;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastLockLogAt = 0;
  private readonly pendingReconcile = new Set<string>();
  private readonly lastPrunedAt = new Map<string, number>();
  private readonly tickIntervalMs: number;
  private readonly missedGraceMs: number;

  constructor(private readonly options: TriggerSchedulerOptions) {
    this.tickIntervalMs = options.tickIntervalMs ?? 15_000;
    this.missedGraceMs = options.missedGraceMs ?? 120_000;
  }

  private now(): string {
    return this.options.now ? this.options.now() : new Date().toISOString();
  }

  private get lockPath(): string {
    return path.join(this.options.lockDir, 'trigger-scheduler.lock');
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.inFlight) return;
      this.inFlight = this.tick()
        .catch((err) => {
          this.options.log?.('trigger tick failed', { error: String((err as Error).message ?? err) });
        })
        .finally(() => {
          this.inFlight = null;
        });
    }, this.tickIntervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
    if (this.inFlight) await this.inFlight.catch(() => undefined);
  }

  /** Coalesce definition changes into one immediate tick. */
  wake(): void {
    if (!this.timer || this.wakeTimer) return;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      void this.tick().catch((err) => {
        this.options.log?.('trigger tick failed', { error: String((err as Error).message ?? err) });
      });
    }, 200);
    this.wakeTimer.unref?.();
  }

  async tick(): Promise<TriggerTickSummary> {
    const at = this.now();
    const nowMs = Date.parse(at);
    const summary = emptySummary(at);
    try {
      return await withFileLock(this.lockPath, () => this.evaluate(at, nowMs, summary), {
        timeoutMs: 1,
        staleMs: 30_000,
      });
    } catch (err) {
      if (err instanceof FileLockTimeoutError) {
        if (nowMs - this.lastLockLogAt > 60_000) {
          this.lastLockLogAt = nowMs;
          this.options.log?.('trigger scheduler lock busy', {});
        }
        return summary;
      }
      throw err;
    }
  }

  /** Startup reconciliation: orphan claims, missing `next_fire_at`, claim GC. */
  async reconcile(): Promise<void> {
    const nowIso = this.now();
    const nowMs = Date.parse(nowIso);
    for (const id of await this.options.activity.listTriggerIdsWithClaims()) {
      await this.options.activity.pruneClaims(id, { nowMs }).catch(() => undefined);
      await this.reconcileTrigger(id, nowMs);
    }
    for (const trigger of await this.options.library.list()) {
      if (!trigger.enabled || trigger.kind !== 'schedule' || trigger.next_fire_at) continue;
      const config = trigger.kind_config.schedule;
      if (!config) continue;
      const compiled = compileSchedule(config);
      if (!compiled.ok) continue;
      const next = nextFireAt(compiled.cron, config.timezone, nowIso);
      await this.options.library
        .setRuntimeState(trigger.id, { next_fire_at: next })
        .catch(() => undefined);
    }
  }

  private async reconcileTrigger(triggerId: string, nowMs: number): Promise<void> {
    const activity = this.options.activity;
    const appended = await this.appendFailedForOrphans(triggerId, nowMs);
    if (appended > 0) this.options.onChanged?.(triggerId);
    const deferred = await activity.deferredClaims(triggerId, { nowMs });
    if (deferred.length > 0) this.pendingReconcile.add(triggerId);
    else this.pendingReconcile.delete(triggerId);
  }

  private async appendFailedForOrphans(triggerId: string, nowMs: number): Promise<number> {
    const orphans = await this.options.activity.orphanClaims(triggerId, { nowMs });
    for (const orphan of orphans) {
      await this.options.activity.append({
        trigger_id: triggerId,
        outcome: 'failed',
        reason: 'Interrupted before the run was recorded.',
        source: 'schedule',
        dedupe_key: orphan.dedupeKey,
        at: this.now(),
      });
    }
    return orphans.length;
  }

  private async evaluate(
    nowIso: string,
    nowMs: number,
    summary: TriggerTickSummary,
  ): Promise<TriggerTickSummary> {
    const { activity, library, runner, log } = this.options;

    // Step 0: claim GC, driven by the claim directories so github and paused
    // triggers are covered too (they are skipped by the loop below).
    for (const id of await activity.listTriggerIdsWithClaims()) {
      const last = this.lastPrunedAt.get(id) ?? 0;
      if (nowMs - last < PRUNE_INTERVAL_MS) continue;
      await activity.pruneClaims(id, { nowMs }).catch(() => undefined);
      this.lastPrunedAt.set(id, nowMs);
    }

    // Step 0′: claims written just before a crash are re-checked once the
    // grace period has passed.
    for (const id of [...this.pendingReconcile]) {
      const appended = await this.appendFailedForOrphans(id, nowMs).catch(() => 0);
      if (appended > 0) this.options.onChanged?.(id);
      const deferred = await activity.deferredClaims(id, { nowMs }).catch(() => []);
      if (deferred.length === 0) this.pendingReconcile.delete(id);
    }

    for (const trigger of await library.list()) {
      if (trigger.kind !== 'schedule') continue;
      if (!trigger.enabled) continue;
      try {
        await this.evaluateTrigger(trigger, nowIso, nowMs, summary);
      } catch (err) {
        log?.('trigger fire failed', {
          triggerId: trigger.id,
          error: String((err as Error).message ?? err),
        });
      }
    }
    if (summary.evaluated > 0) log?.('trigger tick', { ...summary });
    return summary;
  }

  private countResult(summary: TriggerTickSummary, result: TriggerRunResult): void {
    summary.evaluated += 1;
    if (result.outcome === 'created') summary.created += 1;
    else if (result.outcome === 'failed') summary.failed += 1;
    else if (result.outcome === 'rate_limited') summary.rateLimited += 1;
    else if (result.outcome === 'skipped') summary.skipped += 1;
  }

  private async evaluateTrigger(
    trigger: Trigger,
    nowIso: string,
    nowMs: number,
    summary: TriggerTickSummary,
  ): Promise<void> {
    const { activity, library, runner, log } = this.options;
    const config = trigger.kind_config.schedule;
    if (!config) return;
    const compiled = compileSchedule(config);
    if (!compiled.ok) {
      log?.('trigger schedule is invalid', { triggerId: trigger.id, reason: compiled.reason });
      return;
    }
    const cron = compiled.cron;
    const timezone = config.timezone;

    if (!trigger.next_fire_at) {
      const next = nextFireAt(cron, timezone, nowIso);
      await library.setRuntimeState(trigger.id, { next_fire_at: next });
      return;
    }

    // Step 1: drain the buffer_one slot (or explain why it was missed).
    if (config.overlap === 'buffer_one' && trigger.pending_scheduled_at) {
      const pending = trigger.pending_scheduled_at;
      const pendingMs = Date.parse(pending);
      if (nowMs - pendingMs > this.missedGraceMs) {
        await activity.append({
          trigger_id: trigger.id,
          outcome: 'skipped',
          reason: truncateForReason(
            `Queued run was missed while the coordinator was offline: scheduled for ${formatLocalDateTime(pending, timezone)} (${timezone}).`,
          ),
          source: 'schedule',
          scheduled_at: pending,
          at: nowIso,
        });
        await library.setRuntimeState(trigger.id, { pending_scheduled_at: null });
        trigger.pending_scheduled_at = null;
        this.options.onChanged?.(trigger.id);
        summary.missed += 1;
        summary.evaluated += 1;
        log?.('trigger missed', { triggerId: trigger.id, scheduledAt: pending, queued: true });
      } else {
        const previous = await activity.lastCreated(trigger.id);
        const status = projectStatusOf(previous?.project_id ?? null, this.options.projectStatus);
        if (!isActiveStatus(status)) {
          const result = await runner.run({
            trigger,
            source: 'schedule',
            dedupeKey: pending,
            at: nowIso,
            scheduledAt: pending,
            reasonPrefix: 'Queued run · ',
          });
          await library.setRuntimeState(trigger.id, { pending_scheduled_at: null });
          this.options.onChanged?.(trigger.id);
          if (result.activity) this.countResult(summary, result);
          if (result.outcome === 'created') summary.created += 0;
          return;
        }
      }
    }

    // Step 2: the next due point.
    const due = trigger.next_fire_at;
    if (!due) return;
    const dueMs = Date.parse(due);
    if (dueMs > nowMs) return;

    // Step 3: missed while the coordinator was offline.
    if (nowMs - dueMs > this.missedGraceMs) {
      await activity.append({
        trigger_id: trigger.id,
        outcome: 'skipped',
        reason: truncateForReason(
          `Missed while the coordinator was offline: scheduled for ${formatLocalDateTime(due, timezone)} (${timezone}).`,
        ),
        source: 'schedule',
        scheduled_at: due,
        at: nowIso,
      });
      const next = nextFireAt(cron, timezone, nowIso);
      await library.setRuntimeState(trigger.id, { next_fire_at: next });
      this.options.onChanged?.(trigger.id);
      summary.missed += 1;
      summary.evaluated += 1;
      log?.('trigger missed', { triggerId: trigger.id, scheduledAt: due });
      return;
    }

    // Step 4: normal due point.
    const result = await runner.run({
      trigger,
      source: 'schedule',
      dedupeKey: due,
      at: nowIso,
      scheduledAt: due,
      reasonPrefix: 'Scheduled run · ',
    });
    if (result.queued) {
      await library.setRuntimeState(trigger.id, {
        pending_scheduled_at: due,
        next_fire_at: nextFireAt(cron, timezone, due),
      });
      this.options.onChanged?.(trigger.id);
      summary.skipped += 1;
      summary.evaluated += 1;
      return;
    }
    if (result.activity) this.countResult(summary, result);
    this.options.onChanged?.(trigger.id);
    let next = nextFireAt(cron, timezone, due);
    if (next !== null && Date.parse(next) <= nowMs) {
      await activity.append({
        trigger_id: trigger.id,
        outcome: 'skipped',
        reason: truncateForReason(
          `Missed while the coordinator was offline: scheduled for ${formatLocalDateTime(next, timezone)} (${timezone}).`,
        ),
        source: 'schedule',
        scheduled_at: next,
        at: nowIso,
      });
      next = nextFireAt(cron, timezone, nowIso);
      summary.missed += 1;
    }
    await library.setRuntimeState(trigger.id, { next_fire_at: next });
  }
}
