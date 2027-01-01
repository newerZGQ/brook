import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  notificationDeliveryViewSchema,
  type NotificationDeliveryView,
} from '@brook/contracts';
import { appendLinesFsync, atomicWrite, ensureDir } from '../fs.js';

/** One line in `deliveries.jsonl`: metadata only, never the notification body. */
export interface NotificationDeliveryLine extends NotificationDeliveryView {
  schema: 'notification-delivery/v1';
}

export interface NotificationRuntimeState {
  schema: 'notification-state/v1';
  /** First time each itemId was observed (used by the waiting debounce). */
  observedAt: Record<string, string>;
  /** When startup reconciliation last completed. */
  lastReconciledAt: string | null;
}

export function emptyRuntimeState(): NotificationRuntimeState {
  return { schema: 'notification-state/v1', observedAt: {}, lastReconciledAt: null };
}

/**
 * Append-only delivery log plus runtime state, under `<app-data>/notifications/`.
 * The directory is only created on the first append, so a disabled notification
 * layer leaves no trace on disk.
 */
export class NotificationDeliveryStore {
  private readonly entriesByKey = new Map<string, NotificationDeliveryView>();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string) {}

  static deliveriesPath(dir: string): string {
    return path.join(dir, 'deliveries.jsonl');
  }

  static statePath(dir: string): string {
    return path.join(dir, 'state.json');
  }

  get directory(): string {
    return this.dir;
  }

  /** Read the full jsonl and fold it: last line per deliveryKey wins. */
  async load(): Promise<{ skippedLines: number }> {
    this.entriesByKey.clear();
    let raw: string;
    try {
      raw = await fs.readFile(NotificationDeliveryStore.deliveriesPath(this.dir), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { skippedLines: 0 };
      throw err;
    }
    let skippedLines = 0;
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        skippedLines += 1;
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        skippedLines += 1;
        continue;
      }
      const { schema: _schema, ...rest } = parsed as Record<string, unknown>;
      const view = notificationDeliveryViewSchema.safeParse(rest);
      if (!view.success) {
        skippedLines += 1;
        continue;
      }
      this.entriesByKey.set(view.data.deliveryKey, view.data);
    }
    return { skippedLines };
  }

  entry(deliveryKey: string): NotificationDeliveryView | undefined {
    return this.entriesByKey.get(deliveryKey);
  }

  entries(): NotificationDeliveryView[] {
    return [...this.entriesByKey.values()];
  }

  /** Most recent entries, newest first. */
  recent(limit: number): NotificationDeliveryView[] {
    return this.entries()
      .sort((a, b) => b.at.localeCompare(a.at) || b.deliveryKey.localeCompare(a.deliveryKey))
      .slice(0, Math.max(0, limit));
  }

  /** Append one state transition. Writes are serialized so a line is never split. */
  async append(record: NotificationDeliveryView): Promise<NotificationDeliveryView> {
    const view = notificationDeliveryViewSchema.parse(record);
    this.entriesByKey.set(view.deliveryKey, view);
    const line: NotificationDeliveryLine = {
      schema: 'notification-delivery/v1',
      ...view,
    };
    const write = this.writeChain.then(async () => {
      await ensureDir(this.dir);
      await appendLinesFsync(NotificationDeliveryStore.deliveriesPath(this.dir), [
        JSON.stringify(line),
      ]);
    });
    this.writeChain = write.catch(() => undefined);
    await write;
    return view;
  }

  /**
   * Startup reconciliation: an entry still `sending` was interrupted mid-send.
   * It becomes a final `unknown` failure with `duplicateRisk` (never retried).
   */
  async finalizeInterrupted(now: string): Promise<number> {
    let fixed = 0;
    for (const entry of this.entries()) {
      if (entry.status !== 'sending') continue;
      await this.append({
        ...entry,
        at: now,
        status: 'failed',
        errorClass: 'unknown',
        errorMessage: '服务在发送过程中重启，结果未知（可能已送达）',
        duplicateRisk: true,
        final: true,
      });
      fixed += 1;
    }
    return fixed;
  }

  async loadState(): Promise<NotificationRuntimeState> {
    let raw: string;
    try {
      raw = await fs.readFile(NotificationDeliveryStore.statePath(this.dir), 'utf8');
    } catch {
      return emptyRuntimeState();
    }
    try {
      const parsed = JSON.parse(raw) as Partial<NotificationRuntimeState>;
      const observedAt: Record<string, string> = {};
      if (parsed && typeof parsed === 'object' && parsed.observedAt && typeof parsed.observedAt === 'object') {
        for (const [key, value] of Object.entries(parsed.observedAt)) {
          if (typeof value === 'string') observedAt[key] = value;
        }
      }
      return {
        schema: 'notification-state/v1',
        observedAt,
        lastReconciledAt:
          typeof parsed?.lastReconciledAt === 'string' ? parsed.lastReconciledAt : null,
      };
    } catch {
      return emptyRuntimeState();
    }
  }

  async saveState(state: NotificationRuntimeState): Promise<void> {
    await ensureDir(this.dir);
    await atomicWrite(NotificationDeliveryStore.statePath(this.dir), `${JSON.stringify(state, null, 2)}\n`);
  }
}
