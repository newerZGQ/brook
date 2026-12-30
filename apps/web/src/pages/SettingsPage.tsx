import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  AgentApiKeySource,
  AgentSettings,
  AgentSettingsUpdate,
  AppDataLocationInfo,
  NodeWritableRoot,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import { agentAdapterLabel } from '../agent-labels';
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
  apiKeyStored: boolean;
  apiKey: string;
  baseUrl: string;
  home: string;
  profileHome: string;
  workerProfile: string;
  conversationWritableRoots: string;
}

interface SettingsDraft {
  runtimes: RuntimeDraft[];
  nodeWritableRoots: NodeWritableRoot[];
  envText: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const STORED_API_KEY_MASK = '********';
const MASK_ONLY = /^\*+$/;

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
    nodeWritableRoots: (settings.nodeWritableRoots ?? []).map((root) => ({
      path: root.path,
      desc: root.desc,
    })),
    runtimes: settings.runtimes.map((runtime) => {
      const options = runtime.options;
      const env = isRecord(options.env) ? options.env : {};
      const writableRoots = Array.isArray(options.conversationWritableRoots)
        ? options.conversationWritableRoots.filter(
            (value): value is string => typeof value === 'string',
          )
        : [];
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
        apiKeyStored: runtime.apiKeyStored,
        apiKey: runtime.apiKeyStored ? STORED_API_KEY_MASK : '',
        baseUrl,
        home: stringValue(options.home),
        profileHome: stringValue(options.profileHome),
        workerProfile: stringValue(options.workerProfile),
        conversationWritableRoots: writableRoots.join('\n'),
      };
    }),
  };
}

function buildUpdate(draft: SettingsDraft): AgentSettingsUpdate {
  const runtimes: AgentSettingsUpdate['runtimes'] = [];
  for (const runtime of draft.runtimes) {
    const rawApiKey = runtime.apiKey.trim();
    let apiKey: string | null | undefined;
    if (rawApiKey === STORED_API_KEY_MASK) {
      apiKey = undefined;
    } else if (rawApiKey === '') {
      apiKey = null;
    } else if (MASK_ONLY.test(rawApiKey)) {
      throw new Error(
        `API key for ${runtime.id} is incomplete. Enter a full key, or clear the field and save to remove the stored key.`,
      );
    } else {
      apiKey = rawApiKey;
    }
    const baseUrl = runtime.baseUrl.trim() ? runtime.baseUrl.trim() : null;
    if (runtime.adapter === 'builtin:codex') {
      runtimes.push({ id: runtime.id, apiKey, baseUrl });
    } else if (runtime.adapter === 'builtin:dsh') {
      const writableRoots = runtime.conversationWritableRoots
        .split(/\r?\n/)
        .map((value) => value.trim())
        .filter(Boolean);
      runtimes.push({
        id: runtime.id,
        apiKey,
        baseUrl,
        home: runtime.home.trim() ? runtime.home.trim() : null,
        profileHome: runtime.profileHome.trim() ? runtime.profileHome.trim() : null,
        workerProfile: runtime.workerProfile.trim() ? runtime.workerProfile.trim() : null,
        conversationWritableRoots: writableRoots.length > 0 ? writableRoots : null,
      });
    }
  }
  const nodeWritableRoots = draft.nodeWritableRoots
    .map((root) => ({ path: root.path.trim(), desc: root.desc.trim() }))
    .filter((root) => root.path.length > 0);
  return {
    runtimes,
    profiles: [],
    nodeWritableRoots,
    env: parseEnvText(draft.envText),
  };
}

function apiKeySourceLabel(source: AgentApiKeySource | null): string {
  switch (source) {
    case 'config':
      return 'config.yaml';
    case 'environment':
      return 'the environment';
    case 'credentials-file':
      return 'the DSH credentials file';
    default:
      return 'not configured';
  }
}

