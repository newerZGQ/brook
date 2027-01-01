import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  WORKSPACE_DEFAULT_ID,
  WORKSPACE_NAME_MAX_LENGTH,
  workspaceConfigSchema,
  workspaceEntrySchema,
  type WorkspaceConfig,
  type WorkspaceEntry,
} from '@brook/contracts';
import { badRequest } from './errors.js';
import { atomicWrite, ensureDir, randomId, toYaml } from './fs.js';
import { withFileLock } from './fs-locks.js';
import {
  backupAppDataDirectory,
  rewritePathReferences,
} from './app-data-location.js';
import {
  defaultDeploymentConfig,
  defaultWorkspaceConfig,
  writeDeploymentConfig,
  writeWorkspaceConfig,
} from './config.js';
import {
  DEFAULT_WORKSPACE_ID,
  WORKSPACES_INDEX_FILE,
  WorkspaceRegistry,
  workspacesIndexPath,
  type WorkspaceLogFn,
} from './workspace-registry.js';
import { workspacePaths, workspacesRoot } from './workspace-paths.js';

export const DEFAULT_WORKSPACE_NAME = '默认工作区';
export const MIGRATION_JOURNAL_FILE = 'migration.journal.json';
export const MIGRATION_LOCK_FILE = 'migration.lock';

/** Items moved from the deployment root into `workspaces/ws_default/`. */
export const MIGRATED_ITEMS = [
  'skills',
  'agents',
  'workflows',
  'blueprints',
  'mcp-servers',
  'projects',
  'projects.json',
  'conversations',
  'agent-skills',
  'dsh-home',
  'worker-presets.json',
  'notifications',
  'triggers',
  'triggers-activity',
] as const;

/** Directories every workspace contains. */
export const WORKSPACE_DIRECTORIES = [
  'skills',
  'agents',
  'workflows',
  'blueprints',
  'mcp-servers',
  'projects',
  'conversations',
  'agent-skills',
  'dsh-home',
  'locks',
  'triggers',
  'triggers-activity',
] as const;

/** Asset locations copied when `copyAssetsFrom` is used (never data or secrets). */
const COPIED_ASSET_DIRECTORIES = [
  'skills',
  'agents',
  'workflows',
  'blueprints',
  'mcp-servers',
  'triggers',
] as const;

export interface EnsureDeploymentLayoutOptions {
  appDataDir: string;
  launchDir?: string;
  log?: WorkspaceLogFn;
}

export interface EnsureDeploymentLayoutResult {
  status: 'already-migrated' | 'migrated' | 'fresh' | 'recovered';
  backupDir?: string;
  warnings: string[];
}

interface MigrationJournal {
  schema: 'workspace-migration/v1';
  startedAt: string;
  backupDir: string;
  steps: {
    backup?: boolean;
    dirs?: boolean;
    meta?: boolean;
    workspaceConfig?: boolean;
    moved?: string[];
    rewritten?: boolean;
    registry?: boolean;
    rootConfig?: boolean;
  };
}

