import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  AgentApiKeySource,
  AgentSettings,
  AgentSettingsUpdate,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useAgentSettings, useRuntimes, useSystem } from '../hooks';
import {
  ErrorBanner,
  Field,
  InfoBanner,
  Loading,
  PageHeader,
  relativeTime,
} from '../components';

interface RuntimeDraft {
  id: string;
  adapter: string;
  options: Record<string, unknown>;
  apiKeyConfigured: boolean;
  apiKeySource: AgentApiKeySource | null;
  apiKey: string;
  clearApiKey: boolean;
  baseUrl: string;
  home: string;
  profileHome: string;
  workerProfile: string;
}

interface SettingsDraft {
  runtimes: RuntimeDraft[];
  envText: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function serializeEnvValue(value: string): string {
  if (/^[A-Za-z0-9_./:@%+,=-]*$/.test(value)) return value;
  return JSON.stringify(value);
}

function serializeEnv(env: Record<string, string>): string {
  return (
    Object.entries(env)
      .map(([key, value]) => `${key}=${serializeEnvValue(value)}`)
      .join('\n') + (Object.keys(env).length > 0 ? '\n' : '')
  );
}

function parseEnvText(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const line = trimmed.replace(/^export\s+/, '');
    const equals = line.indexOf('=');
    if (equals <= 0) {
      throw new Error(`Environment line ${i + 1}: expected KEY=value`);
    }
    const key = line.slice(0, equals).trim();
    if (!ENV_KEY_PATTERN.test(key)) {
      throw new Error(`Environment line ${i + 1}: invalid variable name "${key}"`);
    }
    const rawValue = line.slice(equals + 1).trim();
    let value: string;
    if (rawValue.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(rawValue);
        if (typeof parsed !== 'string') throw new Error('not a string');
        value = parsed;
      } catch {
        throw new Error(`Environment line ${i + 1}: invalid double-quoted value`);
      }
    } else if (rawValue.startsWith("'")) {
      if (rawValue.length < 2 || !rawValue.endsWith("'")) {
        throw new Error(`Environment line ${i + 1}: unterminated single-quoted value`);
      }
      value = rawValue.slice(1, -1);
    } else {
      value = rawValue;
    }
    env[key] = value;
  }
  return env;
}

function settingsDraft(settings: AgentSettings): SettingsDraft {
  return {
    envText: serializeEnv(settings.env ?? {}),
    runtimes: settings.runtimes.map((runtime) => {
      const options = runtime.options;
      const env = isRecord(options.env) ? options.env : {};
      const baseUrl =
        runtime.adapter === 'builtin:codex'
          ? stringValue(options.baseUrl)
          : runtime.adapter === 'builtin:dsh'
            ? stringValue(env.DEEPSEEK_BASE_URL) || stringValue(env.DEEPSEEK_API_BASE)
            : '';
      return {
        id: runtime.id,
        adapter: runtime.adapter,
        options,
        apiKeyConfigured: runtime.apiKeyConfigured,
        apiKeySource: runtime.apiKeySource,
        apiKey: '',
        clearApiKey: false,
        baseUrl,
        home: stringValue(options.home),
        profileHome: stringValue(options.profileHome),
        workerProfile: stringValue(options.workerProfile),
      };
    }),
  };
}

function buildUpdate(draft: SettingsDraft): AgentSettingsUpdate {
  const runtimes: AgentSettingsUpdate['runtimes'] = [];
  for (const runtime of draft.runtimes) {
    const apiKey = runtime.clearApiKey
      ? null
      : runtime.apiKey.trim()
        ? runtime.apiKey.trim()
        : undefined;
    const baseUrl = runtime.baseUrl.trim() ? runtime.baseUrl.trim() : null;
    if (runtime.adapter === 'builtin:codex') {
      runtimes.push({ id: runtime.id, apiKey, baseUrl });
    } else if (runtime.adapter === 'builtin:dsh') {
      runtimes.push({
        id: runtime.id,
        apiKey,
        baseUrl,
        home: runtime.home.trim() ? runtime.home.trim() : null,
        profileHome: runtime.profileHome.trim() ? runtime.profileHome.trim() : null,
        workerProfile: runtime.workerProfile.trim() ? runtime.workerProfile.trim() : null,
      });
    }
  }
  return { runtimes, profiles: [], env: parseEnvText(draft.envText) };
}

