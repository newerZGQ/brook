import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  WORKSPACE_DEFAULT_ID,
  workspaceEntrySchema,
  workspaceMetaSchema,
  workspaceRegistrySchema,
  type WorkspaceEntry,
  type WorkspaceRegistryFile,
} from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { withFileLock } from './fs-locks.js';
import { workspacesRoot } from './workspace-paths.js';

export type WorkspaceLogFn = (message: string, details?: Record<string, unknown>) => void;

export const WORKSPACES_INDEX_FILE = 'workspaces-index.yaml';
export const DEFAULT_WORKSPACE_ID = WORKSPACE_DEFAULT_ID;
export const WORKSPACES_INDEX_LOCK = 'workspaces-index.lock';

export function workspacesIndexPath(appDataDir: string): string {
  return path.join(appDataDir, WORKSPACES_INDEX_FILE);
}

export interface WorkspaceRegistryOptions {
  log?: WorkspaceLogFn;
}

/**
 * Deployment-level workspace registry backed by `workspaces-index.yaml`.
 *
 * The registry holds metadata only (id / name / status / createdAt); disk paths
 * are always derived from the id, and no credentials ever live here.
 */
export class WorkspaceRegistry {
  private readonly indexPath: string;
  private readonly log: WorkspaceLogFn;

  private constructor(
    private readonly appDataDir: string,
    private data: WorkspaceRegistryFile,
    options: WorkspaceRegistryOptions = {},
  ) {
    this.appDataDir = path.resolve(appDataDir);
    this.indexPath = workspacesIndexPath(this.appDataDir);
    this.log = options.log ?? (() => undefined);
  }

  static async load(appDataDir: string, log?: WorkspaceLogFn): Promise<WorkspaceRegistry> {
    const resolved = path.resolve(appDataDir);
    const indexPath = workspacesIndexPath(resolved);
    const options: WorkspaceRegistryOptions = { log };
    let raw: string;
    try {
      raw = await fs.readFile(indexPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`workspace registry missing: ${indexPath}`);
      }
      throw err;
    }

    let parsed: unknown;
    try {
      parsed = YAML.parse(raw) ?? {};
    } catch (err) {
      return WorkspaceRegistry.rebuild(resolved, options, `invalid YAML: ${(err as Error).message}`);
    }
    const result = workspaceRegistrySchema.safeParse(parsed);
    if (!result.success) {
      const issue = result.error.issues[0];
      return WorkspaceRegistry.rebuild(
        resolved,
        options,
        issue ? `${issue.path.join('.') || 'file'}: ${issue.message}` : 'invalid file',
      );
    }

    const registry = new WorkspaceRegistry(resolved, normalizeRegistry(result.data), options);
    let changed = false;
    const ids = new Set(registry.data.workspaces.map((entry) => entry.id));

    if (!ids.has(registry.data.defaultWorkspace)) {
      const fallback = ids.has(DEFAULT_WORKSPACE_ID)
        ? DEFAULT_WORKSPACE_ID
        : registry.data.workspaces[0]?.id;
      log?.('workspace default invalid, falling back', {
        requested: registry.data.defaultWorkspace,
        fallback,
      });
      if (fallback) {
        registry.data.defaultWorkspace = fallback;
        changed = true;
      }
    }

    const current = registry.entry(registry.data.current);
    if (!current || current.status !== 'active') {
      const fallback = registry.defaultId();
      log?.('workspace registry current invalid, falling back to default', {
        requested: registry.data.current,
        fallback,
      });
      registry.data.current = fallback;
      changed = true;
    }

