import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  DEFAULT_MAX_LOOP_COUNT,
  appConfigSchema,
  legacyAppConfigSchema,
  workspaceConfigSchema,
  type AgentRuntimeConfig,
  type AppConfig,
  type DeploymentConfig,
  type NotificationsConfig,
  type RuntimeConfig,
  type WorkspaceConfig,
  type WorkspaceRuntimeOverride,
} from '@brook/contracts';
import { badRequest } from './errors.js';
import { atomicWrite, ensureDir, toYaml } from './fs.js';
import { defaultNotificationsConfig } from './notifications/settings.js';
import { WorkspaceRegistry } from './workspace-registry.js';
import { workspacePaths } from './workspace-paths.js';

export const DEPLOYMENT_CONFIG_SCHEMA = 'app-config/v2';
export const WORKSPACE_CONFIG_SCHEMA = 'workspace-config/v1';

const DEFAULT_DEPLOYMENT_RUNTIMES: DeploymentConfig['agentRuntimes'] = {
  fake: { adapter: 'builtin:fake', options: {} },
  dsh: {
    adapter: 'builtin:dsh',
    options: {
      home: '',
      workerProfile: 'workflow-worker',
    },
  },
  codex: {
    adapter: 'builtin:codex',
    options: {},
  },
};

const DEFAULT_DEPLOYMENT_PROFILES: DeploymentConfig['agentProfiles'] = {
  default: { runtime: 'fake', options: {} },
  'product-writer': { runtime: 'fake', options: { model: 'fake-product-writer' } },
  engineering: { runtime: 'fake', options: { model: 'fake-engineering' } },
  'dsh-default': { runtime: 'dsh', options: {} },
  'codex-default': { runtime: 'codex', options: {} },
};

const DEFAULT_WORKSPACE_PATH_KEYS = {
  workflows: 'workflows',
  agents: 'agents',
  blueprints: 'blueprints',
  skills: 'skills',
  mcpServers: 'mcp-servers',
  projects: 'projects',
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Deployment-level configuration (`<app-data>/config.yaml`, app-config/v2)
// ---------------------------------------------------------------------------

export function defaultDeploymentConfig(_appDataDir?: string): DeploymentConfig {
  const dshHome = process.env.DSH_HOME ?? '';
  return appConfigSchema.parse({
    server: { host: '127.0.0.1', port: 8787 },
    agentRuntimes: {
      ...DEFAULT_DEPLOYMENT_RUNTIMES,
      dsh: {
        adapter: 'builtin:dsh',
        options: { home: dshHome, workerProfile: 'workflow-worker' },
      },
    },
    agentProfiles: DEFAULT_DEPLOYMENT_PROFILES,
    ai: {},
  });
}

function applyEnvOverrides<T extends { server: { host: string; port: number } }>(config: T): T {
  const host = process.env.BROOK_HOST?.trim();
  if (host) config.server.host = host;
  const portRaw = process.env.BROOK_PORT?.trim();
  if (portRaw) {
    const port = Number(portRaw);
    if (Number.isInteger(port) && port > 0 && port <= 65535) config.server.port = port;
  }
  return config;
}

function deploymentValidationError(err: unknown, file: string): Error {
  const issues = (err as { issues?: Array<{ path: Array<string | number>; message: string }> }).issues;
  if (Array.isArray(issues) && issues.length > 0) {
    const keys = [...new Set(issues.map((issue) => String(issue.path[0] ?? '')))].filter(Boolean);
    const message = `deployment config.yaml (${file}) must not declare ${keys.join(', ') || 'unknown keys'}; move workspace-scoped sections (context / environment / assistant / ai.concurrency / paths) to workspaces/<workspaceId>/config.yaml`;
    return new Error(message);
  }
  return err instanceof Error ? err : new Error(String(err));
}

export async function loadDeploymentConfig(appDataDir: string): Promise<DeploymentConfig> {
  await ensureDir(appDataDir);
  const configPath = path.join(appDataDir, 'config.yaml');
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    const created = applyEnvOverrides(defaultDeploymentConfig(appDataDir));
    await atomicWrite(configPath, toYaml(created));
    await fs.chmod(configPath, 0o600).catch(() => undefined);
    return created;
  }
  let fileObject: unknown;
  try {
    fileObject = YAML.parse(raw) ?? {};
  } catch (err) {
    throw new Error(`deployment config.yaml is not valid YAML: ${(err as Error).message}`);
  }
  if (!isRecord(fileObject)) throw new Error('deployment config.yaml must contain an object');
  if (fileObject.schema && fileObject.schema !== DEPLOYMENT_CONFIG_SCHEMA) {
    throw new Error(
      `deployment config.yaml has schema ${String(fileObject.schema)}; expected ${DEPLOYMENT_CONFIG_SCHEMA}`,
    );
  }
  try {
    const parsed = appConfigSchema.parse(fileObject);
    return applyEnvOverrides(parsed);
  } catch (err) {
    throw deploymentValidationError(err, configPath);
  }
}

