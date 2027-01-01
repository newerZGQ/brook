import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  RuntimeConfig,
  WorkspaceEntry,
  WorkspaceSummary,
} from '@brook/contracts';
import {
  AppError,
  WorkspaceRegistry,
  badRequest,
  createWorkspace,
  ensureDeploymentLayout,
  loadDeploymentConfig,
  loadWorkspaceConfig,
  mergeWorkspaceRuntimeConfig,
  notFound,
  workspaceNeedsEagerLoad,
  workspacePaths,
  type WorkspaceLogFn,
} from '@brook/core';
import { createWorkspaceRuntime, type BrookLog, type WorkspaceRuntime } from './bootstrap.js';
import type { ConversationManager } from './conversations.js';
import type { ProductService } from '@brook/core';
import type { SseHub } from './sse.js';

/** The subset of a loaded workspace that HTTP handlers need. */
export interface WorkspaceRuntimeRef {
  workspaceId: string;
  name: string;
  root: string;
  service: ProductService;
  conversations: ConversationManager;
}

/**
 * Everything `buildApp` needs from the deployment: the current workspace, the
 * workspace list, switching/creating workspaces, and per-record lookup for the
 * internal tool endpoints.
 */
export interface WorkspaceDirectory {
  currentId(): string;
  current(): Promise<WorkspaceRuntimeRef>;
  get(workspaceId: string): Promise<WorkspaceRuntimeRef>;
  listSummaries(): Promise<WorkspaceSummary[]>;
  currentSummary(): Promise<WorkspaceSummary>;
  switchCurrent(workspaceId: string): Promise<void>;
  createWorkspace(input: { name: string; copyAssetsFrom?: string }): Promise<WorkspaceSummary>;
  deleteWorkspace(workspaceId: string): Promise<void>;
  findAttemptOwner(attemptId: string): WorkspaceRuntimeRef | undefined;
  findByConversationId(conversationId: string): Promise<WorkspaceRuntimeRef | undefined>;
  auditOtherWorkspaceLookup(kind: 'project' | 'conversation', id: string): Promise<void>;
  recordBoundaryDenied(details: Record<string, unknown>): void;
  boundaryDeniedCount(): number;
  startScheduling(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface WorkspaceManagerOptions {
  appDataDir: string;
  launchDir: string;
  hub: SseHub;
  toolApiBase: string;
  log?: BrookLog;
}

/**
 * Deployment-level assembly: one workspace registry, one lazily built runtime
 * per workspace (kept resident while the process runs), and the current
 * workspace pointer persisted in `workspaces-index.yaml`.
 */
export class WorkspaceManager implements WorkspaceDirectory {
  private readonly appDataDir: string;
  private readonly launchDir: string;
  private readonly hub: SseHub;
  private readonly toolApiBase: string;
  private readonly log: BrookLog;
  private registry: WorkspaceRegistry | undefined;
  private readonly loadedRuntimes = new Map<string, WorkspaceRuntime>();
  private readonly pending = new Map<string, Promise<WorkspaceRuntime>>();
  private denied = 0;
  private schedulingStarted = false;

  constructor(options: WorkspaceManagerOptions) {
    this.appDataDir = path.resolve(options.appDataDir);
    this.launchDir = path.resolve(options.launchDir);
    this.hub = options.hub;
    this.toolApiBase = options.toolApiBase;
    this.log = options.log ?? ((message, details) => {
      if (details) console.log(`[brook] ${message}`, details);
      else console.log(`[brook] ${message}`);
    });
  }

  private get registryOrThrow(): WorkspaceRegistry {
    if (!this.registry) throw new Error('workspace manager is not initialized');
    return this.registry;
  }

  /**
   * Prepare the deployment layout (fresh install / one-time migration), load
   * the registry and eagerly load the workspaces that need recovery.
   */
  async initialize(): Promise<void> {
    await ensureDeploymentLayout({
      appDataDir: this.appDataDir,
      launchDir: this.launchDir,
      log: this.log,
    });
    this.registry = await WorkspaceRegistry.load(this.appDataDir, this.log);
    await this.current();
    for (const entry of this.registry.list()) {
      if (entry.id === this.registry.currentId()) continue;
      if (entry.status !== 'active') continue;
      const root = workspacePaths(this.appDataDir, entry.id).root;
      let needs = true;
      try {
        needs = await workspaceNeedsEagerLoad(root);
      } catch {
        needs = true;
      }
      if (!needs) continue;
      try {
        await this.get(entry.id);
      } catch (err) {
        this.log('workspace runtime load failed', {
          workspaceId: entry.id,
          error: String((err as Error).message ?? err),
        });
      }
    }
  }

  currentId(): string {
    return this.registryOrThrow.currentId();
  }

  async current(): Promise<WorkspaceRuntime> {
    return this.get(this.currentId());
  }

  async get(workspaceId: string): Promise<WorkspaceRuntime> {
    const loaded = this.loadedRuntimes.get(workspaceId);
    if (loaded) return loaded;
    const inflight = this.pending.get(workspaceId);
    if (inflight) return inflight;
    const task = this.buildRuntime(workspaceId)
      .then((runtime) => {
        this.loadedRuntimes.set(workspaceId, runtime);
        return runtime;
      })
      .finally(() => {
        this.pending.delete(workspaceId);
      });
    this.pending.set(workspaceId, task);
    return task;
  }

  private async buildRuntime(workspaceId: string): Promise<WorkspaceRuntime> {
    const registry = this.registryOrThrow;
    const entry = registry.entry(workspaceId);
    if (!entry) throw notFound(`workspace not found: ${workspaceId}`);
    const layout = workspacePaths(this.appDataDir, workspaceId);
    const metaExists = await fs
      .access(layout.metaFile)
      .then(() => true)
      .catch(() => false);
    if (!metaExists) throw notFound(`workspace not found: ${workspaceId}`);
    const deployment = await loadDeploymentConfig(this.appDataDir);
    const workspaceConfig = await loadWorkspaceConfig(layout.root);
    let config: RuntimeConfig;
    try {
      config = mergeWorkspaceRuntimeConfig({
        appDataDir: this.appDataDir,
        workspaceId,
        workspaceRoot: layout.root,
        deployment,
        workspace: workspaceConfig,
        log: this.log,
      });
    } catch (err) {
      if (err instanceof AppError) {
        this.log('workspace runtime load failed', {
          workspaceId,
          error: err.message,
        });
        throw new AppError('internal_error', `workspace ${workspaceId} is misconfigured: ${err.message}`, undefined, 500);
      }
      throw err;
    }
    let runtime: WorkspaceRuntime;
    try {
      runtime = await createWorkspaceRuntime({
        appDataDir: this.appDataDir,
        workspaceId,
        name: entry.name,
        workspaceRoot: layout.root,
        config,
        deployment,
        ...(workspaceConfig.agentRuntimes ? { workspaceOverrides: workspaceConfig.agentRuntimes } : {}),
        hub: this.hub,
        toolApiBase: this.toolApiBase,
        workspaceInfo: () => {
          const currentId = this.registry?.currentId() ?? workspaceId;
          const currentEntry = this.registry?.entry(currentId);
          return {
            workspace: {
              id: currentId,
              name: currentEntry?.name ?? currentId,
              dir: workspacePaths(this.appDataDir, currentId).root,
            },
            workspaces: this.registry?.list().length ?? 1,
            boundaryDenied: this.denied,
          };
        },
        log: this.log,
      });
    } catch (err) {
      this.log('workspace runtime load failed', {
        workspaceId,
        error: String((err as Error).message ?? err),
      });
      throw err;
    }
    // Workspaces assembled after startup (newly created, or loaded lazily on
    // switch) must start their scheduler too; otherwise their attempts are
    // enqueued but never dispatched.
    if (this.schedulingStarted) runtime.service.startScheduling();
    return runtime;
  }

  loaded(): WorkspaceRuntime[] {
    return [...this.loadedRuntimes.values()];
  }

  private summarize(entry: WorkspaceEntry, currentId: string): WorkspaceSummary {
    return {
      id: entry.id,
      name: entry.name,
      status: entry.status,
      createdAt: entry.createdAt,
      current: entry.id === currentId,
    };
  }

  async listSummaries(): Promise<WorkspaceSummary[]> {
    const registry = this.registryOrThrow;
    const current = registry.currentId();
    return registry.list().map((entry) => this.summarize(entry, current));
  }

  async currentSummary(): Promise<WorkspaceSummary> {
    const registry = this.registryOrThrow;
    const entry = registry.entry(registry.currentId());
    if (!entry) throw notFound(`workspace not found: ${registry.currentId()}`);
    return this.summarize(entry, registry.currentId());
  }

  async switchCurrent(workspaceId: string): Promise<void> {
    const registry = this.registryOrThrow;
    const entry = registry.entry(workspaceId);
    if (!entry || entry.status !== 'active') {
      throw new AppError('not_found', `workspace not found: ${workspaceId}`, undefined, 404);
    }
    // Load first: a workspace that cannot be assembled must not become current.
    await this.get(workspaceId);
    const from = registry.currentId();
    await registry.setCurrent(workspaceId);
    this.log('workspace switched', { workspaceId, from, to: workspaceId });
  }

  async createWorkspace(input: { name: string; copyAssetsFrom?: string }): Promise<WorkspaceSummary> {
    const entry = await createWorkspace({
      appDataDir: this.appDataDir,
      name: input.name,
      ...(input.copyAssetsFrom ? { copyAssetsFrom: input.copyAssetsFrom } : {}),
      log: this.log,
    });
    // The registry file changed on disk; reload it so this manager sees the
    // new entry and current pointer.
    this.registry = await WorkspaceRegistry.load(this.appDataDir, this.log);
    await this.get(entry.id);
    const summary = await this.currentSummary();
    return summary.id === entry.id
      ? summary
      : { id: entry.id, name: entry.name, status: entry.status, createdAt: entry.createdAt, current: false };
  }

  /**
   * Delete a workspace: remove the registry entry, stop its resident runtime,
   * then delete `workspaces/<id>` (projects, conversations, assets and config).
   * The current workspace and the last workspace cannot be deleted.
   */
  async deleteWorkspace(workspaceId: string): Promise<void> {
    const registry = this.registryOrThrow;
    const entry = registry.entry(workspaceId);
    if (!entry) throw notFound(`workspace not found: ${workspaceId}`);
    if (workspaceId === registry.currentId()) {
      throw badRequest('cannot delete the current workspace; switch to another workspace first');
    }
    if (registry.list().length <= 1) {
      throw badRequest('cannot delete the last workspace');
    }
    // Remove the registry entry first (synchronously, before the first await):
    // once it is gone no request can rebuild the runtime while it is being
    // unloaded, and a repeated delete of the same id becomes a plain 404.
    await registry.remove(workspaceId);
    await this.unloadRuntime(workspaceId);
    const root = workspacePaths(this.appDataDir, workspaceId).root;
    try {
      await fs.rm(root, { recursive: true, force: true });
    } catch (err) {
      // The workspace is already gone from the registry; report the leftover
      // directory instead of resurrecting a half-deleted workspace.
      this.log('workspace directory cleanup failed', {
        workspaceId,
        error: String((err as Error).message ?? err),
      });
    }
    this.log('workspace deleted', { workspaceId });
  }

  /** Stop watchers, conversations and services of a resident workspace runtime. */
  private async unloadRuntime(workspaceId: string): Promise<void> {
    const inflight = this.pending.get(workspaceId);
    if (inflight) await inflight.catch(() => undefined);
    const runtime = this.loadedRuntimes.get(workspaceId);
    if (!runtime) return;
    this.loadedRuntimes.delete(workspaceId);
    runtime.watcher.close();
    await runtime.conversations.shutdown().catch(() => undefined);
    await runtime.service.shutdown().catch(() => undefined);
  }

  findAttemptOwner(attemptId: string): WorkspaceRuntime | undefined {
    for (const runtime of this.loadedRuntimes.values()) {
      if (runtime.service.getAttemptRegistry().get(attemptId)) return runtime;
    }
    return undefined;
  }

  async findByConversationId(conversationId: string): Promise<WorkspaceRuntime | undefined> {
    if (!/^[A-Za-z0-9._-]+$/.test(conversationId)) return undefined;
    for (const runtime of this.loadedRuntimes.values()) {
      if (await runtime.conversations.hasConversation(conversationId)) return runtime;
    }
    return undefined;
  }

  recordBoundaryDenied(details: Record<string, unknown>): void {
    this.denied += 1;
    this.log('workspace-boundary denied', details);
  }

  boundaryDeniedCount(): number {
    return this.denied;
  }

  /**
   * Best-effort audit when a data object is not found in the request's
   * workspace: record whether it exists in another workspace. The response
   * stays the same 404 so existence is never revealed.
   */
  async auditOtherWorkspaceLookup(kind: 'project' | 'conversation', id: string): Promise<void> {
    const registry = this.registry;
    if (!registry) return;
    const requestWorkspaceId = registry.currentId();
    if (!id || id.includes('/') || id.includes('\\') || id.includes('..')) return;
    for (const entry of registry.list()) {
      if (entry.id === requestWorkspaceId) continue;
      const root = workspacePaths(this.appDataDir, entry.id).root;
      let found = false;
      if (kind === 'project') {
        try {
          const raw = await fs.readFile(path.join(root, 'projects.json'), 'utf8');
          const parsed = JSON.parse(raw) as { projects?: Array<{ id?: unknown }> };
          found = (parsed.projects ?? []).some((project) => project.id === id);
        } catch {
          found = false;
        }
      } else {
        found = await fs
          .access(path.join(root, 'conversations', id, 'conversation.yaml'))
          .then(() => true)
          .catch(() => false);
      }
      if (found) {
        this.recordBoundaryDenied({
          action: 'object_lookup',
          kind,
          id,
          requestWorkspaceId,
          targetWorkspaceId: entry.id,
        });
        return;
      }
    }
  }

  async startScheduling(): Promise<void> {
    this.schedulingStarted = true;
    // Runtimes still being assembled would otherwise miss the flag, so wait for
    // them before starting every loaded scheduler.
    for (const task of this.pending.values()) {
      await task.catch(() => undefined);
    }
    for (const runtime of this.loadedRuntimes.values()) {
      runtime.service.startScheduling();
    }
  }

  async shutdown(): Promise<void> {
    for (const runtime of this.loadedRuntimes.values()) {
      runtime.watcher.close();
      await runtime.conversations.shutdown().catch(() => undefined);
      await runtime.service.shutdown().catch(() => undefined);
    }
    this.loadedRuntimes.clear();
  }
}

/**
 * Single-workspace adapter for embedding (`buildApp({ service, conversations })`).
 * It exposes the legacy instances as one `ws_default` workspace; creating or
 * switching workspaces is rejected because there is no registry.
 */
export function createLegacyWorkspaceDirectory(options: {
  service: ProductService;
  conversations: ConversationManager;
  workspaceId?: string;
  name?: string;
}): WorkspaceDirectory {
  const identity = options.service.workspaceIdentity();
  const workspaceId = options.workspaceId ?? identity.id;
  const runtime: WorkspaceRuntimeRef = {
    workspaceId,
    name: options.name ?? '默认工作区',
    root: identity.root,
    service: options.service,
    conversations: options.conversations,
  };
  const summary: WorkspaceSummary = {
    id: workspaceId,
    name: runtime.name,
    status: 'active',
    createdAt: new Date(0).toISOString(),
    current: true,
  };
  return {
    currentId: () => workspaceId,
    current: async () => runtime,
    get: async (id) => {
      if (id !== workspaceId) {
        throw new AppError('not_found', `workspace not found: ${id}`, undefined, 404);
      }
      return runtime;
    },
    listSummaries: async () => [summary],
    currentSummary: async () => summary,
    switchCurrent: async (id) => {
      if (id !== workspaceId) {
        throw new AppError('not_found', `workspace not found: ${id}`, undefined, 404);
      }
    },
    createWorkspace: async () => {
      throw badRequest('workspace management requires the multi-workspace deployment layout');
    },
    deleteWorkspace: async () => {
      throw badRequest('workspace management requires the multi-workspace deployment layout');
    },
    findAttemptOwner: (attemptId) =>
      options.service.getAttemptRegistry().get(attemptId) ? runtime : undefined,
    findByConversationId: async (conversationId) =>
      (await options.conversations.hasConversation(conversationId)) ? runtime : undefined,
    auditOtherWorkspaceLookup: async () => undefined,
    recordBoundaryDenied: () => undefined,
    boundaryDeniedCount: () => 0,
    startScheduling: async () => {
      options.service.startScheduling();
    },
    shutdown: async () => {
      await options.conversations.shutdown().catch(() => undefined);
      await options.service.shutdown().catch(() => undefined);
    },
  };
}

export type { WorkspaceLogFn };
