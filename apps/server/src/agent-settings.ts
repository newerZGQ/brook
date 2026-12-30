import { existsSync, lstatSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ENV_SECRET_MASK,
  type AgentApiKeySource,
  type AgentSettings,
  type AgentSettingsUpdate,
  type AppConfig,
  type NodeWritableRoot,
} from '@brook/contracts';
import { AppError, type ProductService } from '@brook/core';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isSecretKey(key: string): boolean {
  return /(api[_-]?key|token|secret|password)/i.test(key);
}

function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSecretKey(key)) continue;
    out[key] = redactSecrets(item);
  }
  return out;
}

export function resolveDshCredentialsFile(options: Record<string, unknown>): string | undefined {
  if (nonEmptyString(options.credentialsPath)) {
    const candidate = path.resolve(options.credentialsPath);
    return existsSync(candidate) ? candidate : undefined;
  }
  const home = nonEmptyString(options.home)
    ? options.home
    : nonEmptyString(process.env.DSH_HOME)
      ? process.env.DSH_HOME
      : path.join(os.homedir(), '.dsh');
  const profileHome = nonEmptyString(options.profileHome) ? options.profileHome : home;
  if (profileHome !== home) {
    const shared = path.join(home, '.credentials.yaml');
    if (existsSync(shared)) return shared;
  }
  return undefined;
}

function apiKeyStatus(
  adapter: string,
  options: Record<string, unknown>,
): { configured: boolean; source: AgentApiKeySource | null } {
  if (adapter === 'builtin:codex') {
    if (nonEmptyString(options.apiKey)) return { configured: true, source: 'config' };
    const env = isRecord(options.env) ? options.env : {};
    if (nonEmptyString(env.CODEX_API_KEY) || nonEmptyString(env.OPENAI_API_KEY)) {
      return { configured: true, source: 'config' };
    }
    if (nonEmptyString(process.env.CODEX_API_KEY) || nonEmptyString(process.env.OPENAI_API_KEY)) {
      return { configured: true, source: 'environment' };
    }
    return { configured: false, source: null };
  }
  if (adapter === 'builtin:dsh') {
    const env = isRecord(options.env) ? options.env : {};
    if (Object.entries(env).some(([key, value]) => isSecretKey(key) && nonEmptyString(value))) {
      return { configured: true, source: 'config' };
    }
    if (nonEmptyString(process.env.DEEPSEEK_API_KEY)) {
      return { configured: true, source: 'environment' };
    }
    if (resolveDshCredentialsFile(options)) {
      return { configured: true, source: 'credentials-file' };
    }
    return { configured: false, source: null };
  }
  return { configured: false, source: null };
}

/** Whether the settings field's own key value is stored in config.yaml. */
function storedApiKey(adapter: string, options: Record<string, unknown>): boolean {
  if (adapter === 'builtin:codex') return nonEmptyString(options.apiKey);
  if (adapter === 'builtin:dsh') {
    const env = isRecord(options.env) ? options.env : {};
    return nonEmptyString(env.DEEPSEEK_API_KEY);
  }
  return false;
}

function normalizedOptional(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizedWritableDirectory(raw: string, label: string): string | null {
  const candidate = raw.trim();
  if (!candidate) return null;
  if (!path.isAbsolute(candidate)) {
    throw new AppError(
      'bad_request',
      `${label} writable path must be absolute: ${raw}`,
      undefined,
      400,
    );
  }
  let stat;
  try {
    stat = lstatSync(candidate);
  } catch {
    throw new AppError(
      'bad_request',
      `${label} writable path does not exist: ${raw}`,
      undefined,
      400,
    );
  }
  if (stat.isSymbolicLink()) {
    throw new AppError(
      'bad_request',
      `${label} writable path must not be a symlink: ${raw}`,
      undefined,
      400,
    );
  }
  if (!stat.isDirectory()) {
    throw new AppError(
      'bad_request',
      `${label} writable path must be a directory: ${raw}`,
      undefined,
      400,
    );
  }
  return realpathSync(candidate);
}

function normalizeWritableRoots(
  value: string[] | null | undefined,
  label: string,
): string[] | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const roots: string[] = [];
  for (const raw of value) {
    const physical = normalizedWritableDirectory(raw, label);
    if (!physical || roots.includes(physical)) continue;
    roots.push(physical);
  }
  return roots.length > 0 ? roots : null;
}

function normalizeNodeWritableRoots(
  value: NodeWritableRoot[] | null | undefined,
): NodeWritableRoot[] | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const roots: NodeWritableRoot[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const physical = normalizedWritableDirectory(entry.path, 'node');
    if (!physical || seen.has(physical)) continue;
    seen.add(physical);
    roots.push({ path: physical, desc: entry.desc.trim() });
  }
  return roots.length > 0 ? roots : null;
}

function setOrDelete(record: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined) return;
  if (value === null) {
    delete record[key];
    return;
  }
  record[key] = value;
}

function ensureRecord(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const existing = record[key];
  if (isRecord(existing)) return existing;
  const created: Record<string, unknown> = {};
  record[key] = created;
  return created;
}