async function exists(target: string): Promise<boolean> {
  return fs
    .access(target)
    .then(() => true)
    .catch(() => false);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function timestampForBackup(date = new Date()): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

async function ensureWorkspaceDirectories(root: string): Promise<void> {
  await ensureDir(root);
  await fs.chmod(root, 0o700).catch(() => undefined);
  for (const dir of WORKSPACE_DIRECTORIES) {
    const target = path.join(root, dir);
    await ensureDir(target);
    await fs.chmod(target, 0o700).catch(() => undefined);
  }
}

/** Create a workspace directory with its metadata, config and empty registry. */
async function writeWorkspaceFiles(
  root: string,
  entry: { id: string; name: string; createdAt: string; copiedFrom?: string },
): Promise<void> {
  await ensureWorkspaceDirectories(root);
  await atomicWrite(
    path.join(root, 'workspace.yaml'),
    toYaml({
      schema: 'workspace/v1',
      id: entry.id,
      name: entry.name,
      createdAt: entry.createdAt,
      ...(entry.copiedFrom ? { copiedFrom: entry.copiedFrom } : {}),
    }),
  );
  await writeWorkspaceConfig(root, defaultWorkspaceConfig(entry.id));
  await atomicWrite(
    path.join(root, 'projects.json'),
    `${JSON.stringify({ schema: 'projects-registry/v1', projects: [] }, null, 2)}\n`,
  );
}

function registryFile(entries: WorkspaceEntry[], current = DEFAULT_WORKSPACE_ID) {
  return {
    schema: 'workspace-registry/v1' as const,
    defaultWorkspace: DEFAULT_WORKSPACE_ID,
    current,
    workspaces: entries,
  };
}

async function writeRegistry(appDataDir: string, entries: WorkspaceEntry[], current: string): Promise<void> {
  await atomicWrite(
    workspacesIndexPath(appDataDir),
    toYaml(registryFile(entries, current)),
  );
}

/**
 * Make sure `app-data` uses the workspace layout.
 *
 * - registry present: no-op.
 * - no root config: brand-new install (write `app-config/v2` + `ws_default`).
 * - root config `app-config/v1`: one-time lossless migration of the legacy
 *   single-workspace layout into `workspaces/ws_default`.
 * - root config `app-config/v2` but no registry: finish a previous run when
 *   `ws_default` is complete, otherwise fail with recovery instructions.
 */
export async function ensureDeploymentLayout(
  options: EnsureDeploymentLayoutOptions,
): Promise<EnsureDeploymentLayoutResult> {
  const appDataDir = path.resolve(options.appDataDir);
  const launchDir = path.resolve(options.launchDir ?? appDataDir);
  const log = options.log ?? (() => undefined);
  const index = workspacesIndexPath(appDataDir);

  if (await exists(index)) {
    return { status: 'already-migrated', warnings: [] };
  }

  const configPath = path.join(appDataDir, 'config.yaml');
  if (!(await exists(configPath))) {
    await ensureDir(appDataDir);
    await ensureDir(path.join(appDataDir, 'locks'));
    const createdAt = new Date().toISOString();
    const layout = workspacePaths(appDataDir, DEFAULT_WORKSPACE_ID);
    await writeWorkspaceFiles(layout.root, {
      id: DEFAULT_WORKSPACE_ID,
      name: DEFAULT_WORKSPACE_NAME,
      createdAt,
    });
    await writeDeploymentConfig(appDataDir, defaultDeploymentConfig(appDataDir));
    await writeRegistry(
      appDataDir,
      [
        {
          id: DEFAULT_WORKSPACE_ID,
          name: DEFAULT_WORKSPACE_NAME,
          createdAt,
          status: 'active',
        },
      ],
      DEFAULT_WORKSPACE_ID,
    );
    log('workspace layout initialized', { workspaceId: DEFAULT_WORKSPACE_ID });
    return { status: 'fresh', warnings: [] };
  }

  let rootConfig: unknown;
  try {
    rootConfig = YAML.parse(await fs.readFile(configPath, 'utf8')) ?? {};
  } catch (err) {
    throw new Error(`cannot read ${configPath}: ${(err as Error).message}`);
  }
  const schema = isRecord(rootConfig) ? rootConfig.schema : undefined;

  if (schema === 'app-config/v2') {
    const layout = workspacePaths(appDataDir, DEFAULT_WORKSPACE_ID);
    if (!(await exists(path.join(layout.root, 'workspace.yaml')))) {
      throw new Error(
        `workspace layout is incomplete: ${index} and ${path.join(layout.root, 'workspace.yaml')} are missing; restore from the migration backup before starting`,
      );
    }
    // Rebuild from `workspaces/*/workspace.yaml` so a lost index file does not
    // silently unregister every workspace except `ws_default`.
    await WorkspaceRegistry.rebuildFromDisk(appDataDir, log);
    log('workspace registry rebuilt for existing workspace layout', {
      workspaceId: DEFAULT_WORKSPACE_ID,
    });
    return { status: 'recovered', warnings: [] };
  }

  return migrateLegacyAppData({ appDataDir, launchDir, log });
}

/**
 * One-time migration of a legacy single-workspace `app-data` directory into
 * `workspaces/ws_default/`. The migration only moves files and rewrites plain
 * config paths: it never parses or executes workflow / blueprint / MCP / script
 * configuration and never starts an attempt.
 */
export async function migrateLegacyAppData(
  options: EnsureDeploymentLayoutOptions,
): Promise<EnsureDeploymentLayoutResult> {
  const appDataDir = path.resolve(options.appDataDir);
  const launchDir = path.resolve(options.launchDir ?? appDataDir);
  const log = options.log ?? (() => undefined);
  const locksDir = path.join(appDataDir, 'locks');
  await ensureDir(locksDir);

  return withFileLock(path.join(locksDir, MIGRATION_LOCK_FILE), async () => {
    const startedMs = Date.now();
    const journalPath = path.join(locksDir, MIGRATION_JOURNAL_FILE);
    const journal = await readJournal(journalPath);
    const current: MigrationJournal =
      journal ?? {
        schema: 'workspace-migration/v1',
        startedAt: new Date().toISOString(),
        backupDir: backupDirectoryFor(appDataDir, launchDir),
        steps: {},
      };
    const saveJournal = async (): Promise<void> => {
      await atomicWrite(journalPath, `${JSON.stringify(current, null, 2)}\n`);
    };
    const layout = workspacePaths(appDataDir, DEFAULT_WORKSPACE_ID);
    const workspaceRoot = layout.root;
    const warnings: string[] = [];

    log('workspace migration started', {
      workspaceId: DEFAULT_WORKSPACE_ID,
      backupDir: current.backupDir,
    });
    await saveJournal();

    try {
      // 1. Backup a faithful mirror of the pre-migration directory.
      if (!current.steps.backup || !(await exists(current.backupDir))) {
        await backupAppDataDirectory(appDataDir, current.backupDir);
      }
      current.steps.backup = true;
      await saveJournal();

      // 2. Directories + workspace metadata.
      await ensureWorkspaceDirectories(workspaceRoot);
      current.steps.dirs = true;
      await saveJournal();

      if (!current.steps.meta) {
        await atomicWrite(
          path.join(workspaceRoot, 'workspace.yaml'),
          toYaml({
            schema: 'workspace/v1',
            id: DEFAULT_WORKSPACE_ID,
            name: DEFAULT_WORKSPACE_NAME,
            createdAt: current.startedAt,
          }),
        );
        current.steps.meta = true;
        await saveJournal();
      }

      // 3. Split the root config into workspace config + deployment config.
      const rootRaw = await readRawRootConfig(appDataDir);
      if (!current.steps.workspaceConfig) {
        const workspaceConfig = splitWorkspaceConfig(rootRaw, appDataDir, warnings);
        await writeWorkspaceConfig(workspaceRoot, workspaceConfig);
        current.steps.workspaceConfig = true;
        await saveJournal();
      }

      // 4. Move legacy data directories into the default workspace.
      const moved = new Set(current.steps.moved ?? []);
      for (const item of MIGRATED_ITEMS) {
        if (moved.has(item)) continue;
        const source = path.join(appDataDir, item);
        const target = path.join(workspaceRoot, item);
        const sourceExists = await exists(source);
        const targetExists = await exists(target);
        if (!sourceExists) {
          if (!targetExists && item !== 'worker-presets.json') {
            log('workspace migration skipped missing item', { workspaceId: DEFAULT_WORKSPACE_ID, item });
          }
          moved.add(item);
          current.steps.moved = [...moved];
          await saveJournal();
          continue;
        }
        if (targetExists) {
          const targetStat = await fs.lstat(target);
          const sourceStat = await fs.lstat(source);
          if (sourceStat.isFile() && targetStat.isFile()) {
            // Re-run after a partial move: keep the already-moved copy.
            await fs.rm(source, { force: true });
          } else if (targetStat.isDirectory() && (await fs.readdir(target)).length === 0) {
            // The empty directory skeleton was pre-created; replace it with the
            // legacy directory itself (same-disk rename is atomic).
            await fs.rmdir(target);
            await fs.rename(source, target);
          } else {
            throw new Error(
              `workspace migration conflict: both ${source} and ${target} exist; resolve manually using ${current.backupDir}`,
            );
          }
        } else {
          await fs.rename(source, target);
        }
        moved.add(item);
        current.steps.moved = [...moved];
        await saveJournal();
      }

      // 5. Rewrite absolute path references in the moved projects registry.
      if (!current.steps.rewritten) {
        await rewriteProjectsRegistry(workspaceRoot, appDataDir, workspaceRoot);
        current.steps.rewritten = true;
        await saveJournal();
      }

      // 6. Write the workspace registry last, then the root deployment config.
      if (!current.steps.registry) {
        await writeRegistry(
          appDataDir,
          [
            {
              id: DEFAULT_WORKSPACE_ID,
              name: DEFAULT_WORKSPACE_NAME,
              createdAt: current.startedAt,
              status: 'active',
            },
          ],
          DEFAULT_WORKSPACE_ID,
        );
        current.steps.registry = true;
        await saveJournal();
      }

      if (!current.steps.rootConfig) {
        await writeDeploymentConfig(appDataDir, buildDeploymentConfig(rootRaw, appDataDir, warnings));
        current.steps.rootConfig = true;
        await saveJournal();
      }

      warnings.push(...(await scanAssetWarnings(workspaceRoot, appDataDir)));

      await fs.rm(journalPath, { force: true }).catch(() => undefined);
      log('workspace migration completed', {
        workspaceId: DEFAULT_WORKSPACE_ID,
        backupDir: current.backupDir,
        movedItems: current.steps.moved ?? [],
        durationMs: Date.now() - startedMs,
        warnings,
      });
      return {
        status: 'migrated' as const,
        backupDir: current.backupDir,
        warnings,
      };
    } catch (err) {
      log('workspace migration failed', {
        workspaceId: DEFAULT_WORKSPACE_ID,
        step: Object.keys(current.steps),
        backupDir: current.backupDir,
        error: String((err as Error).message ?? err),
      });
      throw err;
    }
  });
}

function backupDirectoryFor(appDataDir: string, launchDir: string): string {
  const base = launchDir === appDataDir ? path.dirname(appDataDir) : launchDir;
  return path.join(base, `app-data-backup-${timestampForBackup()}`);
}

async function readJournal(journalPath: string): Promise<MigrationJournal | null> {
  let raw: string;
  try {
    raw = await fs.readFile(journalPath, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as MigrationJournal;
    if (!parsed || typeof parsed !== 'object' || parsed.schema !== 'workspace-migration/v1') {
      return null;
    }
    parsed.steps = parsed.steps ?? {};
    return parsed;
  } catch {
    return null;
  }
}

async function readRawRootConfig(appDataDir: string): Promise<Record<string, unknown>> {
  const configPath = path.join(appDataDir, 'config.yaml');
  const parsed: unknown = YAML.parse(await fs.readFile(configPath, 'utf8')) ?? {};
  return isRecord(parsed) ? parsed : {};
}

function relativeWorkspacePath(
  appDataDir: string,
  value: unknown,
  key: string,
  warnings: string[],
): string | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  if (!path.isAbsolute(value)) return value;
  const resolved = path.resolve(value);
  const root = path.resolve(appDataDir);
  const rel = path.relative(root, resolved);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/');
  }
  warnings.push(
    `paths.${key} points outside the application data directory (${value}); kept as-is — verify workspace isolation`,
  );
  return value;
}

