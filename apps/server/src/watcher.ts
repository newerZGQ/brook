import { promises as fs, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import type { SseEvent } from '@brook/contracts';
import type { SseHub } from './sse.js';

/**
 * Watches every project's workspace/ for direct edits and input uploads. File
 * changes only invalidate UI caches; they never pass, fail, or retry an agent.
 *
 * The class name is historical: it watches the **project working directories**
 * (`<workspaceRoot>/projects/<prj_id>/workspace`), not the workspace feature.
 * Each loaded workspace owns one watcher bound to its own `workspaceId`.
 */
export class WorkspaceWatcher {
  private watcher: FSWatcher | undefined;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private closed = false;

  constructor(
    private readonly projectRoot: string,
    private readonly emit: (event: SseEvent) => void,
    private readonly log: (message: string, details?: Record<string, unknown>) => void = () => undefined,
  ) {}

  static forHub(
    projectRoot: string,
    hub: SseHub,
    workspaceId: string,
    log?: (message: string, details?: Record<string, unknown>) => void,
  ): WorkspaceWatcher {
    return new WorkspaceWatcher(projectRoot, (event) => hub.broadcast(event, workspaceId), log);
  }

  async start(): Promise<void> {
    await fs.mkdir(this.projectRoot, { recursive: true });
    try {
      this.watcher = watch(this.projectRoot, { recursive: true }, (_event, filename) => {
        if (this.closed || !filename) return;
        const rel = path.relative(this.projectRoot, path.join(this.projectRoot, filename.toString()));
        const parts = rel.split(path.sep);
        if (parts.length < 2 || parts[1] !== 'workspace') return;
        const projectId = parts[0];
        this.schedule(projectId);
      });
      this.watcher.on('error', (err) => {
        this.log('workspace watcher error', { error: String(err.message) });
      });
    } catch (err) {
      this.log('workspace watcher unavailable', { error: String((err as Error).message) });
    }
  }

  private schedule(projectId: string): void {
    const existing = this.timers.get(projectId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.timers.delete(projectId);
      if (this.closed) return;
      this.emit({
        type: 'workspace.changed',
        projectId,
        at: new Date().toISOString(),
      });
    }, 200);
    this.timers.set(projectId, timer);
  }

  close(): void {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.watcher?.close();
  }
}
