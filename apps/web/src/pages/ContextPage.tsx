import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  AgentDefinition,
  ContextPath,
  ContextUpdate,
  ContextView,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useAgent, useAgents, useAgentSettings, useContextView, useMcpServers } from '../hooks';
import { AgentFilesEditor } from '../agent-files-editor';
import {
  ErrorBanner,
  Field,
  InfoBanner,
  Loading,
  PageHeader,
} from '../components';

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

export function ContextPage() {
  const contextQuery = useContextView();
  const agentsQuery = useAgents();
  const settingsQuery = useAgentSettings();
  const mcpServersQuery = useMcpServers();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedAgentId = searchParams.get('agent') ?? '';
  const agentQuery = useAgent(selectedAgentId);

  const [envText, setEnvText] = useState('');
  const [paths, setPaths] = useState<ContextPath[]>([]);
  const [contextDraftReady, setContextDraftReady] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [contextFeedback, setContextFeedback] = useState<string | null>(null);
  const [agentDraft, setAgentDraft] = useState<AgentDefinition | null>(null);
  const [agentDirty, setAgentDirty] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentFeedback, setAgentFeedback] = useState<string | null>(null);
  const [loadedAgentRevision, setLoadedAgentRevision] = useState<number | null>(null);
  const [assistantPaths, setAssistantPaths] = useState<Record<string, string>>({});
  const [assistantPathsReady, setAssistantPathsReady] = useState(false);

  const applyContextDraft = (view: ContextView) => {
    setEnvText(serializeEnv(view.env));
    setPaths(view.paths.map((entry) => ({ ...entry })));
  };

  const pathsPayload = () =>
    paths
      .map((entry) => ({
        ...entry,
        path: entry.path.trim(),
        desc: entry.desc.trim(),
      }))
      .filter((entry) => entry.path.length > 0);

  useEffect(() => {
    if (!contextQuery.data || contextDraftReady) return;
    applyContextDraft(contextQuery.data);
    setContextDraftReady(true);
  }, [contextQuery.data, contextDraftReady]);

  useEffect(() => {
    const agent = agentQuery.data;
    if (!agent) return;
    if (loadedAgentRevision === agent.revision && agentDraft) return;
    setAgentDraft(structuredClone(agent));
    setLoadedAgentRevision(agent.revision);
    setAgentDirty(false);
    setAgentError(null);
    setAgentFeedback(null);
  }, [agentQuery.data, agentDraft, loadedAgentRevision]);

  useEffect(() => {
    if (!settingsQuery.data || assistantPathsReady) return;
    const next: Record<string, string> = {};
    for (const runtime of settingsQuery.data.runtimes) {
      if (runtime.adapter !== 'builtin:dsh') continue;
      const options = runtime.options as Record<string, unknown>;
      const roots = Array.isArray(options.conversationWritableRoots)
        ? options.conversationWritableRoots.filter(
            (value): value is string => typeof value === 'string',
          )
        : [];
      next[runtime.id] = roots.join('\n');
    }
    setAssistantPaths(next);
    setAssistantPathsReady(true);
  }, [settingsQuery.data, assistantPathsReady]);

  const saveContext = useMutation({
    mutationFn: (update: ContextUpdate) =>
      api<ContextView>('/api/context', { method: 'PUT', body: update }),
    onSuccess: (saved) => {
      setContextError(null);
      setContextFeedback('Context saved. New attempts use the updated environment, paths, and files.');
      // Apply the saved view directly. Resetting the draft-ready flag before
      // the refetch resolves would make the effect copy the stale cached view
      // over the draft that was just saved, so the UI would keep showing the
      // old paths and environment.
      applyContextDraft(saved);
      setContextDraftReady(true);
      queryClient.setQueryData(['context'], saved);
      void queryClient.invalidateQueries({ queryKey: ['context'] });
    },
    onError: (err) => {
      setContextFeedback(null);
      setContextError(errorMessage(err));
    },
  });

  const savePaths = useMutation({
    mutationFn: () =>
      api<ContextView>('/api/context', {
        method: 'PUT',
        body: { paths: pathsPayload() },
      }),
    onSuccess: (saved) => {
      setContextError(null);
      setContextFeedback('Accessible paths saved. New attempts use the updated paths.');
      setPaths(saved.paths.map((entry) => ({ ...entry })));
      setContextDraftReady(true);
      queryClient.setQueryData(['context'], saved);
      void queryClient.invalidateQueries({ queryKey: ['context'] });
    },
    onError: (err) => {
      setContextFeedback(null);
      setContextError(errorMessage(err));
    },
  });

  const saveAssistantPaths = useMutation({
    mutationFn: () =>
      api('/api/agent-settings', {
        method: 'PUT',
        body: {
          runtimes: Object.entries(assistantPaths).map(([id, text]) => {
            const roots = text
              .split(/\r?\n/)
              .map((value) => value.trim())
              .filter(Boolean);
            return {
              id,
              conversationWritableRoots: roots.length > 0 ? roots : null,
            };
          }),
          profiles: [],
        },
      }),
    onSuccess: () => {
      setContextError(null);
      setContextFeedback('Assistant context paths saved.');
      void queryClient.invalidateQueries({ queryKey: ['agent-settings'] });
    },
    onError: (err) => {
      setContextFeedback(null);
      setContextError(errorMessage(err));
    },
  });

  const saveAgent = useMutation({
    mutationFn: (agent: AgentDefinition) =>
      api<AgentDefinition>(`/api/agents/${encodeURIComponent(agent.id)}`, {
        method: 'PUT',
        body: agent,
        ifMatch: loadedAgentRevision ?? agent.revision,
      }),
    onSuccess: (saved) => {
      setAgentError(null);
      setAgentFeedback('Agent files saved.');
      setAgentDirty(false);
      setLoadedAgentRevision(saved.revision);
      setAgentDraft((current) => (current ? { ...current, revision: saved.revision } : current));
      queryClient.setQueryData(['library-agent', saved.id], saved);
      void queryClient.invalidateQueries({ queryKey: ['context'] });
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (err) => {
      setAgentFeedback(null);
      setAgentError(errorMessage(err));
    },
  });

  const agents = agentsQuery.data ?? [];
  const mcpEnvUsage = new Map<string, string[]>();
  for (const server of mcpServersQuery.data ?? []) {
    for (const key of server.envKeys) {
      mcpEnvUsage.set(key, [...(mcpEnvUsage.get(key) ?? []), server.name]);
    }
  }
  const view = contextQuery.data;
  const selectedAgentSummary = useMemo(
    () => agents.find((agent) => agent.id === selectedAgentId) ?? null,
    [agents, selectedAgentId],
  );

  if (contextQuery.isLoading || agentsQuery.isLoading) {
    return <Loading label="Loading context…" />;
  }
  if (contextQuery.error) return <ErrorBanner message={errorMessage(contextQuery.error)} />;
  if (agentsQuery.error) return <ErrorBanner message={errorMessage(agentsQuery.error)} />;

  const selectAgent = (agentId: string) => {
    const next = new URLSearchParams(searchParams);
    if (agentId) next.set('agent', agentId);
    else next.delete('agent');
    setSearchParams(next, { replace: true });
  };

  const addPath = () => {
    setPaths((current) => [...current, { path: '', access: 'write', desc: '' }]);
    setContextFeedback(null);
  };

  const updatePath = (index: number, patch: Partial<ContextPath>) => {
    setPaths((current) =>
      current.map((entry, currentIndex) =>
        currentIndex === index ? { ...entry, ...patch } : entry,
      ),
    );
    setContextFeedback(null);
  };

  const removePath = (index: number) => {
    setPaths((current) => current.filter((_entry, currentIndex) => currentIndex !== index));
    setContextFeedback(null);
  };

  const save = () => {
    setContextError(null);
    setContextFeedback(null);
    let env: Record<string, string>;
    try {
      env = parseEnvText(envText);
    } catch (err) {
      setContextError(errorMessage(err));
      return;
    }
    saveContext.mutate({
      env,
      paths: pathsPayload(),
    });
  };

  const totalFiles = view?.agents.reduce((count, agent) => count + agent.files.length, 0) ?? 0;

  return (
    <div>
      <PageHeader
        title="Context"
        subtitle="Every path, file, and environment variable agents can access."
      />
      <InfoBanner>
        Environment variables and paths apply to new agent attempts on this machine. File
        declarations are saved on each agent and are visible to AI prompts, readiness checks, and
        output validation. {totalFiles} file{totalFiles === 1 ? '' : 's'} across {agents.length}{' '}
        agent{agents.length === 1 ? '' : 's'}.
      </InfoBanner>
      <ErrorBanner message={contextError} onDismiss={() => setContextError(null)} />
      {contextFeedback && <div className="banner success">{contextFeedback}</div>}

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
        <Field label="Variables">
          <textarea
            className="mono-textarea"
            rows={8}
            spellCheck={false}
            value={envText}
            placeholder={'API_BASE=https://example.com\nMY_TOKEN=replace-me'}
            onChange={(event) => {
              setEnvText(event.target.value);
              setContextFeedback(null);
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
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Accessible paths</h2>
          <span className="muted small">Outside the project workspace</span>
        </div>
        <p className="muted small">
          Existing absolute directories. Read/write paths are added to the runtime sandbox; read-only
          paths are shared as context references. Remote workers keep their own Context.
        </p>
        {paths.length === 0 ? (
          <p className="muted small writable-root-empty">No paths configured.</p>
        ) : (
          <div className="writable-root-list">
            {paths.map((entry, index) => (
              <div className="writable-root-row context-path-row" key={index}>
                <Field label="Path">
                  <input
                    value={entry.path}
                    placeholder="/Users/you/repo"
                    onChange={(event) => updatePath(index, { path: event.target.value })}
                  />
                </Field>
                <Field label="Access">
                  <select
                    value={entry.access}
                    onChange={(event) =>
                      updatePath(index, { access: event.target.value as ContextPath['access'] })
                    }
                  >
                    <option value="read">Read only</option>
                    <option value="write">Read / write</option>
                  </select>
                </Field>
                <Field label="Description">
                  <input
                    value={entry.desc}
                    placeholder="Optional description"
                    onChange={(event) => updatePath(index, { desc: event.target.value })}
                  />
                </Field>
                <button
                  type="button"
                  className="button danger small"
                  onClick={() => removePath(index)}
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
            disabled={paths.length >= 64}
            onClick={addPath}
          >
            Add path
          </button>
          <button
            type="button"
            className="button primary small"
            disabled={savePaths.isPending || saveContext.isPending}
            onClick={() => savePaths.mutate()}
          >
            {savePaths.isPending ? 'Saving…' : 'Save paths'}
          </button>
        </div>
      </div>

      {Object.keys(assistantPaths).length > 0 && (
        <div className="card">
          <div className="card-head">
            <h2>Assistant paths</h2>
            <span className="muted small">DSH conversation runtimes</span>
          </div>
          <p className="muted small">
            Existing absolute directories the DSH assistant may write to when native file and shell
            tools are enabled. One per line. Leave empty to keep native tools disabled for that
            runtime.
          </p>
          {Object.entries(assistantPaths).map(([runtimeId, value]) => (
            <Field label={runtimeId} key={runtimeId}>
              <textarea
                rows={3}
                value={value}
                placeholder={'/Users/you/project\n/Users/you/notes'}
                onChange={(event) => {
                  setAssistantPaths((current) => ({
                    ...current,
                    [runtimeId]: event.target.value,
                  }));
                  setContextFeedback(null);
                }}
              />
            </Field>
          ))}
          <div className="button-row">
            <button
              type="button"
              className="button small"
              disabled={saveAssistantPaths.isPending}
              onClick={() => saveAssistantPaths.mutate()}
            >
              {saveAssistantPaths.isPending ? 'Saving…' : 'Save assistant paths'}
            </button>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <h2>Agent files</h2>
          <span className="muted small">Workspace paths agents can access</span>
        </div>
        <p className="muted small">
          Inputs, outputs, string parameter files, and transfer paths are declared per agent. Choose
          an agent to edit its accessible files.
        </p>
        <div className="context-agents-layout">
          <div className="context-agent-list">
            {(view?.agents ?? []).map((agent) => (
              <button
                type="button"
                key={agent.id}
                className={`context-agent-row${agent.id === selectedAgentId ? ' selected' : ''}`}
                onClick={() => selectAgent(agent.id)}
              >
                <span className="context-agent-name">{agent.name}</span>
                <span className="muted small">
                  {agent.files.length} file{agent.files.length === 1 ? '' : 's'}
                </span>
              </button>
            ))}
            {(view?.agents ?? []).length === 0 && (
              <p className="muted small">No agents yet. Create one in Agents.</p>
            )}
          </div>
          <div className="context-agent-editor">
            {!selectedAgentId ? (
              <p className="muted">
                Select an agent to view and edit its accessible files.
              </p>
            ) : !selectedAgentSummary ? (
              <p className="muted">Agent not found.</p>
            ) : agentQuery.isLoading ? (
              <Loading label="Loading agent files…" />
            ) : agentQuery.error ? (
              <ErrorBanner message={errorMessage(agentQuery.error)} />
            ) : agentDraft ? (
              <>
                <div className="card-head">
                  <div>
                    <h3>{agentDraft.name}</h3>
                    <div className="muted small">
                      Revision {agentDraft.revision} · <Link to={`/agents/${encodeURIComponent(agentDraft.id)}`}>Open agent</Link>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="button primary small"
                    disabled={saveAgent.isPending || !agentDirty}
                    onClick={() => saveAgent.mutate(agentDraft)}
                  >
                    {saveAgent.isPending ? 'Saving…' : 'Save agent files'}
                  </button>
                </div>
                <ErrorBanner message={agentError} onDismiss={() => setAgentError(null)} />
                {agentFeedback && <div className="banner success">{agentFeedback}</div>}
                <AgentFilesEditor
                  agent={agentDraft}
                  onChange={(next) => {
                    setAgentDraft(next);
                    setAgentDirty(true);
                    setAgentFeedback(null);
                  }}
                />
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="button-row settings-actions">
        <button
          type="button"
          className="button primary"
          disabled={saveContext.isPending}
          onClick={save}
        >
          {saveContext.isPending ? 'Saving…' : 'Save context'}
        </button>
        <button
          type="button"
          className="button"
          disabled={saveContext.isPending || contextQuery.isFetching}
          onClick={() => {
            setContextError(null);
            setContextFeedback(null);
            void contextQuery.refetch().then((result) => {
              if (!result.data) return;
              applyContextDraft(result.data);
              setContextDraftReady(true);
            });
          }}
        >
          {contextQuery.isFetching ? 'Loading…' : 'Discard changes'}
        </button>
      </div>
    </div>
  );
}