function splitWorkspaceConfig(
  rootRaw: Record<string, unknown>,
  appDataDir: string,
  warnings: string[],
): WorkspaceConfig {
  const pathsRaw = isRecord(rootRaw.paths) ? rootRaw.paths : {};
  const paths: WorkspaceConfig['paths'] = {};
  for (const key of ['workflows', 'agents', 'blueprints', 'skills', 'mcpServers', 'projects'] as const) {
    const value = relativeWorkspacePath(appDataDir, pathsRaw[key], key, warnings);
    if (value !== undefined) paths[key] = value;
  }
  const aiRaw = isRecord(rootRaw.ai) ? rootRaw.ai : {};
  const concurrencyRaw = aiRaw.concurrency;
  const config = {
    schema: 'workspace-config/v1' as const,
    context: isRecord(rootRaw.context) ? rootRaw.context : {},
    environment: isRecord(rootRaw.environment) ? rootRaw.environment : {},
    assistant: isRecord(rootRaw.assistant) ? rootRaw.assistant : {},
    ai: {
      ...(typeof concurrencyRaw === 'number' ? { concurrency: concurrencyRaw } : {}),
    },
    paths,
    // Keep the optional notifications section with its workspace (it carries
    // per-owner channel settings and masked credentials).
    ...(rootRaw.notifications !== undefined ? { notifications: rootRaw.notifications } : {}),
  };
  const result = workspaceConfigSchema.safeParse(config);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(
      `cannot migrate workspace config: ${
        issue ? `${issue.path.join('.') || 'config'}: ${issue.message}` : 'invalid'
      }`,
    );
  }
  return result.data;
}

