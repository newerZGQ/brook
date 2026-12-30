import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ContextPath, ContextUpdate, ContextView } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useContextView, useMcpServers } from '../hooks';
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
  const mcpServersQuery = useMcpServers();
  const queryClient = useQueryClient();

  const [envText, setEnvText] = useState('');
  const [paths, setPaths] = useState<ContextPath[]>([]);
  const [contextDraftReady, setContextDraftReady] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [contextFeedback, setContextFeedback] = useState<string | null>(null);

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

  const mcpEnvUsage = new Map<string, string[]>();
  for (const server of mcpServersQuery.data ?? []) {
    for (const key of server.envKeys) {
      mcpEnvUsage.set(key, [...(mcpEnvUsage.get(key) ?? []), server.name]);
    }
  }
  if (contextQuery.isLoading) return <Loading label="Loading context…" />;
  if (contextQuery.error) return <ErrorBanner message={errorMessage(contextQuery.error)} />;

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

  return (
    <div>
      <PageHeader
        title="Context"
        subtitle="Every path and environment variable agents and the Assistant can access."
      />
      <InfoBanner>
        Environment variables and paths apply to new agent attempts on this machine; read/write
        accessible paths are also used by the Assistant's native file and shell tools. Declared
        agent files are edited on each agent in the Agents tab.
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
          Existing absolute, non-symlink directories. Read/write paths are added to the runtime
          sandbox and become the DSH Assistant's writable roots; read-only paths are shared as
          context references. Remote workers keep their own Context.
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