function apiKeySourceLabel(source: AgentApiKeySource | null): string {
  switch (source) {
    case 'config':
      return 'from config.yaml';
    case 'environment':
      return 'from process environment';
    case 'credentials-file':
      return 'from DSH credentials file';
    default:
      return 'not configured';
  }
}

export function SettingsPage() {
  const runtimes = useRuntimes();
  const system = useSystem();
  const settingsQuery = useAgentSettings();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!draft && settingsQuery.data) setDraft(settingsDraft(settingsQuery.data));
  }, [draft, settingsQuery.data]);

  const save = useMutation({
    mutationFn: (update: AgentSettingsUpdate) =>
      api<AgentSettings>('/api/agent-settings', { method: 'PUT', body: update }),
    onSuccess: (data) => {
      setDraft(settingsDraft(data));
      setLocalError(null);
      setFeedback('Runtime and environment configuration saved. New attempts use the updated values.');
      void queryClient.invalidateQueries({ queryKey: ['agent-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['runtimes'] });
    },
    onError: (err) => {
      setFeedback(null);
      setLocalError(errorMessage(err));
    },
  });

  const updateRuntime = (id: string, patch: Partial<RuntimeDraft>) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            runtimes: prev.runtimes.map((runtime) =>
              runtime.id === id ? { ...runtime, ...patch } : runtime,
            ),
          }
        : prev,
    );
    setFeedback(null);
  };

  const onSave = () => {
    if (!draft) return;
    setLocalError(null);
    setFeedback(null);
    let update: AgentSettingsUpdate;
    try {
      update = buildUpdate(draft);
    } catch (err) {
      setLocalError(errorMessage(err));
      return;
    }
    save.mutate(update);
  };

  const updateEnvText = (envText: string) => {
    setDraft((prev) => (prev ? { ...prev, envText } : prev));
    setFeedback(null);
  };

  const reloadDraft = async () => {
    const result = await settingsQuery.refetch();
    if (result.data) {
      setDraft(settingsDraft(result.data));
      setLocalError(null);
      setFeedback(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Agent runtime credentials and deployment endpoints. Nodes and node cards choose their own agent runtime and model."
      />
      <InfoBanner>
        Agent runtime credentials and endpoints live in the deployment layer (<code>DSH_HOME</code> for DSH,
        <code>CODEX_HOME</code> for Codex). Model and provider are configured directly on each node or reusable
        node card in the Template Editor. Stored credentials are never returned by the API. Script workers and
        AI prompt placeholders read the environment variables configured below.
      </InfoBanner>
      <ErrorBanner message={runtimes.error ? String((runtimes.error as Error).message) : null} />

      <div className="card">
        <div className="card-head">
          <h2>Agent runtime configuration</h2>
          <span className="muted small">Editable deployment configuration · applies to future attempts</span>
        </div>
        <p className="muted small">
          API keys and runtime endpoints are written to{' '}
          <code>{system.data?.configFile ?? 'app-data/config.yaml'}</code>. Existing environment variables and
          DSH credential files are still considered by the adapters.
        </p>
        {settingsQuery.isLoading ? (
          <Loading label="Loading agent configuration…" />
        ) : settingsQuery.error ? (
          <ErrorBanner message={errorMessage(settingsQuery.error)} />
        ) : draft ? (
          <>
            <ErrorBanner message={localError} />
            {feedback && <InfoBanner>{feedback}</InfoBanner>}

            {draft.runtimes.map((runtime) => {
              const editable =
                runtime.adapter === 'builtin:codex' || runtime.adapter === 'builtin:dsh';
              return (
                <div className="runtime-card" key={runtime.id} style={{ marginBottom: 12 }}>
                  <div className="card-head">
                    <div>
                      <div className="card-title">
                        <code>{runtime.id}</code> · {runtime.adapter}
                      </div>
                      <div className="muted small">
                        API key: {apiKeySourceLabel(runtime.apiKeySource)}
                      </div>
                    </div>
                    <span className={`pill ${runtime.apiKeyConfigured ? 'good' : 'muted'}`}>
                      {runtime.apiKeyConfigured ? 'API key configured' : 'No API key'}
                    </span>
                  </div>
                  {runtime.adapter === 'builtin:codex' ? (
                    <>
                      <Field
                        label="Codex API key"
                        hint="Leave blank to keep the current key. Saving stores the value in config.yaml."
                      >
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={runtime.apiKey}
                          disabled={runtime.clearApiKey}
                          placeholder={
                            runtime.apiKeyConfigured
                              ? 'Configured — leave blank to keep'
                              : 'Not configured'
                          }
                          onChange={(event) =>
                            updateRuntime(runtime.id, { apiKey: event.target.value })
                          }
                        />
                      </Field>
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={runtime.clearApiKey}
                          onChange={(event) =>
                            updateRuntime(runtime.id, {
                              clearApiKey: event.target.checked,
                              apiKey: event.target.checked ? '' : runtime.apiKey,
                            })
                          }
                        />
                        Clear stored API key (config value only)
                      </label>
                      <Field label="Base URL" hint="Optional OpenAI-compatible endpoint. Blank uses the SDK default.">
                        <input
                          value={runtime.baseUrl}
                          placeholder="https://api.example.com/v1"
                          onChange={(event) =>
                            updateRuntime(runtime.id, { baseUrl: event.target.value })
                          }
                        />
                      </Field>
                    </>
                  ) : runtime.adapter === 'builtin:dsh' ? (
                    <>
                      <Field
                        label="DeepSeek API key"
                        hint="Leave blank to keep the current key. Saving writes DEEPSEEK_API_KEY into the runtime env."
                      >
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={runtime.apiKey}
                          disabled={runtime.clearApiKey}
                          placeholder={
                            runtime.apiKeyConfigured
                              ? 'Configured — leave blank to keep'
                              : 'Not configured'
                          }
                          onChange={(event) =>
                            updateRuntime(runtime.id, { apiKey: event.target.value })
                          }
                        />
                      </Field>
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={runtime.clearApiKey}
                          onChange={(event) =>
                            updateRuntime(runtime.id, {
                              clearApiKey: event.target.checked,
                              apiKey: event.target.checked ? '' : runtime.apiKey,
                            })
                          }
                        />
                        Clear stored API key (config value only)
                      </label>
                      <Field label="Base URL" hint="Optional DSH provider base URL (DEEPSEEK_BASE_URL).">
                        <input
                          value={runtime.baseUrl}
                          placeholder="https://api.deepseek.com"
                          onChange={(event) =>
                            updateRuntime(runtime.id, { baseUrl: event.target.value })
                          }
                        />
                      </Field>
                      <details className="prompt-details">
                        <summary>Advanced DSH runtime paths</summary>
                        <Field label="DSH home" hint="Optional deployment DSH_HOME. Blank uses DSH_HOME or ~/.dsh.">
                          <input
                            value={runtime.home}
                            onChange={(event) =>
                              updateRuntime(runtime.id, { home: event.target.value })
                            }
                          />
                        </Field>
                        <Field label="Profile home" hint="Writable home for the auto-provisioned worker profile.">
                          <input
                            value={runtime.profileHome}
                            onChange={(event) =>
                              updateRuntime(runtime.id, { profileHome: event.target.value })
                            }
                          />
                        </Field>
                        <Field label="Worker profile" hint="DSH worker profile name. Normally workflow-worker.">
                          <input
                            value={runtime.workerProfile}
                            placeholder="workflow-worker"
                            onChange={(event) =>
                              updateRuntime(runtime.id, { workerProfile: event.target.value })
                            }
                          />
                        </Field>
                      </details>
                    </>
                  ) : (
                    <p className="muted small">
                      This adapter has no visual credential editor. Its options stay unchanged when you save.
                    </p>
                  )}
                </div>
              );
            })}

            <div className="sidebar-section">
              <div className="card-head">
                <h3>Environment variables</h3>
                <span className="muted small">.env format</span>
              </div>
              <p className="muted small">
                One <code>KEY=value</code> per line; lines starting with <code>#</code> are comments. Scripts
                receive these as <code>process.env</code> and through the stage context. AI stage prompts can
                reference them as <code>{'${KEY}'}</code>. Secret-looking values are masked after saving; values
                used in prompts are sent to the selected agent runtime.
              </p>
              <Field label="Environment (.env)">
                <textarea
                  className="mono-textarea"
                  rows={8}
                  spellCheck={false}
                  value={draft.envText}
                  placeholder={'API_BASE=https://example.com\nMY_TOKEN=replace-me'}
                  onChange={(event) => updateEnvText(event.target.value)}
                />
              </Field>
            </div>

            <div className="button-row">
              <button
                type="button"
                className="button primary"
                disabled={save.isPending}
                onClick={onSave}
              >
                {save.isPending ? 'Saving…' : 'Save configuration'}
              </button>
              <button
                type="button"
                className="button"
                disabled={save.isPending || settingsQuery.isFetching}
                onClick={() => void reloadDraft()}
              >
                {settingsQuery.isFetching ? 'Loading…' : 'Discard changes / reload'}
              </button>
            </div>
            <p className="muted small">
              Nodes and node cards configure the agent runtime and model directly. This page only provides the
              shared runtime credentials and endpoints for those agents.
            </p>
          </>
        ) : null}
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Local application</h2>
          <span className="muted small">File-based configuration and paths</span>
        </div>
        {system.isLoading ? (
          <Loading label="Loading application info…" />
        ) : system.data ? (
          <dl className="kv">
            <dt>Version</dt>
            <dd>{system.data.version}</dd>
            <dt>App data</dt>
            <dd>
              <code>{system.data.appDataDir}</code>
            </dd>
            <dt>Config file</dt>
            <dd>
              <code>{system.data.configFile}</code>
            </dd>
            <dt>Templates</dt>
            <dd>
              <code>{system.data.templatesDir}</code>
            </dd>
            <dt>Node cards</dt>
            <dd>
              <code>{system.data.nodeCardsDir}</code>
            </dd>
            <dt>Projects</dt>
            <dd>
              <code>{system.data.projectsDir}</code>
            </dd>
            <dt>AI concurrency</dt>
            <dd>{system.data.aiConcurrency}</dd>
            <dt>Configured server</dt>
            <dd>
              {system.data.server.host}:{system.data.server.port}
            </dd>
          </dl>
        ) : null}
        <p className="muted small">
          Agent runtime credentials and endpoints are editable above and persisted to <code>config.yaml</code>.
          Server host/port and filesystem paths remain deployment-file settings. The settings page has no account
          or team settings.
        </p>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Agent runtimes</h2>
          <span className="muted small">Registered adapters and health</span>
        </div>
        {runtimes.isLoading ? (
          <Loading label="Checking runtimes…" />
        ) : (runtimes.data ?? []).length === 0 ? (
          <p className="muted small">No agent runtimes are configured.</p>
        ) : (
          <div className="runtime-grid">
            {(runtimes.data ?? []).map((runtime) => (
              <div className="runtime-card" key={runtime.id}>
                <div className="project-card-head">
                  <div>
                    <div className="card-title">{runtime.displayName ?? runtime.id}</div>
                    <div className="muted small">
                      <code>{runtime.id}</code> · adapter <code>{runtime.adapter}</code>
                      {runtime.adapterVersion ? ` · v${runtime.adapterVersion}` : ''}
                      {runtime.protocolVersion ? ` · protocol ${runtime.protocolVersion}` : ''}
                    </div>
                  </div>
                  <span className={`pill ${runtime.health?.ok ? 'good' : 'bad'}`}>
                    {runtime.health?.ok ? 'Healthy' : 'Unavailable'}
                  </span>
                </div>
                {runtime.health?.details && <p className="muted small">{runtime.health.details}</p>}
                <div className="muted small">
                  {runtime.health?.checkedAt
                    ? `Checked ${relativeTime(runtime.health.checkedAt)}`
                    : 'Health has not been checked.'}
                </div>
                {runtime.capabilities && (
                  <details className="prompt-details">
                    <summary>Capabilities</summary>
                    <pre>{JSON.stringify(runtime.capabilities, null, 2)}</pre>
                  </details>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Version scope</h2>
        </div>
        <ul className="scope-list">
          <li>Single owner, local trusted machine; there is no login or multi-user access control.</li>
          <li>No artifact versions, diffs, or rollback; overwritten content is gone.</li>
          <li>No Run layer; rework and retries are expressed by node rounds.</li>
          <li>No realtime collaboration, mentions, or external notifications.</li>
          <li>No user/team/permission management UI or API.</li>
          <li>
            Sessions and attempt traces live under each project&apos;s <code>progress/runtime/</code>. Runtime
            installation and credentials never move with a project.
          </li>
        </ul>
        <p className="muted small">
          This build exposes local HTTP on loopback only by default. Do not expose it to untrusted networks.
        </p>
      </div>
    </div>
  );
}
