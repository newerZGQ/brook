import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  AiSettings,
  AgentApiKeySource,
  AgentSettings,
  AgentSettingsUpdate,
  AssistantSettings,
  EnvironmentSettings,
} from '@brook/contracts';
import { MAX_AI_CONCURRENCY } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { agentAdapterLabel } from '../agent-labels';
import { useWorkspaceState } from '../workspace';
import {
  conversationRuntimeChoices,
  conversationRuntimeLabel,
} from '../conversation-runtimes';
import {
  useAiSettings,
  useAgentSettings,
  useAssistantSettings,
  useEnvironment,
  useMcpServers,
  useRuntimeModels,
  useRuntimes,
  useSystem,
} from '../hooks';
import {
  ErrorBanner,
  Field,
  InfoBanner,
  Loading,
  PageHeader,
  relativeTime,
} from '../components';
import { NotificationsCard } from '../notifications-card';
import { AppearanceCard } from '../theme-card';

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
    if (equals <= 0) throw new Error(`Environment line ${i + 1}: expected KEY=value`);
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

interface RuntimeDraft {
  id: string;
  adapter: string;
  options: Record<string, unknown>;
  apiKeyConfigured: boolean;
  apiKeySource: AgentApiKeySource | null;
  apiKeyStored: boolean;
  optionsSource?: 'workspace' | 'deployment';
  overriddenKeys: string[];
  apiKey: string;
  baseUrl: string;
  home: string;
  profileHome: string;
  workerProfile: string;
}