export async function writeDeploymentConfig(
  appDataDir: string,
  config: DeploymentConfig,
): Promise<void> {
  await ensureDir(appDataDir);
  const configPath = path.join(appDataDir, 'config.yaml');
  const parsed = appConfigSchema.parse(config);
  // Omit an empty `ai` section so the deployment file only carries what is set.
  const { ai, ...rest } = parsed;
  const output = ai && Object.keys(ai).length > 0 ? { ...rest, ai } : rest;
  await atomicWrite(configPath, toYaml(output));
  await fs.chmod(configPath, 0o600).catch(() => undefined);
}

/** Patch only the given sections of the deployment `config.yaml`, keeping the rest. */
export async function patchDeploymentConfig(
  appDataDir: string,
  patch: (raw: Record<string, unknown>) => void,
): Promise<void> {
  await ensureDir(appDataDir);
  const configPath = path.join(appDataDir, 'config.yaml');
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = YAML.parse(await fs.readFile(configPath, 'utf8')) ?? {};
    if (!isRecord(parsed)) throw new Error('config.yaml must contain an object');
    raw = parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    raw = defaultDeploymentConfig(appDataDir) as unknown as Record<string, unknown>;
  }
  raw.schema = DEPLOYMENT_CONFIG_SCHEMA;
  patch(raw);
  try {
    appConfigSchema.parse(raw);
  } catch (err) {
    throw deploymentValidationError(err, configPath);
  }
  await atomicWrite(configPath, toYaml(raw));
  await fs.chmod(configPath, 0o600).catch(() => undefined);
}

/** Persist only the deployment-level agent profiles. */
export async function saveDeploymentAgentProfiles(
  appDataDir: string,
  profiles: DeploymentConfig['agentProfiles'],
): Promise<void> {
  await patchDeploymentConfig(appDataDir, (raw) => {
    raw.agentProfiles = profiles;
  });
}

// ---------------------------------------------------------------------------
// Workspace-level configuration (`workspaces/<id>/config.yaml`)
// ---------------------------------------------------------------------------

export function defaultWorkspaceConfig(_workspaceId?: string): WorkspaceConfig {
  return workspaceConfigSchema.parse({
    context: { prompt: '', paths: [] },
    environment: {},
    assistant: { runtime: '', model: '', provider: '', reasoningEffort: '' },
    ai: { concurrency: 1 },
    workflow: { maxLoopCount: DEFAULT_MAX_LOOP_COUNT },
    paths: { ...DEFAULT_WORKSPACE_PATH_KEYS },
  });
}

export async function loadWorkspaceConfig(workspaceRoot: string): Promise<WorkspaceConfig> {
  const configPath = path.join(workspaceRoot, 'config.yaml');
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return defaultWorkspaceConfig();
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(raw) ?? {};
  } catch (err) {
    throw new Error(`workspace config.yaml is not valid YAML (${configPath}): ${(err as Error).message}`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`workspace config.yaml must contain an object: ${configPath}`);
  }
  const result = workspaceConfigSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(
      `workspace config.yaml is invalid (${configPath}): ${
        issue ? `${issue.path.join('.') || 'file'}: ${issue.message}` : 'invalid file'
      }`,
    );
  }
  return result.data;
}

