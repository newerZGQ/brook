import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { WorkerPreset } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useWorkerPresets, useWorkers } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  PageHeader,
  formatDateTime,
} from '../components';

export function WorkersPage() {
  const workers = useWorkers();
  const presets = useWorkerPresets();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [showDelete, setShowDelete] = useState<WorkerPreset | null>(null);
  const [error, setError] = useState<string | null>(null);

  const list = workers.data ?? [];
  const presetList = presets.data ?? [];
  const latestByName = new Map<string, string>();
  for (const worker of list) {
    if (!latestByName.has(worker.name)) latestByName.set(worker.name, worker.id);
  }

  const create = useMutation({
    mutationFn: () =>
      api<WorkerPreset>('/api/worker-presets', {
        method: 'POST',
        body: { name: newName.trim() },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['worker-presets'] });
      void queryClient.invalidateQueries({ queryKey: ['workers'] });
      setShowCreate(false);
      setNewName('');
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: () =>
      api<{ ok: boolean }>(
        `/api/worker-presets/${encodeURIComponent(showDelete?.name ?? '')}`,
        { method: 'DELETE', body: {} },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['worker-presets'] });
      void queryClient.invalidateQueries({ queryKey: ['workers'] });
      setShowDelete(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div>
      <PageHeader
        title="Workers"
        subtitle="Predefined worker names and the execution processes registered with this coordinator. Workflow agents select a worker name from these options; when several workers share a name, the most recent registration is preferred."
        actions={
          <button
            type="button"
            className="button primary"
            onClick={() => {
              setError(null);
              setNewName('');
              setShowCreate(true);
            }}
          >
            New worker preset
          </button>
        }
      />
      <div className="banner warning">
        This version trusts its local network. A worker receives the inputs and context of every
        attempt dispatched to it.
      </div>
      <ErrorBanner
        message={
          workers.error
            ? errorMessage(workers.error)
            : presets.error
              ? errorMessage(presets.error)
              : error
        }
      />

      <div className="card">
        <div className="card-head">
          <h3>Worker presets</h3>
          <span className="muted small">{presetList.length}</span>
        </div>
        {presets.isLoading ? (
          <Loading label="Loading worker presets…" />
        ) : presetList.length === 0 ? (
          <p className="muted small">
            No worker presets yet. Add a name such as <code>android</code> to make it
            selectable in workflows before a worker registers under that name.
          </p>
        ) : (
          <div className="card-list">
            {presetList.map((preset) => {
              const registrations = list.filter((worker) => worker.name === preset.name);
              const online = registrations.filter((worker) => worker.online).length;
              return (
                <div className="card" key={preset.name}>
                  <div className="project-card-head">
                    <div>
                      <div className="card-title">{preset.name}</div>
                      <div className="muted small">Predefined execution target</div>
                    </div>
                    <div className="button-row">
                      <span className={`pill ${online > 0 ? 'good' : 'muted'}`}>
                        {online > 0 ? `${online} online` : 'Waiting for a worker'}
                      </span>
                      <button
                        type="button"
                        className="button ghost"
                        onClick={() => {
                          setError(null);
                          setShowDelete(preset);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                  <dl className="definition-list">
                    <dt>Registrations</dt>
                    <dd>{registrations.length}</dd>
                    <dt>Latest registration</dt>
                    <dd>
                      {registrations[0]
                        ? formatDateTime(registrations[0].registeredAt)
                        : '—'}
                    </dd>
                  </dl>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-head">
          <h3>Registered workers</h3>
          <span className="muted small">{list.length}</span>
        </div>
        {workers.isLoading ? (
          <Loading label="Loading workers…" />
        ) : list.length === 0 ? (
          <EmptyState title="No workers">
            <p>The coordinator always provides the built-in local worker.</p>
          </EmptyState>
        ) : (
          <div className="card-list">
            {list.map((worker) => (
              <div className="card" key={worker.id}>
                <div className="project-card-head">
                  <div>
                    <div className="card-title">{worker.name}</div>
                    <div className="muted small">
                      {worker.local ? 'Built-in local worker' : 'Remote execution worker'}
                      {worker.version ? ` · ${worker.version}` : ''}
                      {!worker.local && latestByName.get(worker.name) === worker.id
                        ? ' · Most recent registration'
                        : ''}
                    </div>
                  </div>
                  <span className={`pill ${worker.online ? 'good' : 'muted'}`}>
                    {worker.online ? 'Online' : 'Offline'}
                  </span>
                </div>
                <dl className="definition-list">
                  <dt>Runtimes</dt>
                  <dd>
                    {worker.runtimes.length > 0
                      ? worker.runtimes.join(', ')
                      : 'None advertised'}
                  </dd>
                  <dt>Concurrency</dt>
                  <dd>
                    {worker.local
                      ? `${worker.concurrency} coordinator attempt slot${worker.concurrency === 1 ? '' : 's'}`
                      : `${worker.activeAttempts} active / ${worker.concurrency}`}
                  </dd>
                  <dt>Last seen</dt>
                  <dd>{worker.lastSeen ? formatDateTime(worker.lastSeen) : '—'}</dd>
                  <dt>Registered</dt>
                  <dd>{formatDateTime(worker.registeredAt)}</dd>
                </dl>
              </div>
            ))}
          </div>
        )}
      </div>

      {showCreate && (
        <Modal
          title="New worker preset"
          onClose={() => setShowCreate(false)}
          footer={
            <>
              <button
                type="button"
                className="button"
                onClick={() => setShowCreate(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={create.isPending || !newName.trim()}
                onClick={() => create.mutate()}
              >
                Create preset
              </button>
            </>
          }
        >
          <Field
            label="Worker name"
            hint="Lowercase letters, digits, and hyphens. This name can be selected in workflows before a worker registers under it."
          >
            <input
              value={newName}
              placeholder="android"
              autoFocus
              onChange={(event) => setNewName(event.target.value)}
            />
          </Field>
        </Modal>
      )}

      {showDelete && (
        <Modal
          title="Remove worker preset"
          onClose={() => setShowDelete(null)}
          footer={
            <>
              <button
                type="button"
                className="button"
                onClick={() => setShowDelete(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
              >
                Remove preset
              </button>
            </>
          }
        >
          <p>
            Remove <code>{showDelete.name}</code> from the workflow worker options?
            Existing workflows keep their configured name, and workers can still register
            with this name.
          </p>
        </Modal>
      )}
    </div>
  );
}
