import type { ServerResponse } from 'node:http';
import type { SseEvent } from '@brook/contracts';

export class SseHub {
  private readonly projectClients = new Map<string, Set<ServerResponse>>();
  private readonly globalClients = new Set<ServerResponse>();

  add(projectId: string | '*', res: ServerResponse): void {
    if (projectId === '*') {
      this.globalClients.add(res);
      return;
    }
    let set = this.projectClients.get(projectId);
    if (!set) {
      set = new Set();
      this.projectClients.set(projectId, set);
    }
    set.add(res);
  }

  remove(projectId: string | '*', res: ServerResponse): void {
    if (projectId === '*') {
      this.globalClients.delete(res);
      return;
    }
    const set = this.projectClients.get(projectId);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) this.projectClients.delete(projectId);
  }

  broadcast(event: SseEvent): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    const targets = new Set<ServerResponse>();
    if (event.projectId) {
      for (const res of this.projectClients.get(event.projectId) ?? []) targets.add(res);
    } else {
      for (const set of this.projectClients.values()) {
        for (const res of set) targets.add(res);
      }
    }
    for (const res of this.globalClients) targets.add(res);
    for (const res of targets) {
      try {
        res.write(payload);
      } catch {
        // The close handler will clean this client up.
      }
    }
  }

  clientCount(): number {
    let count = this.globalClients.size;
    for (const set of this.projectClients.values()) count += set.size;
    return count;
  }

  closeAll(): void {
    for (const res of this.globalClients) {
      try {
        res.end();
      } catch {
        /* ignore */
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
    this.globalClients.clear();
    this.projectClients.clear();
  }
}
