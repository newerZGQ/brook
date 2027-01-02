import type { WorkerToolset } from '@brook/agent-runtime';
import type { TransferContext } from './transfer.js';
import type { CoordinatorTrigger } from './scheduler.js';

export interface AttemptRecord {
  attemptId: string;
  /** Coordinator attempts have their own auth and tool surface. */
  role: 'agent' | 'coordinator';
  /** Existing "project" id (`prj_*`); not a workspace id. */
  projectId: string;
  /** Owning workspace of this attempt (server-bound, never a tool argument). */
  workspaceId?: string;
  agentId: string;
  round: number;
  /** Present on coordinator attempts: distinguishes failure answers from gate consultations. */
  coordinatorTrigger?: CoordinatorTrigger;
  token: string;
  tools: WorkerToolset;
  /** Present only for push/pull transfer attempts. */
  transfer?: TransferContext;
  active: boolean;
  createdAt: string;
}

export class AttemptRegistry {
  private readonly byId = new Map<string, AttemptRecord>();
  private readonly byToken = new Map<string, AttemptRecord>();

  register(record: AttemptRecord): void {
    this.byId.set(record.attemptId, record);
    this.byToken.set(record.token, record);
  }

  get(attemptId: string): AttemptRecord | undefined {
    return this.byId.get(attemptId);
  }

  getByToken(token: string): AttemptRecord | undefined {
    return this.byToken.get(token);
  }

  /**
   * All registered attempts, including their per-attempt `token` and tools.
   * Diagnostics and tests only — never expose this view outside the server.
   */
  list(): AttemptRecord[] {
    return [...this.byId.values()];
  }

  revoke(attemptId: string): void {
    const record = this.byId.get(attemptId);
    if (record) record.active = false;
  }

  remove(attemptId: string): void {
    const record = this.byId.get(attemptId);
    if (!record) return;
    record.active = false;
    this.byId.delete(attemptId);
    this.byToken.delete(record.token);
  }

  /** Deactivate and forget every attempt of one project (project deletion). */
  removeProject(projectId: string): void {
    for (const [attemptId, record] of [...this.byId]) {
      if (record.projectId !== projectId) continue;
      record.active = false;
      this.byId.delete(attemptId);
      this.byToken.delete(record.token);
    }
  }
}