export async function writeWorkspaceConfig(
  workspaceRoot: string,
  config: WorkspaceConfig,
): Promise<void> {
  await ensureDir(workspaceRoot);
  const configPath = path.join(workspaceRoot, 'config.yaml');
  await atomicWrite(configPath, toYaml(workspaceConfigSchema.parse(config)));
  await fs.chmod(configPath, 0o600).catch(() => undefined);
}

/**
 * Patch a workspace-scoped section of `<workspaceRoot>/config.yaml`.
 *
 * When the directory still holds a legacy `app-config/v1` file (single-dir
 * embedding used by tests and library callers) the section is patched in place
 * with the legacy schema, so the old file layout keeps working unchanged.
 */
async function patchWorkspaceConfigFile(
  workspaceRoot: string,
  patch: (raw: Record<string, unknown>) => void,
): Promise<void> {
  await ensureDir(workspaceRoot);
  const configPath = path.join(workspaceRoot, 'config.yaml');
  let raw: Record<string, unknown> = {};
  let legacy = false;
  try {
    const parsed: unknown = YAML.parse(await fs.readFile(configPath, 'utf8')) ?? {};
    if (!isRecord(parsed)) throw new Error('config.yaml must contain an object');
    raw = parsed;
    legacy = raw.schema === 'app-config/v1';
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (legacy) {
    patch(raw);
    legacyAppConfigSchema.parse(raw);
  } else {
    raw.schema = WORKSPACE_CONFIG_SCHEMA;
    patch(raw);
    workspaceConfigSchema.parse(raw);
  }
  await atomicWrite(configPath, toYaml(raw));
  await fs.chmod(configPath, 0o600).catch(() => undefined);
}

export async function saveWorkspaceContext(
  workspaceRoot: string,
  context: WorkspaceConfig['context'],
): Promise<void> {
  await patchWorkspaceConfigFile(workspaceRoot, (raw) => {
    raw.context = context;
  });
}

export async function saveWorkspaceEnvironment(
  workspaceRoot: string,
  environment: WorkspaceConfig['environment'],
): Promise<void> {
  await patchWorkspaceConfigFile(workspaceRoot, (raw) => {
    raw.environment = environment;
  });
}

export async function saveWorkspaceAssistant(
  workspaceRoot: string,
  assistant: WorkspaceConfig['assistant'],
): Promise<void> {
  await patchWorkspaceConfigFile(workspaceRoot, (raw) => {
    raw.assistant = assistant;
  });
}

export async function saveWorkspaceAiConcurrency(
  workspaceRoot: string,
  concurrency: number,
): Promise<void> {
  await patchWorkspaceConfigFile(workspaceRoot, (raw) => {
    raw.ai = { ...(isRecord(raw.ai) ? raw.ai : {}), concurrency };
  });
}

export async function saveWorkspaceRuntimeOverrides(
  workspaceRoot: string,
  overrides: NonNullable<WorkspaceConfig['agentRuntimes']>,
): Promise<void> {
  await patchWorkspaceConfigFile(workspaceRoot, (raw) => {
    raw.agentRuntimes = overrides;
  });
}

// ---------------------------------------------------------------------------
// Effective runtime configuration: deployment base + workspace overrides
// ---------------------------------------------------------------------------

export interface MergeArgs {
  appDataDir: string;
  workspaceId: string;
  workspaceRoot: string;
  deployment: DeploymentConfig;
  workspace: WorkspaceConfig;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

function mergeRuntimeOptions(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (key === 'env' && isRecord(value)) {
      out.env = { ...(isRecord(base.env) ? base.env : {}), ...value };
    } else if (key === 'providerRoutes' && isRecord(value)) {
      out.providerRoutes = { ...(isRecord(base.providerRoutes) ? base.providerRoutes : {}), ...value };
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Keys present in `override` that differ from the deployment base options. */
export function diffRuntimeOverrides(
  base: Record<string, AgentRuntimeConfig>,
  effective: Record<string, AgentRuntimeConfig>,
  workspaceRoot?: string,
): Record<string, WorkspaceRuntimeOverride> {
  const out: Record<string, WorkspaceRuntimeOverride> = {};
  for (const [id, runtime] of Object.entries(effective)) {
    const baseOptions = base[id]?.options ?? {};
    const options: Record<string, unknown> = {};
    const effectiveOptions = isRecord(runtime.options) ? runtime.options : {};
    for (const [key, value] of Object.entries(effectiveOptions)) {
      if (
        key === 'profileHome' &&
        workspaceRoot &&
        typeof value === 'string' &&
        path.resolve(value) === path.resolve(workspaceRoot, 'dsh-home')
      ) {
        // Derived default: not a workspace override.
        continue;
      }
      if (key === 'env' && isRecord(value)) {
        const baseEnv = isRecord(baseOptions.env) ? baseOptions.env : {};
        const diff: Record<string, unknown> = {};
        for (const [envKey, envValue] of Object.entries(value)) {
          if (JSON.stringify(baseEnv[envKey]) !== JSON.stringify(envValue)) diff[envKey] = envValue;
        }
        if (Object.keys(diff).length > 0) options.env = diff;
      } else if (key === 'providerRoutes' && isRecord(value)) {
        const baseRoutes = isRecord(baseOptions.providerRoutes) ? baseOptions.providerRoutes : {};
        const diff: Record<string, unknown> = {};
        for (const [routeKey, routeValue] of Object.entries(value)) {
          if (JSON.stringify(baseRoutes[routeKey]) !== JSON.stringify(routeValue)) {
            diff[routeKey] = routeValue;
          }
        }
        if (Object.keys(diff).length > 0) options.providerRoutes = diff;
      } else if (JSON.stringify(baseOptions[key]) !== JSON.stringify(value)) {
        options[key] = value;
      }
    }
    if (Object.keys(options).length > 0) out[id] = { options };
  }
  return out;
}

function resolveWorkspacePathSetting(
  workspaceRoot: string,
  key: string,
  value: string | undefined,
  fallbackDir: string,
): string {
  const root = path.resolve(workspaceRoot);
  if (!value || value.trim().length === 0) return path.join(root, fallbackDir);
  const candidate = path.isAbsolute(value) ? path.resolve(value) : path.resolve(root, value);
  const rel = path.relative(root, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw badRequest(
      `workspace paths.${key} must stay inside the workspace directory: ${value}`,
    );
  }
  return candidate;
}

export function mergeWorkspaceRuntimeConfig(args: MergeArgs): RuntimeConfig {
  const { appDataDir, workspaceId, workspaceRoot, deployment, workspace } = args;
  const log = args.log;

  const overrides = workspace.agentRuntimes ?? {};
  for (const id of Object.keys(overrides)) {
    if (!(id in deployment.agentRuntimes)) {
      throw badRequest(
        `workspace ${workspaceId} overrides an unknown agent runtime: ${id}`,
      );
    }
  }

  const agentRuntimes: Record<string, AgentRuntimeConfig> = {};
  for (const [id, runtime] of Object.entries(deployment.agentRuntimes)) {
    const override = overrides[id];
    const overrideOptions = override?.options ?? {};
    if ('home' in overrideOptions) {
      throw badRequest(
        `workspace ${workspaceId} must not override agentRuntimes.${id}.options.home (deployment-level DSH_HOME)`,
      );
    }
    const options = mergeRuntimeOptions(runtime.options ?? {}, overrideOptions);
    if (id === 'dsh' || runtime.adapter === 'builtin:dsh' || 'profileHome' in overrideOptions) {
      const baseProfileHome = (runtime.options as Record<string, unknown> | undefined)?.profileHome;
      if (typeof baseProfileHome === 'string' && path.resolve(baseProfileHome) === path.resolve(path.join(appDataDir, 'dsh-home'))) {
        log?.('ignoring deployment-level dsh profileHome; using per-workspace profileHome', {
          workspaceId,
        });
      }
      const explicit = overrideOptions.profileHome;
      if (explicit !== undefined) {
        if (typeof explicit !== 'string' || explicit.trim().length === 0) {
          throw badRequest(`workspace ${workspaceId} has an invalid profileHome`);
        }
        const resolved = path.isAbsolute(explicit)
          ? path.resolve(explicit)
          : path.resolve(workspaceRoot, explicit);
        const rel = path.relative(path.resolve(workspaceRoot), resolved);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          throw badRequest(
            `workspace ${workspaceId} profileHome must stay inside its workspace directory`,
          );
        }
        options.profileHome = resolved;
      } else {
        options.profileHome = path.join(path.resolve(workspaceRoot), 'dsh-home');
      }
    }
    agentRuntimes[id] = { adapter: runtime.adapter, options };
  }

  const paths = {
    workflows: resolveWorkspacePathSetting(workspaceRoot, 'workflows', workspace.paths.workflows, 'workflows'),
    agents: resolveWorkspacePathSetting(workspaceRoot, 'agents', workspace.paths.agents, 'agents'),
    blueprints: resolveWorkspacePathSetting(workspaceRoot, 'blueprints', workspace.paths.blueprints, 'blueprints'),
    skills: resolveWorkspacePathSetting(workspaceRoot, 'skills', workspace.paths.skills, 'skills'),
    mcpServers: resolveWorkspacePathSetting(workspaceRoot, 'mcpServers', workspace.paths.mcpServers, 'mcp-servers'),
    projects: resolveWorkspacePathSetting(workspaceRoot, 'projects', workspace.paths.projects, 'projects'),
    triggers: resolveWorkspacePathSetting(workspaceRoot, 'triggers', workspace.paths.triggers, 'triggers'),
  };

  return applyEnvOverrides({
    schema: 'app-config/v2',
    server: deployment.server,
    agentRuntimes,
    agentProfiles: deployment.agentProfiles,
    environment: workspace.environment,
    context: workspace.context,
    assistant: workspace.assistant,
    ai: {
      concurrency: workspace.ai.concurrency,
      ...(deployment.ai.maxConcurrency !== undefined
        ? { maxConcurrency: deployment.ai.maxConcurrency }
        : {}),
    },
    workflow: { maxLoopCount: workspace.workflow.maxLoopCount },
    paths,
    workspaceId,
    workspaceRoot: path.resolve(workspaceRoot),
    appDataDir: path.resolve(appDataDir),
    ...(workspace.notifications !== undefined
      ? { notifications: workspace.notifications }
      : {}),
  });
}

// ---------------------------------------------------------------------------
// Legacy single-directory configuration (kept for embedding and existing tests)
// ---------------------------------------------------------------------------

export function defaultAppConfig(appDataDir: string): AppConfig {
  const dshHome = process.env.DSH_HOME ?? '';
  const resolved = path.resolve(appDataDir);
  return {
    schema: 'app-config/v1',
    server: { host: '127.0.0.1', port: 8787 },
    agentRuntimes: {
      fake: { adapter: 'builtin:fake', options: {} },
      dsh: {
        adapter: 'builtin:dsh',
        options: {
          home: dshHome,
          profileHome: path.join(resolved, 'dsh-home'),
          workerProfile: 'workflow-worker',
        },
      },
      codex: { adapter: 'builtin:codex', options: {} },
    },
    agentProfiles: {
      default: { runtime: 'fake', options: {} },
      'product-writer': { runtime: 'fake', options: { model: 'fake-product-writer' } },
      engineering: { runtime: 'fake', options: { model: 'fake-engineering' } },
      'dsh-default': { runtime: 'dsh', options: {} },
      'codex-default': { runtime: 'codex', options: {} },
    },
    environment: {},
    context: { prompt: '', paths: [] },
    assistant: { runtime: '', model: '', provider: '', reasoningEffort: '' },
    ai: { concurrency: 1 },
    workflow: { maxLoopCount: DEFAULT_MAX_LOOP_COUNT },
    notifications: defaultNotificationsConfig(),
    paths: {
      workflows: path.join(resolved, 'workflows'),
      agents: path.join(resolved, 'agents'),
      blueprints: path.join(resolved, 'blueprints'),
      skills: path.join(resolved, 'skills'),
      mcpServers: path.join(resolved, 'mcp-servers'),
      projects: path.join(resolved, 'projects'),
      triggers: path.join(resolved, 'triggers'),
    },
    workspaceId: 'ws_default',
    workspaceRoot: resolved,
    appDataDir: resolved,
  };
}

function resolvePath(appDataDir: string, p: string | undefined, fallback: string): string {
  const value = p && p.length > 0 ? p : fallback;
  return path.isAbsolute(value) ? value : path.resolve(appDataDir, value);
}

/**
 * Move the two old default library directories and rewrite their path keys.
 * Custom directories are left where they are; only the config keys are renamed.
 */
async function migrateLegacyPathKeys(
  appDataDir: string,
  raw: Record<string, unknown>,
): Promise<boolean> {
  if (!isRecord(raw.paths)) return false;
  const paths = raw.paths;
  let changed = false;

  const pairs = [
    { legacy: 'templates', current: 'workflows', legacyDir: 'templates', currentDir: 'workflows' },
    { legacy: 'nodeCards', current: 'agents', legacyDir: 'node-cards', currentDir: 'agents' },
    { legacy: 'nodes', current: 'agents', legacyDir: 'nodes', currentDir: 'agents' },
  ] as const;

  for (const pair of pairs) {
    if (!(pair.legacy in paths)) continue;
    const legacyValue = paths[pair.legacy];
    if (paths[pair.current] === undefined && typeof legacyValue === 'string' && legacyValue.length > 0) {
      const legacyAbsolute = path.isAbsolute(legacyValue)
        ? path.normalize(legacyValue)
        : path.resolve(appDataDir, legacyValue);
      const legacyDefault = path.join(appDataDir, pair.legacyDir);
      const currentDefault = path.join(appDataDir, pair.currentDir);
      if (legacyAbsolute === path.normalize(legacyDefault)) {
        const oldExists = await fs.access(legacyDefault).then(() => true).catch(() => false);
        const newExists = await fs.access(currentDefault).then(() => true).catch(() => false);
        let useCurrent = false;
        if (oldExists && !newExists) {
          await fs.rename(legacyDefault, currentDefault);
          useCurrent = true;
        } else if (!oldExists && newExists) {
          useCurrent = true;
        } else if (!oldExists && !newExists) {
          useCurrent = true;
        }
        // When both directories exist, keep the configured old one rather than
        // silently switching to a possibly unrelated directory.
        paths[pair.current] = useCurrent ? currentDefault : legacyAbsolute;
      } else {
        paths[pair.current] = legacyValue;
      }
    }
    delete paths[pair.legacy];
    changed = true;
  }

  return changed;
}

/**
 * Move environment values out of legacy locations into top-level
 * `environment`, and move writable roots into `context.paths`. Accepts the
 * old top-level `env`, legacy `context.env`, and both the `nodeWritableRoots`
 * and `agentWritableRoots` spellings.
 */
function migrateLegacyContext(raw: Record<string, unknown>): boolean {
  if (!isRecord(raw.context)) raw.context = {};
  const context = raw.context as Record<string, unknown>;
  let changed = false;
  if (context.env !== undefined) {
    if (raw.environment === undefined) raw.environment = context.env;
    delete context.env;
    changed = true;
  }
  if (raw.env !== undefined) {
    if (raw.environment === undefined) raw.environment = raw.env;
    delete raw.env;
    changed = true;
  }
  const legacyRoots = raw.nodeWritableRoots ?? raw.agentWritableRoots;
  if (legacyRoots !== undefined) {
    if (context.paths === undefined && Array.isArray(legacyRoots)) {
      context.paths = legacyRoots.map((entry) => {
        const record = isRecord(entry) ? entry : {};
        return {
          path: typeof record.path === 'string' ? record.path : '',
          desc: typeof record.desc === 'string' ? record.desc : '',
          access: 'write',
        };
      });
    }
    delete raw.nodeWritableRoots;
    delete raw.agentWritableRoots;
    changed = true;
  }
  return changed;
}

/**
 * Load the effective runtime configuration for an app-data directory.
 *
 * - Legacy single-directory layout (`app-config/v1` at the root, or no
 *   config.yaml yet): behaves like Brook before workspaces existed and uses the
 *   directory itself as the workspace root.
 * - Workspace layout (`app-config/v2`): merges the deployment config with the
 *   current workspace's `config.yaml`.
 */
export async function loadAppConfig(appDataDir: string): Promise<AppConfig> {
  await ensureDir(appDataDir);
  const configPath = path.join(appDataDir, 'config.yaml');
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    // Legacy single-directory layout: write an `app-config/v1` file so the
    // embedding stays compatible with pre-workspace app-data directories.
    await atomicWrite(configPath, toYaml(legacyDefaults(appDataDir)));
    return applyEnvOverrides(defaultAppConfig(appDataDir));
  }
  let fileObject: unknown = YAML.parse(raw) ?? {};
  if (isRecord(fileObject) && fileObject.schema === DEPLOYMENT_CONFIG_SCHEMA) {
    const deployment = await loadDeploymentConfig(appDataDir);
    const registry = await WorkspaceRegistry.load(appDataDir);
    const workspaceId = registry.currentId();
    const layout = workspacePaths(appDataDir, workspaceId);
    const workspace = await loadWorkspaceConfig(layout.root);
    return mergeWorkspaceRuntimeConfig({
      appDataDir,
      workspaceId,
      workspaceRoot: layout.root,
      deployment,
      workspace,
    });
  }
  let migrated = false;
  if (isRecord(fileObject)) {
    const pathsChanged = await migrateLegacyPathKeys(appDataDir, fileObject);
    const contextChanged = migrateLegacyContext(fileObject);
    migrated = pathsChanged || contextChanged;
    if (migrated) {
      await atomicWrite(configPath, toYaml(fileObject));
    }
  } else {
    fileObject = {};
  }
  const parsed = legacyAppConfigSchema.parse(fileObject);
  const config = applyEnvOverrides(defaultAppConfig(appDataDir));
  config.schema = parsed.schema === 'app-config/v1' ? 'app-config/v1' : 'app-config/v2';
  if (parsed.agentRuntimes && Object.keys(parsed.agentRuntimes).length > 0) {
    config.agentRuntimes = parsed.agentRuntimes;
    // Preserve the legacy default profileHome placement when the runtime has none.
    const dsh = config.agentRuntimes.dsh;
    if (dsh) {
      const options = isRecord(dsh.options) ? dsh.options : {};
      if (options.profileHome === undefined) {
        config.agentRuntimes.dsh = {
          ...dsh,
          options: { ...options, profileHome: path.join(path.resolve(appDataDir), 'dsh-home') },
        };
      }
    }
  }
  if (parsed.agentProfiles && Object.keys(parsed.agentProfiles).length > 0) {
    config.agentProfiles = parsed.agentProfiles;
  }
  config.server = parsed.server;
  config.environment = parsed.environment;
  config.context = parsed.context;
  config.assistant = parsed.assistant;
  config.ai = parsed.ai;
  config.paths.workflows = resolvePath(appDataDir, parsed.paths.workflows, path.join(appDataDir, 'workflows'));
  config.paths.agents = resolvePath(appDataDir, parsed.paths.agents, path.join(appDataDir, 'agents'));
  config.paths.blueprints = resolvePath(
    appDataDir,
    parsed.paths.blueprints,
    path.join(appDataDir, 'blueprints'),
  );
  config.paths.skills = resolvePath(appDataDir, parsed.paths.skills, path.join(appDataDir, 'skills'));
  config.paths.mcpServers = resolvePath(
    appDataDir,
    parsed.paths.mcpServers,
    path.join(appDataDir, 'mcp-servers'),
  );
  config.paths.projects = resolvePath(appDataDir, parsed.paths.projects, path.join(appDataDir, 'projects'));
  if (parsed.notifications !== undefined) {
    config.notifications = parsed.notifications;
  }
  return applyEnvOverrides(config);
}

export async function writeConfig(config: AppConfig, appDataDir: string): Promise<void> {
  await ensureDir(appDataDir);
  await atomicWrite(path.join(appDataDir, 'config.yaml'), toYaml(config));
}

/**
 * Rewrite single sections of a legacy single-directory config.yaml while
 * preserving the rest of the file. The file can contain credentials entered in
 * the UI, so keep it owner-readable.
 */
async function patchLegacyConfigFile(
  appDataDir: string,
  patch: (raw: Record<string, unknown>) => void,
): Promise<void> {
  await ensureDir(appDataDir);
  const configPath = path.join(appDataDir, 'config.yaml');
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = YAML.parse(await fs.readFile(configPath, 'utf8')) ?? {};
    if (!isRecord(parsed)) throw new Error('config.yaml must contain an object');
    raw = parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    raw = legacyDefaults(appDataDir);
  }
  raw.schema = 'app-config/v1';
  patch(raw);
  legacyAppConfigSchema.parse(raw);
  await atomicWrite(configPath, toYaml(raw));
  await fs.chmod(configPath, 0o600).catch(() => undefined);
}

function legacyDefaults(appDataDir: string): Record<string, unknown> {
  const resolved = path.resolve(appDataDir);
  return {
    schema: 'app-config/v1',
    server: { host: '127.0.0.1', port: 8787 },
    agentRuntimes: {
      fake: { adapter: 'builtin:fake', options: {} },
      dsh: {
        adapter: 'builtin:dsh',
        options: { home: process.env.DSH_HOME ?? '', profileHome: path.join(resolved, 'dsh-home'), workerProfile: 'workflow-worker' },
      },
      codex: { adapter: 'builtin:codex', options: {} },
    },
    agentProfiles: {
      default: { runtime: 'fake', options: {} },
    },
    environment: {},
    context: { prompt: '', paths: [] },
    assistant: { runtime: '', model: '', provider: '', reasoningEffort: '' },
    ai: { concurrency: 1 },
    paths: {
      workflows: path.join(resolved, 'workflows'),
      agents: path.join(resolved, 'agents'),
      blueprints: path.join(resolved, 'blueprints'),
      skills: path.join(resolved, 'skills'),
      mcpServers: path.join(resolved, 'mcp-servers'),
      projects: path.join(resolved, 'projects'),
      triggers: path.join(resolved, 'triggers'),
    },
  };
}

/** Persist only the agent runtime/profile sections (legacy single-directory layout). */
export async function saveAgentSettings(
  appDataDir: string,
  agentRuntimes: AppConfig['agentRuntimes'],
  agentProfiles: AppConfig['agentProfiles'],
): Promise<void> {
  await patchLegacyConfigFile(appDataDir, (raw) => {
    raw.agentRuntimes = agentRuntimes;
    raw.agentProfiles = agentProfiles;
  });
}

/** Persist only the shared environment block (legacy single-directory layout). */
export async function saveEnvironmentSettings(
  appDataDir: string,
  environment: AppConfig['environment'],
): Promise<void> {
  await patchLegacyConfigFile(appDataDir, (raw) => {
    raw.environment = environment;
  });
}

/** Persist only the shared Context block (legacy single-directory layout). */
export async function saveContextSettings(
  appDataDir: string,
  context: AppConfig['context'],
): Promise<void> {
  await patchLegacyConfigFile(appDataDir, (raw) => {
    raw.context = context;
  });
}

/** Persist only the Assistant conversation defaults (legacy single-directory layout). */
export async function saveAssistantSettings(
  appDataDir: string,
  assistant: AppConfig['assistant'],
): Promise<void> {
  await patchLegacyConfigFile(appDataDir, (raw) => {
    raw.assistant = assistant;
  });
}

/** Persist only the global AI attempt limit (legacy single-directory layout). */
export async function saveAiSettings(
  appDataDir: string,
  ai: AppConfig['ai'],
): Promise<void> {
  await patchLegacyConfigFile(appDataDir, (raw) => {
    raw.ai = ai;
  });
}

/**
 * Persist only the workspace's `notifications` section. Credentials live in
 * `channel.credentials` inside that section (never in `environment`).
 */
export async function saveWorkspaceNotifications(
  workspaceRoot: string,
  notifications: NotificationsConfig,
): Promise<void> {
  await patchWorkspaceConfigFile(workspaceRoot, (raw) => {
    raw.notifications = notifications;
  });
}