function buildDeploymentConfig(
  rootRaw: Record<string, unknown>,
  appDataDir: string,
  warnings: string[],
) {
  const base = defaultDeploymentConfig(appDataDir);
  const agentRuntimes: Record<string, { adapter: string; options: Record<string, unknown> }> = {};
  if (isRecord(rootRaw.agentRuntimes)) {
    for (const [id, value] of Object.entries(rootRaw.agentRuntimes)) {
      if (!isRecord(value)) continue;
      const adapter = typeof value.adapter === 'string' ? value.adapter : '';
      const options = isRecord(value.options) ? { ...value.options } : {};
      if (id === 'dsh') {
        const profileHome = options.profileHome;
        if (typeof profileHome === 'string' && profileHome.trim().length > 0) {
          const resolved = path.resolve(profileHome);
          if (resolved === path.resolve(appDataDir, 'dsh-home')) {
            // Per-workspace profileHome is derived from the workspace root now.
            delete options.profileHome;
          } else {
            warnings.push(
              `agentRuntimes.dsh.options.profileHome (${profileHome}) was kept at the deployment level; move it into the workspace config to isolate it`,
            );
          }
        }
      }
      agentRuntimes[id] = { adapter, options };
    }
  }
  return {
    schema: 'app-config/v2' as const,
    server: base.server,
    agentRuntimes: Object.keys(agentRuntimes).length > 0 ? agentRuntimes : base.agentRuntimes,
    agentProfiles:
      isRecord(rootRaw.agentProfiles) && Object.keys(rootRaw.agentProfiles).length > 0
        ? (rootRaw.agentProfiles as typeof base.agentProfiles)
        : base.agentProfiles,
    ai: {},
  };
}

