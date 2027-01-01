import type { ServerResponse } from 'node:http';
import type { SseEvent } from '@brook/contracts';

/**
 * A stream connection is bound to the workspace it was opened under. Project
 * streams additionally scope to one project id (existing semantics: `projectId`
 * is the Brook "project" id, never a workspace id).
 */
export type SseScope = { workspaceId: string; projectId?: string };

function projectKey(workspaceId: string, projectId: string): string {
  return `${workspaceId}\u0000${projectId}`;
}

export class SseHub {
  private readonly workspaceClients = new Map<string, Set<ServerResponse>>();
  private readonly projectClients = new Map<string, Set<ServerResponse>>();

  add(scope: SseScope, res: ServerResponse): void {
    if (!scope.workspaceId) throw new Error('SSE scope requires a workspaceId');
    if (scope.projectId) {
      const key = projectKey(scope.workspaceId, scope.projectId);
      let set = this.projectClients.get(key);
      if (!set) {
        set = new Set();
        this.projectClients.set(key, set);
      }
      set.add(res);
      return;
    }
    let set = this.workspaceClients.get(scope.workspaceId);
    if (!set) {
      set = new Set();
      this.workspaceClients.set(scope.workspaceId, set);
    }
    set.add(res);
  }

  remove(scope: SseScope, res: ServerResponse): void {
    if (scope.projectId) {
      const key = projectKey(scope.workspaceId, scope.projectId);
      const set = this.projectClients.get(key);
      if (!set) return;
      set.delete(res);
      if (set.size === 0) this.projectClients.delete(key);
      return;
    }
    const set = this.workspaceClients.get(scope.workspaceId);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) this.workspaceClients.delete(scope.workspaceId);
  }

  /**
   * Broadcast one event to connections bound to `workspaceId` only. Events
   * never cross a workspace boundary, even when two workspaces happen to use
   * the same project id.
   */
  broadcast(event: SseEvent, workspaceId: string): void {
    if (!workspaceId) return;
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    const targets = new Set<ServerResponse>();
    for (const res of this.workspaceClients.get(workspaceId) ?? []) targets.add(res);
    if (event.projectId) {
      for (const res of this.projectClients.get(projectKey(workspaceId, event.projectId)) ?? []) {
        targets.add(res);
      }
    }
    for (const res of targets) {
      try {
        res.write(payload);
      } catch {
        // The close handler will clean this client up.
      }
    }
  }

  clientCount(): number {
    let count = 0;
    for (const set of this.workspaceClients.values()) count += set.size;
    for (const set of this.projectClients.values()) count += set.size;
    return count;
  }

  closeAll(): void {
    for (const set of this.workspaceClients.values()) {
      for (const res of set) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
    }
    for (const set of this.projectClients.values()) {
      for (const res of set) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
    }
    this.workspaceClients.clear();
    this.projectClients.clear();
  }
}
