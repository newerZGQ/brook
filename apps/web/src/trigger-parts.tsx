import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  describeOutcome,
  filterFieldLabel,
  filterOperatorLabel,
  formatDateTimeInZone,
  formatNextRun,
  githubEventLabel,
} from './trigger-format';
import {
  EmptyState,
  ErrorBanner,
  formatDateTime,
  Loading,
  Modal,
  ProjectStatusBadge,
  relativeTime,
  StatusIcon,
} from './components';
import {
  EditIcon,
  GitHubEventIcon,
  PauseIcon,
  PlayIcon,
  ScheduleIcon,
} from './icons';
import { errorMessage, isRevisionConflict } from './api';
import { useDeleteTrigger, useRunTriggerNow, useTriggerActivity } from './hooks';
import type { TriggerActivityPage, TriggerDetailView, TriggerSummaryView } from './types';

/** Config state of a trigger (`Enabled` / `Paused`), never a project status. */
export function TriggerStateBadge({ enabled }: { enabled: boolean }) {
  return (
    <span className={`pill trigger-state-badge ${enabled ? 'good' : 'muted'}`}>
      {enabled ? <PlayIcon size={12} /> : <PauseIcon size={12} />}
      <span>{enabled ? 'Enabled' : 'Paused'}</span>
    </span>
  );
}

export function TriggerKindLabel({ kind }: { kind: 'schedule' | 'github' }) {
  return (
    <span className="trigger-kind">
      {kind === 'schedule' ? <ScheduleIcon /> : <GitHubEventIcon />}
      <span>{kind === 'schedule' ? 'Schedule' : 'GitHub event'}</span>
    </span>
  );
}

function TargetText({
  trigger,
}: {
  trigger: Pick<TriggerSummaryView, 'target'>;
}) {
  const { type, id, name } = trigger.target;
  const label = type === 'workflow' ? 'Workflow' : 'Blueprint';
  const to = type === 'workflow' ? `/workflows/${id}` : `/blueprints/${id}`;
  if (name === null) return <span>{`${label} “${id}”`}</span>;
  return (
    <Link to={to}>{`${label} “${name}”`}</Link>
  );
}

function ConfigurationRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="config-row">
      <span className="config-label">{label}</span>
      <span className="config-value">{children}</span>
    </div>
  );
}

/** `Configuration` card (IX-4). */
export function ConfigurationCard({ trigger }: { trigger: TriggerDetailView }) {
  const [showAllFilters, setShowAllFilters] = useState(false);
  const github = trigger.kind_config.github;
  const filters = github?.filters ?? [];
  const visibleFilters = showAllFilters ? filters : filters.slice(0, 3);
  return (
    <div className="card">
      <div className="card-head">
        <h2>Configuration</h2>
        <Link to={`/triggers/${trigger.id}/edit`} className="button ghost small">
          <EditIcon />
          Edit trigger
        </Link>
      </div>
      <div className="config-rows">
        <ConfigurationRow label="Trigger type">
          <TriggerKindLabel kind={trigger.kind} />
        </ConfigurationRow>
        <ConfigurationRow label="Target">
          <TargetText trigger={trigger} />
        </ConfigurationRow>
        <ConfigurationRow label="Status">
          <TriggerStateBadge enabled={trigger.enabled} />
          <span className="muted small">
            {trigger.enabled ? 'Runs automatically.' : 'Paused triggers do not fire.'}
          </span>
        </ConfigurationRow>
        {trigger.kind === 'schedule' && trigger.schedule_summary && (
          <ConfigurationRow label="Schedule">{trigger.schedule_summary}</ConfigurationRow>
        )}
        {trigger.kind === 'github' && github && (
          <ConfigurationRow label="GitHub">
            <span>
              {`${github.repository || '—'} · ${githubEventLabel(github.event)} · ${
                github.action ?? 'Any action'
              }`}
            </span>
            <div className="github-filters-summary">
              {filters.length === 0 ? (
                <span className="muted small">No filters</span>
              ) : (
                <>
                  <span className="muted small">{`Filters: ${filters.length}`}</span>
                  <ul className="github-filters-list">
                    {visibleFilters.map((filter, index) => (
                      <li key={`${filter.field}-${filter.operator}-${index}`} className="small">
                        {`${filterFieldLabel(filter.field)} ${filterOperatorLabel(filter.operator)} ${
                          filter.value
                        }`}
                      </li>
                    ))}
                  </ul>
                  {filters.length > 3 && !showAllFilters && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => setShowAllFilters(true)}
                    >
                      {`Show all ${filters.length} filters`}
                    </button>
                  )}
                </>
              )}
            </div>
          </ConfigurationRow>
        )}
        <ConfigurationRow label="Next run">
          {formatNextRun({
            kind: trigger.kind,
            enabled: trigger.enabled,
            nextFireAt: trigger.next_fire_at,
            timezone: trigger.timezone,
            receivesEvents: trigger.receives_events,
          })}
        </ConfigurationRow>
        <ConfigurationRow label="Updated">
          <span className="muted small" title={formatDateTime(trigger.updated_at)}>
            {relativeTime(trigger.updated_at)}
          </span>
        </ConfigurationRow>
      </div>
    </div>
  );
}

