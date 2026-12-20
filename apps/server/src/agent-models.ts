import { promises as fs } from 'node:fs';
import { AppError, type ProductService } from '@brook/core';
import { resolveDshCredentialsFile } from './agent-settings.js';

export interface AgentModelInfo {
  id: string;
  name?: string;
}

export interface AgentModelsResult {
  runtime: string;
  adapter: string;
  baseUrl: string;
  models: AgentModelInfo[];
}

const MODEL_LIST_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') out[key] = item;
  }
  return out;
}

function normalizeHttpUrl(value: string, label: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError('bad_request', `invalid ${label}: ${value}`, undefined, 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('bad_request', `${label} must use http or https: ${value}`, undefined, 400);
  }
  return trimmed;
}

async function readDshCredential(options: Record<string, unknown>): Promise<string | undefined> {
  const file = resolveDshCredentialsFile(options);
  if (!file) return undefined;
  const text = await fs.readFile(file, 'utf8').catch(() => undefined);
  if (!text) return undefined;
  const match = text.match(/^\s*['"]?DEEPSEEK_API_KEY['"]?\s*:\s*(.+?)\s*$/m);
  if (!match) return undefined;
  const value = match[1].trim();
  if (value.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      return typeof parsed === 'string' && parsed ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1) || undefined;
  }
  return value.split(/\s+#/, 1)[0]?.trim() || undefined;
}

function parseModelList(body: unknown): AgentModelInfo[] {
  let entries: unknown[] | undefined;
  if (Array.isArray(body)) {
    entries = body;
  } else if (isRecord(body)) {
    if (Array.isArray(body.data)) entries = body.data;
    else if (Array.isArray(body.models)) entries = body.models;
  }
  if (!entries) return [];
  const seen = new Set<string>();
  const models: AgentModelInfo[] = [];
  for (const entry of entries) {
    let id: string | undefined;
    let name: string | undefined;
    if (typeof entry === 'string') {
      id = nonEmptyString(entry);
    } else if (isRecord(entry)) {
      id = nonEmptyString(entry.id) ?? nonEmptyString(entry.model) ?? nonEmptyString(entry.slug);
      name =
        nonEmptyString(entry.display_name) ??
        nonEmptyString(entry.displayName) ??
        nonEmptyString(entry.name);
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push(name && name !== id ? { id, name } : { id });
  }
  return models;
}

function headers(apiKey: string | undefined, anthropic: boolean): Record<string, string> {
  const out: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) {
    out.Authorization = `Bearer ${apiKey}`;
    out['x-api-key'] = apiKey;
  }
  if (anthropic) out['anthropic-version'] = '2023-06-01';
  return out;
}

function candidateUrls(kind: 'dsh' | 'codex', baseUrl: string): Array<{ url: string; anthropic: boolean }> {
  if (kind === 'codex') {
    return [{ url: `${baseUrl}/models`, anthropic: false }];
  }
  const candidates: Array<{ url: string; anthropic: boolean }> = [];
  const seen = new Set<string>();
  const add = (url: string, anthropic: boolean) => {
    if (seen.has(url)) return;
    seen.add(url);
    candidates.push({ url, anthropic });
  };
  try {
    // The official DeepSeek API-key route lists its models at the origin root.
    add(`${new URL(baseUrl).origin}/models`, true);
  } catch {
    // normalizeHttpUrl already validated the URL; keep the remaining candidates.
  }
  // Generic Anthropic Messages endpoints list at {root}/v1/models.
  const root = baseUrl.endsWith('/v1') ? baseUrl.slice(0, -3) : baseUrl;
  add(`${root}/v1/models`, true);
  add(`${baseUrl}/models`, true);
  return candidates;
}

async function fetchModels(
  candidate: { url: string; anthropic: boolean },
  apiKey: string | undefined,
): Promise<AgentModelInfo[]> {
  const response = await fetch(candidate.url, {
    headers: headers(apiKey, candidate.anthropic),
    signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('response is not JSON');
  }
  const models = parseModelList(body);
  if (models.length === 0) throw new Error('response contains no models');
  return models;
}

async function resolveAuth(
  runtimeId: string,
  adapter: string,
  options: Record<string, unknown>,
): Promise<{ baseUrl: string; apiKey: string | undefined }> {
  const env = stringRecord(options.env);
  if (adapter === 'builtin:codex') {
    const baseUrl =
      nonEmptyString(options.baseUrl) ??
      nonEmptyString(env.OPENAI_BASE_URL) ??
      nonEmptyString(process.env.OPENAI_BASE_URL) ??
      'https://api.openai.com/v1';
    const apiKey =
      nonEmptyString(options.apiKey) ??
      nonEmptyString(env.CODEX_API_KEY) ??
      nonEmptyString(env.OPENAI_API_KEY) ??
      nonEmptyString(process.env.CODEX_API_KEY) ??
      nonEmptyString(process.env.OPENAI_API_KEY);
    return { baseUrl: normalizeHttpUrl(baseUrl, `${runtimeId} base URL`), apiKey };
  }
  if (adapter === 'builtin:dsh') {
    const baseUrl =
      nonEmptyString(env.DEEPSEEK_BASE_URL) ??
      nonEmptyString(env.DEEPSEEK_API_BASE) ??
      nonEmptyString(process.env.DEEPSEEK_BASE_URL) ??
      nonEmptyString(process.env.DEEPSEEK_API_BASE) ??
      'https://api.deepseek.com/anthropic';
    const apiKey =
      nonEmptyString(env.DEEPSEEK_API_KEY) ??
      nonEmptyString(process.env.DEEPSEEK_API_KEY) ??
      (await readDshCredential(options));
    return { baseUrl: normalizeHttpUrl(baseUrl, `${runtimeId} base URL`), apiKey };
  }
  throw new AppError(
    'bad_request',
    `runtime ${runtimeId} does not support model discovery`,
    undefined,
    400,
  );
}

/** Lists candidate model ids from the runtime's configured base URL. */
export async function listAgentModels(
  service: ProductService,
  runtimeId: string,
): Promise<AgentModelsResult> {
  const config = service.getConfig();
  const runtime = config.agentRuntimes[runtimeId];
  if (!runtime) {
    throw new AppError('not_found', `agent runtime not found: ${runtimeId}`, undefined, 404);
  }
  if (runtime.adapter !== 'builtin:dsh' && runtime.adapter !== 'builtin:codex') {
    throw new AppError(
      'bad_request',
      `runtime ${runtimeId} does not support model discovery`,
      undefined,
      400,
    );
  }
  const options = isRecord(runtime.options) ? runtime.options : {};
  const { baseUrl, apiKey } = await resolveAuth(runtimeId, runtime.adapter, options);
  const failures: string[] = [];
  for (const candidate of candidateUrls(runtime.adapter === 'builtin:dsh' ? 'dsh' : 'codex', baseUrl)) {
    try {
      const models = await fetchModels(candidate, apiKey);
      return { runtime: runtimeId, adapter: runtime.adapter, baseUrl, models };
    } catch (error) {
      const path = (() => {
        try {
          return new URL(candidate.url).pathname;
        } catch {
          return candidate.url;
        }
      })();
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${path}: ${message}`);
    }
  }
  throw new AppError(
    'runtime_unavailable',
    `Could not load models for ${runtimeId} from ${baseUrl}: ${failures.join('; ')}`,
    { runtimeId, baseUrl, failures },
    502,
  );
}