interface SettingsDraft {
  runtimes: RuntimeDraft[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

const STORED_API_KEY_MASK = '********';
const MASK_ONLY = /^\*+$/;

function settingsDraft(settings: AgentSettings): SettingsDraft {
  return {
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
        apiKeyStored: runtime.apiKeyStored,
        ...(runtime.optionsSource ? { optionsSource: runtime.optionsSource } : {}),
        overriddenKeys: runtime.overriddenKeys ?? [],
        apiKey: runtime.apiKeyStored ? STORED_API_KEY_MASK : '',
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
  return {
    runtimes,
    profiles: [],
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

/**
 * Default route for new Assistant conversations. The drawer's New button starts
 * a conversation with these values instead of asking again every time.
 */
function AssistantDefaultsCard() {
  const queryClient = useQueryClient();
  const runtimesQuery = useRuntimes();
  const settingsQuery = useAssistantSettings();
  const [draft, setDraft] = useState<AssistantSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!draft && settingsQuery.data) setDraft(settingsQuery.data);
  }, [draft, settingsQuery.data]);

  const choices = conversationRuntimeChoices(runtimesQuery.data ?? []);
  const effectiveRuntimeId = draft?.runtime || choices[0]?.id || '';
  const selectedRuntime =
    choices.find((runtime) => runtime.id === effectiveRuntimeId) ??
    (runtimesQuery.data ?? []).find((runtime) => runtime.id === effectiveRuntimeId);
  const modelDiscovery =
    selectedRuntime?.adapter === 'builtin:dsh' || selectedRuntime?.adapter === 'builtin:codex';
  const modelsQuery = useRuntimeModels(modelDiscovery ? effectiveRuntimeId : undefined);
  const discoveredModels = modelDiscovery ? (modelsQuery.data?.models ?? []) : [];
  const currentModel = draft?.model ?? '';
  const modelOptions =
    currentModel && !discoveredModels.some((item) => item.id === currentModel)
      ? [{ id: currentModel, name: currentModel }, ...discoveredModels]
      : discoveredModels;
  const useModelSelect = modelDiscovery && !modelsQuery.isError && modelOptions.length > 0;

  const save = useMutation({
    mutationFn: (update: AssistantSettings) =>
      api<AssistantSettings>('/api/assistant-settings', { method: 'PUT', body: update }),
    onSuccess: (saved) => {
      setDraft(saved);
      setError(null);
      setFeedback('Assistant defaults saved. New conversations use this runtime and model.');
      queryClient.setQueryData(['assistant-settings'], saved);
      void queryClient.invalidateQueries({ queryKey: ['assistant-settings'] });
    },
    onError: (err) => {
      setFeedback(null);
      setError(errorMessage(err));
    },
  });

  const update = (patch: Partial<AssistantSettings>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    setFeedback(null);
  };

  const onSave = () => {
    if (!draft) return;
    setError(null);
    setFeedback(null);
    save.mutate(draft);
  };

  const onDiscard = () => {
    setError(null);
    setFeedback(null);
    void settingsQuery.refetch().then((result) => {
      if (result.data) setDraft(result.data);
    });
  };

  return (
    <div className="card">
      <div className="card-head">
        <h2>Assistant conversation defaults</h2>
        <span className="muted small">New conversations</span>
      </div>
      <p className="muted small">
        The Assistant drawer starts every new conversation with this runtime and model. Existing
        conversations keep the route they were created with.
      </p>
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      {feedback && <InfoBanner>{feedback}</InfoBanner>}
      {settingsQuery.isLoading ? (
        <Loading label="Loading assistant defaults…" />
      ) : settingsQuery.error ? (
        <ErrorBanner message={errorMessage(settingsQuery.error)} />
      ) : draft ? (
        <>
          <Field
            label="Runtime"
            hint="Uses the same agentRuntimes configuration and credentials as workflow Agents."
          >
            <select
              value={draft.runtime}
              onChange={(event) => update({ runtime: event.target.value, model: '' })}
            >
              <option value="">Automatic — first available runtime</option>
              {choices.map((runtime) => (
                <option key={runtime.id} value={runtime.id}>
                  {conversationRuntimeLabel(runtime)} ({runtime.id})
                  {runtime.health?.ok === false ? ' — unavailable' : ''}
                </option>
              ))}
              {draft.runtime && !choices.some((runtime) => runtime.id === draft.runtime) && (
                <option value={draft.runtime}>{draft.runtime} — not available</option>
              )}
            </select>
          </Field>
          <Field
            label="Model"
            hint={
              modelDiscovery
                ? modelsQuery.isError
                  ? `Could not load models: ${errorMessage(modelsQuery.error)}. Enter a model ID or leave blank for the runtime default.`
                  : 'Loaded from the runtime. Leave blank for the runtime default.'
                : 'Leave blank for the runtime default model.'
            }
          >
            {useModelSelect ? (
              <select
                value={currentModel}
                onChange={(event) => update({ model: event.target.value })}
              >
                <option value="">Runtime default</option>
                {modelOptions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name && item.name !== item.id ? `${item.name} (${item.id})` : item.id}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={currentModel}
                placeholder="Runtime default"
                onChange={(event) => update({ model: event.target.value })}
              />
            )}
          </Field>
          <details className="prompt-details">
            <summary>Advanced model options</summary>
            <Field label="Provider" hint="Optional provider id, mainly for DSH.">
              <input
                value={draft.provider}
                placeholder="e.g. deepseek-official"
                onChange={(event) => update({ provider: event.target.value })}
              />
            </Field>
            <Field label="Reasoning effort" hint="Optional, for runtimes that support it.">
              <input
                value={draft.reasoningEffort}
                placeholder="e.g. high"
                onChange={(event) => update({ reasoningEffort: event.target.value })}
              />
            </Field>
          </details>
          <div className="button-row">
            <button
              type="button"
              className="button primary"
              disabled={save.isPending}
              onClick={onSave}
            >
              {save.isPending ? 'Saving…' : 'Save assistant defaults'}
            </button>
            <button
              type="button"
              className="button"
              disabled={save.isPending || settingsQuery.isFetching}
              onClick={onDiscard}
            >
              {settingsQuery.isFetching ? 'Loading…' : 'Discard changes'}
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * Global limit on AI attempts running at the same time. Unlike the other
 * settings this one applies to the running coordinator: raising it starts
 * queued attempts right away and lowering it never interrupts attempts that
 * already started.
 */
function AiConcurrencyCard() {
  const queryClient = useQueryClient();
  const settingsQuery = useAiSettings();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!draft && settingsQuery.data) setDraft(String(settingsQuery.data.concurrency));
  }, [draft, settingsQuery.data]);

  const save = useMutation({
    mutationFn: (concurrency: number) =>
      api<AiSettings>('/api/ai-settings', { method: 'PUT', body: { concurrency } }),
    onSuccess: (saved) => {
      setDraft(String(saved.concurrency));
      setError(null);
      setFeedback(
        `Up to ${saved.concurrency} AI attempt${saved.concurrency === 1 ? '' : 's'} can run at once. The change is active now.`,
      );
      queryClient.setQueryData(['ai-settings'], saved);
      void queryClient.invalidateQueries({ queryKey: ['ai-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['workers'] });
      void queryClient.invalidateQueries({ queryKey: ['system'] });
    },
    onError: (err) => {
      setFeedback(null);
      setError(errorMessage(err));
    },
  });

  const trimmed = draft.trim();
  const next = Number(trimmed);
  const valid =
    trimmed !== '' && Number.isInteger(next) && next >= 1 && next <= MAX_AI_CONCURRENCY;

  const onSave = () => {
    setError(null);
    setFeedback(null);
    if (!valid) {
      setError(`Enter a whole number between 1 and ${MAX_AI_CONCURRENCY}.`);
      return;
    }
    save.mutate(next);
  };

  const onDiscard = () => {
    setError(null);
    setFeedback(null);
    void settingsQuery.refetch().then((result) => {
      if (result.data) setDraft(String(result.data.concurrency));
    });
  };

  return (
    <div className="card">
      <div className="card-head">
        <h2>AI concurrency</h2>
        <span className="muted small">Applies immediately</span>
      </div>
      <p className="muted small">
        The most AI attempts that may run at the same time across all projects. Each project
        still runs one attempt at a time. Saving applies to the running coordinator without a
        restart: raising the limit starts queued attempts right away, and lowering it lets
        attempts already running finish before new ones start.
      </p>
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      {feedback && <InfoBanner>{feedback}</InfoBanner>}
      {settingsQuery.isLoading ? (
        <Loading label="Loading AI concurrency…" />
      ) : settingsQuery.error ? (
        <ErrorBanner message={errorMessage(settingsQuery.error)} />
      ) : (
        <>
          <Field
            label="Concurrent attempts"
            hint={`Whole number from 1 to ${MAX_AI_CONCURRENCY}. Stored as ai.concurrency in config.yaml.`}
          >
            <input
              type="number"
              min={1}
              max={MAX_AI_CONCURRENCY}
              step={1}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setFeedback(null);
              }}
            />
          </Field>
          <div className="button-row">
            <button
              type="button"
              className="button primary"
              disabled={save.isPending}
              onClick={onSave}
            >
              {save.isPending ? 'Saving…' : 'Save AI concurrency'}
            </button>
            <button
              type="button"
              className="button"
              disabled={save.isPending || settingsQuery.isFetching}
              onClick={onDiscard}
            >
              {settingsQuery.isFetching ? 'Loading…' : 'Discard changes'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function SettingsPage() {
  const runtimes = useRuntimes();
  const system = useSystem();
  const workspace = useWorkspaceState();
  const settingsQuery = useAgentSettings();
  const environmentQuery = useEnvironment();
  const mcpServersQuery = useMcpServers();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [envText, setEnvText] = useState('');
  const [envDraftReady, setEnvDraftReady] = useState(false);
  const [envError, setEnvError] = useState<string | null>(null);
  const [envFeedback, setEnvFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!draft && settingsQuery.data) setDraft(settingsDraft(settingsQuery.data));
  }, [draft, settingsQuery.data]);

  useEffect(() => {
    if (!environmentQuery.data || envDraftReady) return;
    setEnvText(serializeEnv(environmentQuery.data.env));
    setEnvDraftReady(true);
  }, [environmentQuery.data, envDraftReady]);

  const save = useMutation({
    mutationFn: (update: AgentSettingsUpdate) =>
      api<AgentSettings>('/api/agent-settings', { method: 'PUT', body: update }),
    onSuccess: (data) => {
      setDraft(settingsDraft(data));
      setLocalError(null);
      setFeedback(
        'Runtime configuration saved. New attempts use the updated values.',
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

  const saveEnvironment = useMutation({
    mutationFn: (env: Record<string, string>) =>
      api<EnvironmentSettings>('/api/environment', { method: 'PUT', body: { env } }),
    onSuccess: (saved) => {
      setEnvError(null);
      setEnvFeedback('Environment variables saved. New attempts use the updated values.');
      setEnvText(serializeEnv(saved.env));
      setEnvDraftReady(true);
      queryClient.setQueryData(['environment'], saved);
      void queryClient.invalidateQueries({ queryKey: ['environment'] });
      void queryClient.invalidateQueries({ queryKey: ['context'] });
    },
    onError: (err) => {
      setEnvFeedback(null);
      setEnvError(errorMessage(err));
    },
  });

  const saveEnvironmentDraft = () => {
    setEnvError(null);
    setEnvFeedback(null);
    let env: Record<string, string>;
    try {
      env = parseEnvText(envText);
    } catch (err) {
      setEnvError(errorMessage(err));
      return;
    }
    saveEnvironment.mutate(env);
  };

  const mcpEnvUsage = new Map<string, string[]>();
  for (const server of mcpServersQuery.data ?? []) {
    for (const key of server.envKeys) {
      mcpEnvUsage.set(key, [...(mcpEnvUsage.get(key) ?? []), server.name]);
    }
  }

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
        subtitle="Appearance, credentials, endpoints, AI concurrency, environment, and Assistant defaults."
      />
      <p className="settings-workspace-line">
        Current workspace:{' '}
        <strong>{workspace.workspace?.name ?? system.data?.currentWorkspace?.name ?? '—'}</strong>
        {workspace.workspace || system.data?.currentWorkspace ? (
          <span className="muted small">
            {' '}
            ({workspace.workspace?.id ?? system.data?.currentWorkspace?.id})
            {system.data?.currentWorkspace?.dir ? (
              <>
                {' · '}
                <code>{system.data.currentWorkspace.dir}</code>
              </>
            ) : null}
          </span>
        ) : null}
      </p>
      <AppearanceCard />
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
                  {runtime.optionsSource ? (
                    <p className="muted small settings-options-source">
                      {runtime.optionsSource === 'workspace'
                        ? `Workspace override${runtime.overriddenKeys.length > 0 ? ` (${runtime.overriddenKeys.join(', ')})` : ''}`
                        : 'Inherited from deployment'}
                    </p>
                  ) : null}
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
                    </details>
                  )}
                </div>
              );
            })}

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

      <AssistantDefaultsCard />

      <AiConcurrencyCard />

      <div className="card">
        <div className="card-head">
          <h2>Environment variables</h2>
          <span className="muted small">.env format</span>
        </div>
        <p className="muted small">
          One <code>KEY=value</code> per line; <code>#</code> starts a comment. Scripts read them
          through <code>process.env</code>; prompts expand <code>{'${KEY}'}</code>. Secret values
          are masked after saving. MCP server definitions reference these variables by name so
          their values stay out of project files.
        </p>
        <ErrorBanner message={envError} onDismiss={() => setEnvError(null)} />
        {envFeedback && <InfoBanner>{envFeedback}</InfoBanner>}
        <Field label="Variables">
          <textarea
            className="mono-textarea"
            rows={8}
            spellCheck={false}
            value={envText}
            placeholder={'API_BASE=https://example.com\nMY_TOKEN=replace-me'}
            onChange={(event) => {
              setEnvText(event.target.value);
              setEnvFeedback(null);
            }}
          />
        </Field>
        {mcpEnvUsage.size > 0 && (
          <p className="muted small">
            Referenced by <Link to="/mcp">MCP servers</Link>:{' '}
            {[...mcpEnvUsage.entries()]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, names]) => (
                <span key={key}>
                  <code>{key}</code> → {names.join(', ')}
                  {'; '}
                </span>
              ))}
          </p>
        )}
        <div className="button-row">
          <button
            type="button"
            className="button primary"
            disabled={saveEnvironment.isPending}
            onClick={saveEnvironmentDraft}
          >
            {saveEnvironment.isPending ? 'Saving…' : 'Save environment'}
          </button>
          <button
            type="button"
            className="button"
            disabled={saveEnvironment.isPending || environmentQuery.isFetching}
            onClick={() => {
              setEnvError(null);
              setEnvFeedback(null);
              void environmentQuery.refetch().then((result) => {
                if (!result.data) return;
                setEnvText(serializeEnv(result.data.env));
                setEnvDraftReady(true);
              });
            }}
          >
            {environmentQuery.isFetching ? 'Loading…' : 'Discard changes'}
          </button>
        </div>
      </div>

      <NotificationsCard />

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
              <dt>Agents</dt>
              <dd>
                <code>{system.data.agentsDir}</code>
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
            on the Context page.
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
            <li>No Run layer; rounds count executions and each workflow coordinator can retry one agent.</li>
            <li>
              External notifications are off by default and, once a channel (e.g. QQ email) is
              configured, send one-way alerts with a deep link back to Brook; actions always happen
              in Brook. There is no realtime collaboration, @mention, group chat, reminder, or
              action callback.
            </li>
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