const ACTIVITY_VIEWS: Array<{ value: 'all' | 'created' | 'not_run'; label: string }> = [
  { value: 'all', label: 'All activity' },
  { value: 'created', label: 'Created a project' },
  { value: 'not_run', label: 'Not run' },
];

/** `Activity` card (IX-5). */
export function ActivityCard({
  triggerId,
  onRunNow,
}: {
  triggerId: string;
  onRunNow: () => void;
}) {
  const [view, setView] = useState<'all' | 'created' | 'not_run'>('all');
  const [limit, setLimit] = useState(50);
  const query = useTriggerActivity(triggerId, { view, limit, offset: 0 });
  const page: TriggerActivityPage | undefined = query.data;
  const rows = page?.activity ?? [];

  return (
    <div className="card">
      <div className="card-head">
        <h2>Activity</h2>
        <select
          aria-label="Show"
          value={view}
          onChange={(event) => setView(event.target.value as 'all' | 'created' | 'not_run')}
        >
          {ACTIVITY_VIEWS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {query.isPending ? (
        <Loading label="Loading activity…" />
      ) : query.isError ? (
        <ErrorBanner
          message={errorMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : rows.length === 0 && view === 'all' ? (
        <EmptyState
          title="No activity yet"
          action={
            <button type="button" className="button primary" onClick={onRunNow}>
              Run now
            </button>
          }
        >
          <p>Nothing has fired yet. Use Run now to test this trigger without waiting.</p>
        </EmptyState>
      ) : rows.length === 0 ? (
        <p className="muted" role="status">
          No activity matches this filter.
        </p>
      ) : (
        <>
          <table className="responsive-table activity-table">
            <thead>
              <tr>
                <th>When</th>
                <th>Outcome</th>
                <th>Reason</th>
                <th>Project</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const outcome = describeOutcome(row.outcome, row.reason);
                return (
                  <tr key={row.id}>
                    <td data-label="When">
                      <div>{formatDateTime(row.at)}</div>
                      <div className="muted small">{relativeTime(row.at)}</div>
                    </td>
                    <td data-label="Outcome">
                      <span className="outcome">
                        <StatusIcon tone={outcome.tone}>{outcome.icon}</StatusIcon>
                        <span>{outcome.label}</span>
                      </span>
                    </td>
                    <td data-label="Reason">
                      <span className="activity-reason">{row.reason ?? '—'}</span>
                    </td>
                    <td data-label="Project">
                      {row.project_id && row.project_status ? (
                        <span className="activity-project">
                          <ProjectStatusBadge status={row.project_status} />
                          <Link to={`/projects/${row.project_id}`}>Open project</Link>
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {page?.has_more && limit < 500 && (
            <div className="card-foot">
              <button type="button" className="link-button" onClick={() => setLimit(500)}>
                View all
              </button>
            </div>
          )}
          {page?.has_more && limit >= 500 && (
            <div className="card-foot muted small">{`Showing 500 of ${page.total}`}</div>
          )}
        </>
      )}
    </div>
  );
}

export interface TriggerModalProps {
  trigger: Pick<TriggerSummaryView, 'id' | 'name' | 'enabled' | 'revision' | 'target'>;
  onClose: () => void;
  onDone?: (message: string, projectId?: string) => void;
}

/** Delete confirmation modal (IX-7). */
export function DeleteTriggerModal({ trigger, onClose, onDone }: TriggerModalProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const remove = useDeleteTrigger();

  const submit = () => {
    if (pending) return;
    setError(null);
    setPending(true);
    remove.mutate(
      { id: trigger.id, revision: trigger.revision },
      {
        onSuccess: () => {
          setPending(false);
          onDone?.('Trigger deleted.');
        },
        onError: (err) => {
          setPending(false);
          setError(errorMessage(err));
          const details = (err as { details?: { project_id?: unknown } }).details;
          setProjectId(typeof details?.project_id === 'string' ? details.project_id : null);
        },
      },
    );
  };

  return (
    <Modal
      title={`Delete “${trigger.name}”?`}
      onClose={() => {
        if (!pending) onClose();
      }}
      footer={
        <>
          <button
            type="button"
            className="button"
            data-autofocus
            onClick={onClose}
            disabled={pending}
          >
            Cancel
          </button>
          <button
            type="button"
            className="button danger"
            onClick={submit}
            disabled={pending}
            aria-busy={pending ? true : undefined}
          >
            {pending ? 'Deleting…' : 'Delete trigger'}
          </button>
        </>
      }
    >
      {error && (
        <ErrorBanner
          message={error}
          onRetry={submit}
          action={
            projectId ? <Link to={`/projects/${projectId}`}>Open project</Link> : undefined
          }
        />
      )}
      <p>Future runs stop immediately.</p>
      <p>Projects created by earlier runs are kept. Its activity history is deleted.</p>
      <p>This cannot be undone.</p>
    </Modal>
  );
}

/** `Run now` confirmation modal (IX-8). */
export function RunNowModal({ trigger, onClose, onDone }: TriggerModalProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRunTriggerNow(trigger.id);

  const submit = () => {
    if (pending) return;
    setError(null);
    setPending(true);
    run.mutate(
      { revision: trigger.revision },
      {
        onSuccess: (result) => {
          setPending(false);
          onDone?.('Run started.', result.project_id);
        },
        onError: (err) => {
          setPending(false);
          setError(isRevisionConflict(err) ? errorMessage(err) : errorMessage(err));
        },
      },
    );
  };

  return (
    <Modal
      title={`Run “${trigger.name}” now?`}
      onClose={() => {
        if (!pending) onClose();
      }}
      footer={
        <>
          <button
            type="button"
            className="button"
            data-autofocus
            onClick={onClose}
            disabled={pending}
          >
            Cancel
          </button>
          <button
            type="button"
            className="button primary"
            onClick={submit}
            disabled={pending}
            aria-busy={pending ? true : undefined}
          >
            {pending ? 'Starting…' : 'Run now'}
          </button>
        </>
      }
    >
      {error && <ErrorBanner message={error} onRetry={submit} />}
      {!trigger.enabled && (
        <div className="banner info">
          <span>This trigger is paused. Manual runs still create a project.</span>
        </div>
      )}
      <p>{`This creates a project from ${trigger.target.name ?? trigger.target.id} and starts it now.`}</p>
      <p>Triggered projects still wait for your approvals.</p>
    </Modal>
  );
}

export { formatDateTimeInZone };
