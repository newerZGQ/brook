import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { appConfigSchema, type AppConfig } from '@brook/contracts';
import { atomicWrite, ensureDir, toYaml } from './fs.js';

export function defaultAppConfig(appDataDir: string): AppConfig {
  const dshHome = process.env.DSH_HOME ?? '';
  return appConfigSchema.parse({
    server: { host: '127.0.0.1', port: 8787 },
    agentRuntimes: {
      fake: { adapter: 'builtin:fake', options: {} },
      dsh: {
        adapter: 'builtin:dsh',
        options: {
          home: dshHome,
          profileHome: path.join(appDataDir, 'dsh-home'),
          workerProfile: 'workflow-worker',
        },
      },
      codex: {
        adapter: 'builtin:codex',
        options: {},
      },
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
    paths: {
      workflows: path.join(appDataDir, 'workflows'),
      agents: path.join(appDataDir, 'agents'),
      blueprints: path.join(appDataDir, 'blueprints'),
      skills: path.join(appDataDir, 'skills'),
      mcpServers: path.join(appDataDir, 'mcp-servers'),
      projects: path.join(appDataDir, 'projects'),
    },
  });
}

function resolvePath(appDataDir: string, p: string | undefined, fallback: string): string {
  const value = p && p.length > 0 ? p : fallback;
  return path.isAbsolute(value) ? value : path.resolve(appDataDir, value);
}

function applyEnvOverrides(config: AppConfig): AppConfig {
  const host = process.env.BROOK_HOST?.trim();
  if (host) config.server.host = host;
  const portRaw = process.env.BROOK_PORT?.trim();
  if (portRaw) {
    const port = Number(portRaw);
    if (Number.isInteger(port) && port > 0 && port <= 65535) config.server.port = port;
  }
  return config;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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

export async function loadAppConfig(appDataDir: string): Promise<AppConfig> {
  await ensureDir(appDataDir);
  const configPath = path.join(appDataDir, 'config.yaml');
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    const created = applyEnvOverrides(defaultAppConfig(appDataDir));
    await atomicWrite(configPath, toYaml(created));
    return created;
  }
  let fileObject = YAML.parse(raw) ?? {};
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
  const parsed = applyEnvOverrides(appConfigSchema.parse(fileObject));
  parsed.paths.workflows = resolvePath(appDataDir, parsed.paths.workflows, path.join(appDataDir, 'workflows'));
  parsed.paths.agents = resolvePath(appDataDir, parsed.paths.agents, path.join(appDataDir, 'agents'));
  parsed.paths.blueprints = resolvePath(
    appDataDir,
    parsed.paths.blueprints,
    path.join(appDataDir, 'blueprints'),
  );
  parsed.paths.skills = resolvePath(appDataDir, parsed.paths.skills, path.join(appDataDir, 'skills'));
  parsed.paths.mcpServers = resolvePath(
    appDataDir,
    parsed.paths.mcpServers,
    path.join(appDataDir, 'mcp-servers'),
  );
  parsed.paths.projects = resolvePath(appDataDir, parsed.paths.projects, path.join(appDataDir, 'projects'));
  return parsed;
}

export async function writeConfig(config: AppConfig, appDataDir: string): Promise<void> {
  await ensureDir(appDataDir);
  await atomicWrite(path.join(appDataDir, 'config.yaml'), toYaml(config));
}


/**
 * Persist only the agent runtime/profile sections while preserving the rest of
 * config.yaml (including deployment-only paths and unknown fields). The file
 * can contain credentials entered in the UI, so keep it owner-readable.
 */
export async function saveAgentSettings(
  appDataDir: string,
  agentRuntimes: AppConfig['agentRuntimes'],
  agentProfiles: AppConfig['agentProfiles'],
): Promise<void> {
  await ensureDir(appDataDir);
  const configPath = path.join(appDataDir, 'config.yaml');
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = YAML.parse(await fs.readFile(configPath, 'utf8')) ?? {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('config.yaml must contain an object');
    }
    raw = parsed as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    raw = defaultAppConfig(appDataDir) as unknown as Record<string, unknown>;
  }
  raw.schema = 'app-config/v1';
  raw.agentRuntimes = agentRuntimes;
  raw.agentProfiles = agentProfiles;
  appConfigSchema.parse(raw);
  await atomicWrite(configPath, toYaml(raw));
  await fs.chmod(configPath, 0o600).catch(() => undefined);
}

/** Persist only the shared environment block while preserving other config fields. */
export async function saveEnvironmentSettings(
  appDataDir: string,
  environment: AppConfig['environment'],
): Promise<void> {
  await ensureDir(appDataDir);
  const configPath = path.join(appDataDir, 'config.yaml');
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = YAML.parse(await fs.readFile(configPath, 'utf8')) ?? {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('config.yaml must contain an object');
    }
    raw = parsed as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    raw = defaultAppConfig(appDataDir) as unknown as Record<string, unknown>;
  }
  raw.schema = 'app-config/v1';
  raw.environment = environment;
  appConfigSchema.parse(raw);
  await atomicWrite(configPath, toYaml(raw));
  await fs.chmod(configPath, 0o600).catch(() => undefined);
}

/** Persist only the shared Context block while preserving other config fields. */
export async function saveContextSettings(
  appDataDir: string,
  context: AppConfig['context'],
): Promise<void> {
  await ensureDir(appDataDir);
  const configPath = path.join(appDataDir, 'config.yaml');
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = YAML.parse(await fs.readFile(configPath, 'utf8')) ?? {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('config.yaml must contain an object');
    }
    raw = parsed as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    raw = defaultAppConfig(appDataDir) as unknown as Record<string, unknown>;
  }
  raw.schema = 'app-config/v1';
  raw.context = context;
  appConfigSchema.parse(raw);
  await atomicWrite(configPath, toYaml(raw));
  await fs.chmod(configPath, 0o600).catch(() => undefined);
}

/** Persist only the Assistant conversation defaults while preserving other config fields. */
export async function saveAssistantSettings(
  appDataDir: string,
  assistant: AppConfig['assistant'],
): Promise<void> {
  await ensureDir(appDataDir);
  const configPath = path.join(appDataDir, 'config.yaml');
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = YAML.parse(await fs.readFile(configPath, 'utf8')) ?? {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('config.yaml must contain an object');
    }
    raw = parsed as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    raw = defaultAppConfig(appDataDir) as unknown as Record<string, unknown>;
  }
  raw.schema = 'app-config/v1';
  raw.assistant = assistant;
  appConfigSchema.parse(raw);
  await atomicWrite(configPath, toYaml(raw));
  await fs.chmod(configPath, 0o600).catch(() => undefined);
}
