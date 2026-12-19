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
    env: {},
    ai: { concurrency: 1 },
    paths: {
      templates: path.join(appDataDir, 'templates'),
      nodeCards: path.join(appDataDir, 'node-cards'),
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
  const parsed = applyEnvOverrides(appConfigSchema.parse(YAML.parse(raw) ?? {}));
  parsed.paths.templates = resolvePath(appDataDir, parsed.paths.templates, path.join(appDataDir, 'templates'));
  parsed.paths.nodeCards = resolvePath(appDataDir, parsed.paths.nodeCards, path.join(appDataDir, 'node-cards'));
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
  env?: AppConfig['env'],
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
  if (env !== undefined) raw.env = env;
  appConfigSchema.parse(raw);
  await atomicWrite(configPath, toYaml(raw));
  await fs.chmod(configPath, 0o600).catch(() => undefined);
}