function apiKeyBadge(runtime: RuntimeDraft): { label: string; tone: 'good' | 'muted' } {
  if (runtime.apiKeyStored) return { label: 'Key saved', tone: 'good' };
  if (!runtime.apiKeyConfigured) return { label: 'No key', tone: 'muted' };
  switch (runtime.apiKeySource) {
    case 'environment':
      return { label: 'Using environment key', tone: 'good' };
    case 'credentials-file':
      return { label: 'Using DSH credentials file', tone: 'good' };
    default:
      return { label: 'Key configured', tone: 'good' };
  }
}

function runtimeIdSubtitle(runtime: RuntimeDraft): string | undefined {
  const defaultIds: Record<string, string> = {
    'builtin:codex': 'codex',
    'builtin:dsh': 'dsh',
    'builtin:fake': 'fake',
  };
  return runtime.id === defaultIds[runtime.adapter] ? undefined : runtime.id;
}

function ApiKeyField({
  runtime,
  label,
  saveTarget,
  onChange,
}: {
  runtime: RuntimeDraft;
  label: string;
  saveTarget: string;
  onChange: (value: string) => void;
}) {
  const showingMask = runtime.apiKey === STORED_API_KEY_MASK;
  const placeholder = runtime.apiKeyStored
    ? runtime.apiKey === ''
      ? 'Save to clear the stored key'
      : ''
    : runtime.apiKeyConfigured
      ? 'Enter a key to override'
      : 'Not configured';
  const hint = runtime.apiKeyStored
    ? `The saved key is shown as asterisks. Enter a new key to replace it, or clear the field and save to remove it. ${saveTarget}`
    : runtime.apiKeyConfigured
      ? `A key is already available in ${apiKeySourceLabel(runtime.apiKeySource)}. Enter a key to store an override; leave blank to keep using it.`
      : `Enter an API key. ${saveTarget}`;
  return (
    <Field label={label} hint={hint}>
      <input
        type={showingMask ? 'text' : 'password'}
        autoComplete="new-password"
        spellCheck={false}
        value={runtime.apiKey}
        placeholder={placeholder}
        onFocus={(event) => {
          if (event.currentTarget.value === STORED_API_KEY_MASK) {
            event.currentTarget.select();
          }
        }}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

export function SettingsPage() {
  const runtimes = useRuntimes();
  const system = useSystem();
  const settingsQuery = useAgentSettings();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [locationDraft, setLocationDraft] = useState<string | null>(null);
  const [copyLocationData, setCopyLocationData] = useState(true);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [locationFeedback, setLocationFeedback] = useState<string | null>(null);
  const location = system.data?.appDataLocation;

  useEffect(() => {
    if (!draft && settingsQuery.data) setDraft(settingsDraft(settingsQuery.data));
  }, [draft, settingsQuery.data]);

  useEffect(() => {
    if (location && locationDraft === null) setLocationDraft(location.configuredAppDataDir);
  }, [location, locationDraft]);

  const save = useMutation({
    mutationFn: (update: AgentSettingsUpdate) =>
      api<AgentSettings>('/api/agent-settings', { method: 'PUT', body: update }),
    onSuccess: (data) => {
      setDraft(settingsDraft(data));
      setLocalError(null);
      setFeedback(
        'Runtime, node writable path, and environment configuration saved. New attempts use the updated values.',
      );
      void queryClient.invalidateQueries({ queryKey: ['agent-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['runtimes'] });
      void queryClient.invalidateQueries({ queryKey: ['runtime-models'] });
    },
    onError: (err) => {
      setFeedback(null);
      setLocalError(errorMessage(err));
    },
  });

  const saveLocation = useMutation({
    mutationFn: (input: { appDataDir: string; copy: boolean }) =>
      api<AppDataLocationInfo>('/api/system/app-data', { method: 'PUT', body: input }),
    onSuccess: (data) => {
      setLocationDraft(data.configuredAppDataDir);
      setLocationError(null);
      setLocationFeedback(
        data.restartRequired
          ? `Saved. Restart Brook to use ${data.configuredAppDataDir}.`
          : 'Application data directory saved.',
      );
      void queryClient.invalidateQueries({ queryKey: ['system'] });
    },
    onError: (err) => {
      setLocationFeedback(null);
      setLocationError(errorMessage(err));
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

  const updateNodeWritableRoot = (
    index: number,
    patch: Partial<NodeWritableRoot>,
  ) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            nodeWritableRoots: prev.nodeWritableRoots.map((root, current) =>
              current === index ? { ...root, ...patch } : root,
            ),
          }
        : prev,
    );
    setFeedback(null);
  };

  const addNodeWritableRoot = () => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            nodeWritableRoots: [...prev.nodeWritableRoots, { path: '', desc: '' }],
          }
        : prev,
    );
    setFeedback(null);
  };

  const removeNodeWritableRoot = (index: number) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            nodeWritableRoots: prev.nodeWritableRoots.filter(
              (_root, current) => current !== index,
            ),
          }
        : prev,
    );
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

  const providerRuntimes = (draft?.runtimes ?? []).filter(
    (runtime) => runtime.adapter === 'builtin:codex' || runtime.adapter === 'builtin:dsh',
  );

  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Provider credentials, endpoints, node writable paths, environment variables, and application data."
      />
      <ErrorBanner message={runtimes.error ? String((runtimes.error as Error).message) : null} />

      {settingsQuery.isLoading ? (
        <div className="card">
          <Loading label="Loading settings…" />
        </div>
      ) : settingsQuery.error ? (
        <div className="card">
          <ErrorBanner message={errorMessage(settingsQuery.error)} />
        </div>
      ) : draft ? (
        <>
            <ErrorBanner message={localError} />
            {feedback && <InfoBanner>{feedback}</InfoBanner>}

            {providerRuntimes.length === 0 && (
              <div className="card">
                <p className="muted small">No configurable providers are registered.</p>
              </div>
            )}

            {providerRuntimes.map((runtime) => {
              const badge = apiKeyBadge(runtime);
              const subtitle = runtimeIdSubtitle(runtime);
              const isCodex = runtime.adapter === 'builtin:codex';
              return (
                <div className="card" key={runtime.id}>
                  <div className="card-head">
                    <div>
                      <h2>{agentAdapterLabel(runtime.adapter)}</h2>
                      {subtitle && <div className="muted small">{subtitle}</div>}
                    </div>
                    <span className={`pill ${badge.tone}`}>{badge.label}</span>
                  </div>
                  <ApiKeyField
                    runtime={runtime}
                    label="API key"
                    saveTarget={
                      isCodex
                        ? 'Saving stores the key in config.yaml.'
                        : 'Saving stores the key as DEEPSEEK_API_KEY in the runtime environment.'
                    }
                    onChange={(value) => updateRuntime(runtime.id, { apiKey: value })}
                  />
                  <Field
                    label="Base URL"
                    hint={
                      isCodex
                        ? 'Optional OpenAI-compatible endpoint. Blank uses the default.'
                        : 'Optional DSH provider endpoint. Blank uses the default.'
                    }
                  >
                    <input
                      value={runtime.baseUrl}
                      placeholder={
                        isCodex ? 'https://api.example.com/v1' : 'https://api.deepseek.com'
                      }
                      onChange={(event) =>
                        updateRuntime(runtime.id, { baseUrl: event.target.value })
                      }
                    />
                  </Field>
                  {runtime.adapter === 'builtin:dsh' && (
                    <details className="prompt-details">
                      <summary>Advanced settings</summary>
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
                      <Field
                        label="Conversation writable paths"
                        hint="Existing absolute directories, one per line. When set, the DSH conversation profile enables native file and shell tools in workspace-write mode. Writes are allowed only in these directories, the conversation workspace, and OS temp directories; other paths are read-only. DSH reads are not confined once these tools are enabled. Leave empty to keep native file and shell tools disabled."
                      >
                        <textarea
                          rows={3}
                          value={runtime.conversationWritableRoots}
                          placeholder={'/Users/you/project\n/Users/you/notes'}
                          onChange={(event) =>
                            updateRuntime(runtime.id, {
                              conversationWritableRoots: event.target.value,
                            })
                          }
                        />
                      </Field>
                    </details>
                  )}
                </div>
              );
            })}

            <div className="card">
              <div className="card-head">
                <h2>Node writable paths</h2>
                <span className="muted small">AI node attempts</span>
              </div>
              <p className="muted small">
                Existing absolute directories. Add one path per row; each row can include a short
                description that AI nodes see next to the path. AI node attempts executed on this
                machine may also read and write files here; the sandbox otherwise limits writes to
                the project workspace. Declared inputs and outputs remain workspace-relative, so
                changes here are not tracked by the project. Remote workers use their own{' '}
                <code>nodeWritableRoots</code>; script nodes are not sandboxed.
              </p>
              {draft.nodeWritableRoots.length === 0 ? (
                <p className="muted small writable-root-empty">
                  No writable paths configured.
                </p>
              ) : (
                <div className="writable-root-list">
                  {draft.nodeWritableRoots.map((root, index) => (
                    <div className="writable-root-row" key={index}>
                      <Field label="Path">
                        <input
                          value={root.path}
                          placeholder="/Users/you/repo"
                          onChange={(event) =>
                            updateNodeWritableRoot(index, { path: event.target.value })
                          }
                        />
                      </Field>
                      <Field label="Description">
                        <input
                          value={root.desc}
                          placeholder="Optional description"
                          onChange={(event) =>
                            updateNodeWritableRoot(index, { desc: event.target.value })
                          }
                        />
                      </Field>
                      <button
                        type="button"
                        className="button danger small"
                        onClick={() => removeNodeWritableRoot(index)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="button-row">
                <button
                  type="button"
                  className="button small"
                  disabled={draft.nodeWritableRoots.length >= 64}
                  onClick={addNodeWritableRoot}
                >
                  Add path
                </button>
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <h2>Environment variables</h2>
                <span className="muted small">.env format</span>
              </div>
              <p className="muted small">
                One <code>KEY=value</code> per line; <code>#</code> starts a comment. Scripts read them from{' '}
                <code>process.env</code>; prompts expand <code>{'${KEY}'}</code>. Secret values are masked
                after saving, and prompt values are sent to the selected agent runtime.
              </p>
              <Field label="Variables">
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

            <div className="button-row settings-actions">
              <button
                type="button"
                className="button primary"
                disabled={save.isPending}
                onClick={onSave}
              >
                {save.isPending ? 'Saving…' : 'Save changes'}
              </button>
              <button
                type="button"
                className="button"
                disabled={save.isPending || settingsQuery.isFetching}
                onClick={() => void reloadDraft()}
              >
                {settingsQuery.isFetching ? 'Loading…' : 'Discard changes'}
              </button>
            </div>
            <p className="muted small">
              Changes apply to new attempts. Existing attempts keep the configuration they started with.
            </p>
          </>
        ) : null}

      <div className="card">
        <div className="card-head">
          <div>
            <h2>Application data</h2>
            <span className="muted small">Storage directory for projects, libraries, and settings</span>
          </div>
          {location?.restartRequired && <span className="pill warn">Restart required</span>}
        </div>
        <ErrorBanner message={locationError} />
        {locationFeedback && <InfoBanner>{locationFeedback}</InfoBanner>}
        {location ? (
          <>
            {location.restartRequired && (
              <InfoBanner>
                Restart Brook to use <code>{location.configuredAppDataDir}</code>. Until then Brook
                keeps using <code>{location.appDataDir}</code>.
                {location.pendingCopyFrom
                  ? ' The current data will be copied to the new directory at the next start.'
                  : ''}
              </InfoBanner>
            )}
            <dl className="kv">
              <dt>Current directory</dt>
              <dd>
                <code>{location.appDataDir}</code>
              </dd>
              {location.launchDir !== location.appDataDir && (
                <>
                  <dt>Launch directory</dt>
                  <dd>
                    <code>{location.launchDir}</code>
                  </dd>
                </>
              )}
              <dt>Location file</dt>
              <dd>
                <code>{location.locationFile}</code>
              </dd>
            </dl>
            <Field
              label="App data directory"
              hint="Absolute path, or a path relative to the launch directory. The directory takes effect after Brook restarts."
            >
              <input
                value={locationDraft ?? location.configuredAppDataDir}
                spellCheck={false}
                onChange={(event) => {
                  setLocationDraft(event.target.value);
                  setLocationFeedback(null);
                  setLocationError(null);
                }}
              />
            </Field>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={copyLocationData}
                onChange={(event) => {
                  setCopyLocationData(event.target.checked);
                  setLocationFeedback(null);
                  setLocationError(null);
                }}
              />
              <span>
                Copy existing data when the target has no <code>config.yaml</code>
              </span>
            </label>
            <p className="muted small">
              If the target already contains a <code>config.yaml</code>, Brook switches to that
              directory without copying. Otherwise the current data is copied once at the next
              start, and the old directory is left in place as a backup.
            </p>
            <div className="button-row">
              <button
                type="button"
                className="button primary"
                disabled={saveLocation.isPending || !(locationDraft ?? '').trim()}
                onClick={() =>
                  saveLocation.mutate({
                    appDataDir: (locationDraft ?? location.configuredAppDataDir).trim(),
                    copy: copyLocationData,
                  })
                }
              >
                {saveLocation.isPending ? 'Saving…' : 'Save directory'}
              </button>
              <button
                type="button"
                className="button"
                disabled={saveLocation.isPending}
                onClick={() => {
                  setLocationDraft(location.configuredAppDataDir);
                  setLocationError(null);
                  setLocationFeedback(null);
                }}
              >
                Reset
              </button>
            </div>
          </>
        ) : system.isLoading ? (
          <Loading label="Loading application data info…" />
        ) : null}
      </div>

      <div className="card">
        <div className="card-head">
          <h2>System</h2>
          <span className="muted small">Paths, runtimes, and build details</span>
        </div>

        <details className="prompt-details">
          <summary>Local application</summary>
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
              <dt>Workflows</dt>
              <dd>
                <code>{system.data.workflowsDir}</code>
              </dd>
              <dt>Nodes</dt>
              <dd>
                <code>{system.data.nodesDir}</code>
              </dd>
              <dt>Blueprints</dt>
              <dd>
                <code>{system.data.blueprintsDir}</code>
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
            Server host/port stay in deployment files. The application data directory is configured
            above.
          </p>
        </details>

        <details className="prompt-details">
          <summary>Agent runtimes</summary>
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
                      <div className="card-title">
                        {runtime.displayName ?? agentAdapterLabel(runtime.adapter)}
                      </div>
                      <div className="muted small">
                        <code>{runtime.id}</code>
                        {runtime.adapterVersion ? ` · v${runtime.adapterVersion}` : ''}
                        {runtime.protocolVersion ? ` · protocol ${runtime.protocolVersion}` : ''}
                      </div>
                    </div>
                    <span className={`pill ${runtime.health?.ok ? 'good' : 'bad'}`}>
                      {runtime.health?.ok ? 'Healthy' : 'Unavailable'}
                    </span>
                  </div>
                  {runtime.health?.details && (
                    <p className="muted small">{runtime.health.details}</p>
                  )}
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
        </details>

        <details className="prompt-details">
          <summary>Version scope</summary>
          <ul className="scope-list">
            <li>Single owner, local trusted machine; there is no login or multi-user access control.</li>
            <li>No artifact versions, diffs, or rollback; overwritten content is gone.</li>
            <li>No Run layer; rounds count executions and each workflow coordinator can retry one node.</li>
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
        </details>
      </div>
    </div>
  );
}
