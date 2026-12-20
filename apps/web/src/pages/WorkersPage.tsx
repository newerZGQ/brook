import { useWorkers } from '../hooks';
import { EmptyState, ErrorBanner, Loading, PageHeader, formatDateTime } from '../components';

export function WorkersPage() {
  const workers = useWorkers();
  return (
    <div>
      <PageHeader
        title="Workers"
        subtitle="Execution processes registered with this coordinator. Workflow nodes choose a worker by name."
      />
      <div className="banner warning">
        This version trusts its local network. A worker receives the inputs and context of every
        attempt dispatched to it.
      </div>
      <ErrorBanner message={workers.error ? String((workers.error as Error).message) : null} />
      {workers.isLoading ? (
        <Loading label="Loading workers…" />
      ) : (workers.data ?? []).length === 0 ? (
        <EmptyState title="No workers">
          <p>The coordinator always provides the built-in local worker.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {(workers.data ?? []).map((worker) => (
            <div className="card" key={worker.name}>
              <div className="project-card-head">
                <div>
                  <div className="card-title">{worker.name}</div>
                  <div className="muted small">
                    {worker.local ? 'Built-in local worker' : 'Remote execution worker'}
                    {worker.version ? ` · ${worker.version}` : ''}
                  </div>
                </div>
                <span className={`pill ${worker.online ? 'good' : 'muted'}`}>
                  {worker.online ? 'Online' : 'Offline'}
                </span>
              </div>
              <dl className="definition-list">
                <dt>Runtimes</dt>
                <dd>{worker.runtimes.length > 0 ? worker.runtimes.join(', ') : 'None advertised'}</dd>
                <dt>Concurrency</dt>
                <dd>
                  {worker.local
                    ? `${worker.concurrency} coordinator attempt slot${worker.concurrency === 1 ? '' : 's'}`
                    : `${worker.activeAttempts} active / ${worker.concurrency}`}
                </dd>
                <dt>Last seen</dt>
                <dd>{worker.lastSeen ? formatDateTime(worker.lastSeen) : '—'}</dd>
              </dl>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
