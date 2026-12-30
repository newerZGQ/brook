import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  AppDataLocationInfo,
  ContextPath,
  ContextUpdate,
  ContextView,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useContextView, useSystem } from '../hooks';
import {
  ErrorBanner,
  Field,
  InfoBanner,
  Loading,
  PageHeader,
} from '../components';

export function ContextPage() {
  const contextQuery = useContextView();
  const system = useSystem();
  const queryClient = useQueryClient();

  const [prompt, setPrompt] = useState('');
  const [paths, setPaths] = useState<ContextPath[]>([]);
  const [contextDraftReady, setContextDraftReady] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [contextFeedback, setContextFeedback] = useState<string | null>(null);
  const [locationDraft, setLocationDraft] = useState<string | null>(null);
  const [copyLocationData, setCopyLocationData] = useState(true);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [locationFeedback, setLocationFeedback] = useState<string | null>(null);
  const location = system.data?.appDataLocation;

  const applyContextDraft = (view: ContextView) => {
    setPrompt(view.prompt);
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
    if (location && locationDraft === null) setLocationDraft(location.configuredAppDataDir);
  }, [location, locationDraft]);

  const saveContext = useMutation({
    mutationFn: (update: ContextUpdate) =>
      api<ContextView>('/api/context', { method: 'PUT', body: update }),
    onSuccess: (saved) => {
      setContextError(null);
      setContextFeedback('Context saved. New attempts and Assistant turns use it.');
      // Apply the saved view directly. Resetting the draft-ready flag before
      // the refetch resolves would make the effect copy the stale cached view
      // over the draft that was just saved, so the UI would keep showing the
      // old paths and prompt.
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
    saveContext.mutate({
      prompt,
      paths: pathsPayload(),
    });
  };

  return (
    <div>
      <PageHeader
        title="Context"
        subtitle="The core prompt, accessible paths, and application data shared with every agent and the Assistant."
      />
      <InfoBanner>
        The prompt tells every AI interaction what this Brook instance is for. Accessible paths
        apply to new agent attempts on this machine and the Assistant's native file and shell
        tools. Agent files are edited on each agent in the Agents tab.
      </InfoBanner>
      <ErrorBanner message={contextError} onDismiss={() => setContextError(null)} />
      {contextFeedback && <div className="banner success">{contextFeedback}</div>}

      <div className="card">
        <div className="card-head">
          <h2>Instance prompt</h2>
          <span className="muted small">Shared with every AI interaction</span>
        </div>
        <p className="muted small">
          Describe the core function of this Brook instance, for example: continuously improve
          the requirements and features of a code repository. The prompt is added to workflow
          agent attempts and defines the Assistant conversation's function and scope.
        </p>
        <Field label="Prompt">
          <textarea
            className="mono-textarea"
            rows={10}
            spellCheck={false}
            value={prompt}
            placeholder="Continuously improve the requirements and features of the team repository."
            onChange={(event) => {
              setPrompt(event.target.value);
              setContextFeedback(null);
            }}
          />
        </Field>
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
    </div>
  );
}