    if (changed) await registry.save().catch(() => undefined);
    return registry;
  }

  /**
   * Rebuild the registry from `workspaces/<id>/workspace.yaml` when the index
   * file is missing (for example after an interrupted workspace creation).
   */
  static async rebuildFromDisk(
    appDataDir: string,
    log?: WorkspaceLogFn,
  ): Promise<WorkspaceRegistry> {
    return WorkspaceRegistry.rebuild(path.resolve(appDataDir), { log }, 'registry file missing');
  }

  /** Rebuild from `workspaces/<id>/workspace.yaml` when the index is unreadable. */
  private static async rebuild(
    appDataDir: string,
    options: WorkspaceRegistryOptions,
    reason: string,
  ): Promise<WorkspaceRegistry> {
    options.log?.('workspace registry invalid, rebuilding from disk', { error: reason });
    const entries: WorkspaceEntry[] = [];
    const root = workspacesRoot(appDataDir);
    const dirs = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const dir of dirs) {
      if (!dir.isDirectory() || dir.name.startsWith('.')) continue;
      const metaFile = path.join(root, dir.name, 'workspace.yaml');
      let metaRaw: string;
      try {
        metaRaw = await fs.readFile(metaFile, 'utf8');
      } catch {
        continue;
      }
      let metaJson: unknown;
      try {
        metaJson = YAML.parse(metaRaw);
      } catch {
        continue;
      }
      const meta = workspaceMetaSchema.safeParse(metaJson);
      if (!meta.success || meta.data.id !== dir.name) continue;
      entries.push({
        id: meta.data.id,
        name: meta.data.name,
        createdAt: meta.data.createdAt,
        status: 'active',
      });
    }
    if (entries.length === 0) {
      throw new Error(`workspace registry is invalid (${reason}) and no workspace directory can be recovered`);
    }
    entries.sort((a, b) => {
      if (a.id === DEFAULT_WORKSPACE_ID) return -1;
      if (b.id === DEFAULT_WORKSPACE_ID) return 1;
      return a.createdAt.localeCompare(b.createdAt);
    });
    const defaultWorkspace = entries.find((entry) => entry.id === DEFAULT_WORKSPACE_ID)?.id ?? entries[0]!.id;
    const registry = new WorkspaceRegistry(
      appDataDir,
      {
        schema: 'workspace-registry/v1',
        defaultWorkspace,
        current: defaultWorkspace,
        workspaces: entries,
      },
      options,
    );
    await ensureDir(appDataDir);
    await atomicWrite(registry.indexPath, toYaml(registry.data));
    return registry;
  }

  list(): WorkspaceEntry[] {
    return this.data.workspaces.map((entry) => ({ ...entry }));
  }

  currentId(): string {
    return this.data.current;
  }

  defaultId(): string {
    return this.data.defaultWorkspace;
  }

  entry(id: string): WorkspaceEntry | undefined {
    return this.data.workspaces.find((entry) => entry.id === id);
  }

  file(): WorkspaceRegistryFile {
    return {
      ...this.data,
      workspaces: this.data.workspaces.map((entry) => ({ ...entry })),
      schema: 'workspace-registry/v1',
      defaultWorkspace: this.data.defaultWorkspace,
    };
  }

  async setCurrent(workspaceId: string): Promise<void> {
    const entry = this.entry(workspaceId);
    if (!entry || entry.status !== 'active') {
      throw new Error(`workspace not found or not active: ${workspaceId}`);
    }
    this.data.current = workspaceId;
    await this.save();
  }

  async add(entry: WorkspaceEntry, options: { makeCurrent?: boolean } = {}): Promise<void> {
    const parsed = workspaceEntrySchema.parse(entry);
    if (this.entry(parsed.id)) {
      throw new Error(`workspace already exists: ${parsed.id}`);
    }
    this.data.workspaces.push(parsed);
    if (options.makeCurrent) this.data.current = parsed.id;
    await this.save();
  }

  async update(id: string, patch: Partial<WorkspaceEntry>): Promise<void> {
    const entry = this.entry(id);
    if (!entry) throw new Error(`workspace not found: ${id}`);
    Object.assign(entry, workspaceEntrySchema.parse({ ...entry, ...patch, id }));
    await this.save();
  }

  /**
   * Remove a workspace entry from the registry. The current workspace and the
   * last remaining workspace cannot be removed; removing the default workspace
   * moves the default pointer to the current workspace so the index stays valid.
   * The workspace data directory is deleted by the deployment manager.
   */
  async remove(id: string): Promise<WorkspaceEntry> {
    const entry = this.entry(id);
    if (!entry) throw new Error(`workspace not found: ${id}`);
    if (this.data.current === id) {
      throw new Error(`cannot remove the current workspace: ${id}`);
    }
    if (this.data.workspaces.length <= 1) {
      throw new Error('cannot remove the last workspace');
    }
    const remaining = this.data.workspaces.filter((item) => item.id !== id);
    this.data.workspaces = remaining;
    if (this.data.defaultWorkspace === id) {
      const current = remaining.find((item) => item.id === this.data.current);
      this.data.defaultWorkspace = current?.id ?? remaining[0]!.id;
    }
    await this.save();
    return { ...entry };
  }

  /** Persist the registry under the deployment-level registry lock. */
  async save(): Promise<void> {
    await ensureDir(this.appDataDir);
    await ensureDir(path.join(this.appDataDir, 'locks'));
    await withFileLock(path.join(this.appDataDir, 'locks', WORKSPACES_INDEX_LOCK), async () => {
      await atomicWrite(this.indexPath, toYaml(this.data));
    });
  }
}

function normalizeRegistry(file: WorkspaceRegistryFile): WorkspaceRegistryFile {
  return {
    schema: 'workspace-registry/v1',
    defaultWorkspace: file.defaultWorkspace,
    current: file.current,
    workspaces: file.workspaces.map((entry) => ({
      ...entry,
      status: entry.status ?? 'active',
    })),
  };
}