async function rewriteProjectsRegistry(
  workspaceRoot: string,
  fromDir: string,
  toDir: string,
): Promise<void> {
  const file = path.join(workspaceRoot, 'projects.json');
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`cannot rewrite ${file}: ${(err as Error).message}`);
  }
  const rewritten = rewritePathReferences(parsed, fromDir, toDir);
  await atomicWrite(file, `${JSON.stringify(rewritten, null, 2)}\n`);
}

/** Read-only scan for asset files that embed the old absolute app-data path. */
async function scanAssetWarnings(workspaceRoot: string, appDataDir: string): Promise<string[]> {
  const warnings: string[] = [];
  const agentsDir = path.join(workspaceRoot, 'agents');
  const entries = await fs.readdir(agentsDir).catch(() => []);
  for (const entry of entries) {
    const file = path.join(agentsDir, entry);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || !stat.isFile() || stat.size > 1_000_000) continue;
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    if (text.includes(appDataDir)) {
      warnings.push(
        `${path.join('agents', entry)} references the old absolute path ${appDataDir}; override it with the workspace environment`,
      );
    }
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Creating a workspace (with optional asset copy, FR-12)
// ---------------------------------------------------------------------------

export interface CreateWorkspaceOptions {
  appDataDir: string;
  name: string;
  copyAssetsFrom?: string;
  log?: WorkspaceLogFn;
}

export async function createWorkspace(options: CreateWorkspaceOptions): Promise<WorkspaceEntry> {
  const appDataDir = path.resolve(options.appDataDir);
  const log = options.log ?? (() => undefined);
  const name = options.name.trim();
  if (name.length === 0 || name.length > WORKSPACE_NAME_MAX_LENGTH) {
    throw badRequest(`workspace name must be 1-${WORKSPACE_NAME_MAX_LENGTH} characters`);
  }
  const registry = await WorkspaceRegistry.load(appDataDir, log);
  if (options.copyAssetsFrom) {
    const source = registry.entry(options.copyAssetsFrom);
    if (!source || source.status !== 'active') {
      throw badRequest(`copyAssetsFrom workspace not found: ${options.copyAssetsFrom}`);
    }
  }

  const id = randomId('ws');
  const stagingParent = path.join(workspacesRoot(appDataDir), '.staging');
  const staging = path.join(stagingParent, id);
  const finalRoot = workspacePaths(appDataDir, id).root;
  const createdAt = new Date().toISOString();
  let copiedFiles = 0;

  try {
    await ensureDir(stagingParent);
    await fs.chmod(stagingParent, 0o700).catch(() => undefined);
    await writeWorkspaceFiles(staging, {
      id,
      name,
      createdAt,
      ...(options.copyAssetsFrom ? { copiedFrom: options.copyAssetsFrom } : {}),
    });
    if (options.copyAssetsFrom) {
      const sourceRoot = workspacePaths(appDataDir, options.copyAssetsFrom).root;
      copiedFiles = await copyWorkspaceAssets(sourceRoot, staging);
    }
    await fs.rename(staging, finalRoot);
  } catch (err) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }

  try {
    const entry = workspaceEntrySchema.parse({ id, name, createdAt, status: 'active' });
    await registry.add(entry, { makeCurrent: true });
    log('workspace created', {
      workspaceId: id,
      copyAssetsFrom: options.copyAssetsFrom,
      copiedFiles,
    });
    return entry;
  } catch (err) {
    await fs.rm(finalRoot, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Copy the asset libraries of a source workspace into `targetRoot`:
 * `skills/ agents/ workflows/ blueprints/ mcp-servers/ worker-presets.json`.
 * Projects, conversations, dsh-home, locks, environment and context are never
 * copied. Each file is read once and written atomically, so the copy is a
 * consistent snapshot of one moment.
 */
export async function copyWorkspaceAssets(
  sourceRoot: string,
  targetRoot: string,
): Promise<number> {
  let count = 0;
  for (const dir of COPIED_ASSET_DIRECTORIES) {
    const fromDir = path.join(sourceRoot, dir);
    const files = await listFiles(fromDir);
    for (const rel of files) {
      const from = path.join(fromDir, rel);
      const to = path.join(targetRoot, dir, rel);
      await fs.mkdir(path.dirname(to), { recursive: true });
      const data = await fs.readFile(from);
      // Trigger definitions are assets, but their runtime fields belong to the
      // source workspace: strip them so the new workspace computes its own
      // first fire time instead of replaying old ones.
      const payload =
        dir === 'triggers' && /\.ya?ml$/i.test(rel)
          ? stripTriggerRuntimeFields(data.toString('utf8'))
          : data;
      const temp = `${to}.tmp-${process.pid}-${Date.now()}`;
      await fs.writeFile(temp, payload);
      await fs.rename(temp, to);
      count += 1;
    }
  }
  const presets = path.join(sourceRoot, 'worker-presets.json');
  const presetsData = await fs.readFile(presets).catch(() => null);
  if (presetsData) {
    const to = path.join(targetRoot, 'worker-presets.json');
    const temp = `${to}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(temp, presetsData);
    await fs.rename(temp, to);
    count += 1;
  }
  return count;
}

/**
 * Clear `next_fire_at` and `pending_scheduled_at` on a copied trigger file.
 * Unparseable files are copied verbatim; returns the original text then.
 */
function stripTriggerRuntimeFields(raw: string): Buffer {
  try {
    const parsed = YAML.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || parsed.schema !== 'trigger/v1') {
      return Buffer.from(raw, 'utf8');
    }
    const stripped = {
      ...parsed,
      next_fire_at: null,
      pending_scheduled_at: null,
    };
    return Buffer.from(YAML.stringify(stripped), 'utf8');
  } catch {
    return Buffer.from(raw, 'utf8');
  }
}

async function listFiles(dir: string, base = dir): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFiles(abs, base)));
    } else if (entry.isFile()) {
      out.push(path.relative(base, abs));
    }
  }
  return out;
}

export { WORKSPACES_INDEX_FILE };