function maskedEnvironment(env: AppConfig['env'] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    out[key] = isSecretKey(key) && value.length > 0 ? ENV_SECRET_MASK : value;
  }
  return out;
}

export function buildAgentSettings(service: ProductService): AgentSettings {
  const config = service.getConfig();
  return {
    runtimes: Object.entries(config.agentRuntimes).map(([id, runtime]) => {
      const options = isRecord(runtime.options) ? runtime.options : {};
      const status = apiKeyStatus(runtime.adapter, options);
      return {
        id,
        adapter: runtime.adapter,
        options: redactSecrets(options) as Record<string, unknown>,
        apiKeyConfigured: status.configured,
        apiKeySource: status.source,
        apiKeyStored: storedApiKey(runtime.adapter, options),
      };
    }),
    profiles: Object.entries(config.agentProfiles).map(([id, profile]) => ({
      id,
      runtime: profile.runtime,
      options: redactSecrets(profile.options) as Record<string, unknown>,
    })),
    nodeWritableRoots: (config.nodeWritableRoots ?? []).map((root) => ({
      path: root.path,
      desc: root.desc,
    })),
    env: maskedEnvironment(config.env),
  };
}

export async function updateAgentSettings(
  service: ProductService,
  input: AgentSettingsUpdate,
): Promise<AgentSettings> {
  const config = service.getConfig();
  const nextRuntimes: AppConfig['agentRuntimes'] = structuredClone(config.agentRuntimes);
  const nextProfiles: AppConfig['agentProfiles'] = structuredClone(config.agentProfiles);

  for (const update of input.runtimes) {
    const runtime = nextRuntimes[update.id];
    if (!runtime) {
      throw new AppError('bad_request', `agent runtime not found: ${update.id}`, undefined, 400);
    }
    const options = isRecord(runtime.options) ? runtime.options : {};
    runtime.options = options;
    const apiKey = normalizedOptional(update.apiKey);
    const baseUrl = normalizedOptional(update.baseUrl);

    if (runtime.adapter === 'builtin:codex') {
      setOrDelete(options, 'apiKey', apiKey);
      setOrDelete(options, 'baseUrl', baseUrl);
    } else if (runtime.adapter === 'builtin:dsh') {
      const env = ensureRecord(options, 'env');
      setOrDelete(env, 'DEEPSEEK_API_KEY', apiKey);
      if (baseUrl === null) {
        delete env.DEEPSEEK_BASE_URL;
        delete env.DEEPSEEK_API_BASE;
      } else if (baseUrl !== undefined) {
        env.DEEPSEEK_BASE_URL = baseUrl;
        delete env.DEEPSEEK_API_BASE;
      }
      setOrDelete(options, 'home', normalizedOptional(update.home));
      setOrDelete(options, 'profileHome', normalizedOptional(update.profileHome));
      setOrDelete(options, 'workerProfile', normalizedOptional(update.workerProfile));
      setOrDelete(
        options,
        'conversationWritableRoots',
        normalizeWritableRoots(update.conversationWritableRoots, 'conversation'),
      );
    } else if (
      update.apiKey !== undefined ||
      update.baseUrl !== undefined ||
      update.home !== undefined ||
      update.profileHome !== undefined ||
      update.workerProfile !== undefined ||
      update.conversationWritableRoots !== undefined
    ) {
      throw new AppError(
        'bad_request',
        `runtime ${update.id} adapter ${runtime.adapter} has no visual credential editor`,
        undefined,
        400,
      );
    }
  }

  for (const update of input.profiles) {
    if (!nextRuntimes[update.runtime]) {
      throw new AppError('bad_request', `agent runtime not found: ${update.runtime}`, undefined, 400);
    }
    const existing = nextProfiles[update.id];
    const profile = existing ?? {
      runtime: update.runtime,
      options: {},
    };
    profile.runtime = update.runtime;
    const options = isRecord(profile.options) ? profile.options : {};
    profile.options = options;
    for (const [key, value] of Object.entries(update.options)) {
      if (value === null || value === '') delete options[key];
      else if (value !== undefined) options[key] = value;
    }
    nextProfiles[update.id] = profile;
  }

  let nextEnv: AppConfig['env'] = structuredClone(config.env ?? {});
  if (input.env !== undefined) {
    const existing = config.env ?? {};
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.env)) {
      if (value === ENV_SECRET_MASK && isSecretKey(key)) {
        if (!Object.prototype.hasOwnProperty.call(existing, key)) {
          throw new AppError(
            'bad_request',
            `environment variable ${key} is masked; enter a value before saving`,
            undefined,
            400,
          );
        }
        next[key] = existing[key]!;
      } else {
        next[key] = value;
      }
    }
    nextEnv = next;
  }

  let nextNodeWritableRoots: AppConfig['nodeWritableRoots'] | undefined;
  if (input.nodeWritableRoots !== undefined) {
    nextNodeWritableRoots = normalizeNodeWritableRoots(input.nodeWritableRoots) ?? [];
  }

  await service.applyAgentSettings(
    nextRuntimes,
    nextProfiles,
    nextEnv,
    nextNodeWritableRoots,
  );
  return buildAgentSettings(service);
}
