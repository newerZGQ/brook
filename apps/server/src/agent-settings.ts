import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ENV_SECRET_MASK,
  type AgentApiKeySource,
  type AgentSettings,
  type AgentSettingsUpdate,
  type AppConfig,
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

export function buildAgentSettings(service: ProductService): AgentSettings {
  const config = service.getConfig();
  const overrides = service.getWorkspaceRuntimeOverrides() ?? {};
  const workspaceMode = Boolean(service.getDeploymentConfig());
  return {
    runtimes: Object.entries(config.agentRuntimes).map(([id, runtime]) => {
      const options = isRecord(runtime.options) ? runtime.options : {};
      const status = apiKeyStatus(runtime.adapter, options);
      const overrideKeys = Object.keys(overrides[id]?.options ?? {});
      return {
        id,
        adapter: runtime.adapter,
        options: redactSecrets(options) as Record<string, unknown>,
        apiKeyConfigured: status.configured,
        apiKeySource: status.source,
        apiKeyStored: storedApiKey(runtime.adapter, options),
        ...(workspaceMode
          ? {
              optionsSource: overrideKeys.length > 0 ? ('workspace' as const) : ('deployment' as const),
              overriddenKeys: overrideKeys,
            }
          : {}),
      };
    }),
    profiles: Object.entries(config.agentProfiles).map(([id, profile]) => ({
      id,
      runtime: profile.runtime,
      options: redactSecrets(profile.options) as Record<string, unknown>,
    })),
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

    const workspaceMode = Boolean(service.getDeploymentConfig());
    if (workspaceMode && update.home !== undefined && update.home !== null) {
      // `home` (the deployment DSH_HOME) is deployment-level. A value equal to
      // the inherited deployment value is accepted and simply not overridden;
      // any other value is rejected.
      const currentHome = isRecord(runtime.options) ? runtime.options.home : undefined;
      const current = typeof currentHome === 'string' ? currentHome.trim() : '';
      if (normalizedOptional(update.home) !== normalizedOptional(current) && update.home.trim() !== current) {
        throw new AppError(
          'bad_request',
          'agentRuntimes.<id>.options.home is deployment-level and cannot be overridden per workspace',
          undefined,
          400,
        );
      }
    }
    if (workspaceMode && update.profileHome !== undefined && update.profileHome !== null) {
      const root = service.workspaceIdentity().root;
      const candidate = path.isAbsolute(update.profileHome)
        ? path.resolve(update.profileHome)
        : path.resolve(root, update.profileHome);
      const rel = path.relative(path.resolve(root), candidate);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new AppError(
          'bad_request',
          'profileHome must stay inside the workspace directory',
          undefined,
          400,
        );
      }
    }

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
      if (!workspaceMode) {
        setOrDelete(options, 'home', normalizedOptional(update.home));
      }
      setOrDelete(options, 'profileHome', normalizedOptional(update.profileHome));
      setOrDelete(options, 'workerProfile', normalizedOptional(update.workerProfile));
    } else if (
      update.apiKey !== undefined ||
      update.baseUrl !== undefined ||
      update.home !== undefined ||
      update.profileHome !== undefined ||
      update.workerProfile !== undefined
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

  await service.applyAgentSettings(nextRuntimes, nextProfiles);
  return buildAgentSettings(service);
}
