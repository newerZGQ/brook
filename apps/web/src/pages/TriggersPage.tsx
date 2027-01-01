import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { errorMessage, isRevisionConflict } from '../api';
import { EmptyState, ErrorBanner, Loading, PageHeader, relativeTime } from '../components';
import { GitHubEventIcon, PauseIcon, PlayIcon, ScheduleIcon, TrashIcon } from '../icons';
import { OverflowMenu } from '../OverflowMenu';
import { describeOutcome, formatNextRun } from '../trigger-format';
import { DeleteTriggerModal, RunNowModal, TriggerStateBadge } from '../trigger-parts';
import { useSetTriggerEnabled, useTriggers } from '../hooks';
import type { TriggerSummaryView } from '../types';

interface FlashState {
  kind: 'success' | 'error';
  message: string;
  projectId?: string;
  conflict?: boolean;
}

function TriggerCard({
  trigger,
  receivesEvents,
  onFlash,
  onActionError,
  onModal,
}: {
  trigger: TriggerSummaryView;
  receivesEvents: boolean;
  onFlash: (flash: FlashState) => void;
  onActionError: (flash: FlashState) => void;
  onModal: (modal: { type: 'delete' | 'run'; trigger: TriggerSummaryView }) => void;
}) {
  const [pending, setPending] = useState(false);
  const setEnabled = useSetTriggerEnabled(trigger.id);

  const toggleEnabled = () => {
    if (pending) return;
    setPending(true);
    const target = !trigger.enabled;
    setEnabled.mutate(
      { enabled: target, revision: trigger.revision },
      {
        onSuccess: () => {
          setPending(false);
          onFlash({
            kind: 'success',
            message: target ? 'Trigger enabled.' : 'Trigger paused.',
          });
        },
        onError: (err) => {
          setPending(false);
          if (isRevisionConflict(err)) {
            onActionError({
              kind: 'error',
              message: 'This trigger changed elsewhere. Reload to get the latest version.',
              conflict: true,
            });
            return;
          }
          onActionError({
            kind: 'error',
            message: `${target ? 'Could not enable the trigger.' : 'Could not pause the trigger.'} ${errorMessage(
              err,
            )}`,
          });
        },
      },
    );
  };

  const last = trigger.last_activity;
  const nextRun = formatNextRun({
    kind: trigger.kind,
    enabled: trigger.enabled,
    nextFireAt: trigger.next_fire_at,
    timezone: trigger.timezone,
    receivesEvents,
  });

  return (
    <div className="card trigger-card">
      <div className="card-head">
        <div className="trigger-card-heading">
          <span className="trigger-kind">
            {trigger.kind === 'schedule' ? <ScheduleIcon /> : <GitHubEventIcon />}
          </span>
          <Link to={`/triggers/${trigger.id}`} className="card-title">
            {trigger.name}
          </Link>
          <span className="muted small">{trigger.kind === 'schedule' ? 'Schedule' : 'GitHub event'}</span>
        </div>
        <TriggerStateBadge enabled={trigger.enabled} />
      </div>

      <div className="trigger-card-meta muted small">
        <span>
          Target:{' '}
          {trigger.target.name === null ? (
            `${trigger.target.type === 'workflow' ? 'Workflow' : 'Blueprint'} “${trigger.target.id}”`
          ) : (
            <Link
              to={
                trigger.target.type === 'workflow'
                  ? `/workflows/${trigger.target.id}`
                  : `/blueprints/${trigger.target.id}`
              }
            >
              {`${trigger.target.type === 'workflow' ? 'Workflow' : 'Blueprint'} “${trigger.target.name}”`}
            </Link>
          )}
        </span>
      </div>

      <div className="next-run small">
        {trigger.kind === 'github' ? nextRun : `Next run: ${nextRun}`}
      </div>

      <div className="muted small">
        {last
          ? `Last activity: ${describeOutcome(last.outcome, last.reason).label} · ${relativeTime(last.at)}`
          : 'No activity yet'}
      </div>

      <div className="trigger-card-actions">
        <Link to={`/triggers/${trigger.id}/edit`} className="button ghost small">
          Edit trigger
        </Link>
        <OverflowMenu
          label={`More actions for ${trigger.name}`}
          title="More actions"
          items={[
            {
              id: 'run',
              label: 'Run now',
              icon: <PlayIcon />,
              onSelect: () => onModal({ type: 'run', trigger }),
            },
            {
              id: 'toggle',
              label: trigger.enabled ? 'Pause trigger' : 'Enable trigger',
              icon: trigger.enabled ? <PauseIcon /> : <PlayIcon />,
              disabled: pending,
              onSelect: toggleEnabled,
            },
            {
              id: 'delete',
              label: 'Delete trigger',
              icon: <TrashIcon />,
              danger: true,
              onSelect: () => onModal({ type: 'delete', trigger }),
            },
          ]}
        />
      </div>
    </div>
  );
}

/** `/triggers` list page (IX-1). */
export function TriggersPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const query = useTriggers();
  const [flash, setFlash] = useState<FlashState | null>(null);
  const [actionError, setActionError] = useState<FlashState | null>(null);
  const [listErrorDismissed, setListErrorDismissed] = useState(false);
  const [modal, setModal] = useState<{ type: 'delete' | 'run'; trigger: TriggerSummaryView } | null>(
    null,
  );

  // A delete finished on another page and handed the confirmation over.
  useEffect(() => {
    const state = location.state as { flash?: unknown } | null;
    if (state && typeof state.flash === 'string') {
      setFlash({ kind: 'success', message: state.flash });
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.state, location.pathname, navigate]);

  const newTrigger = () => navigate('/triggers/new');

  return (
    <div className="trigger-page">
      <PageHeader
        title="Triggers"
        subtitle="Start a project from a schedule or a GitHub event."
        actions={
          <button type="button" className="button primary" onClick={newTrigger}>
            New trigger
          </button>
        }
      />

      {flash && (
        <div className={`banner ${flash.kind === 'success' ? 'success' : 'error'}`} role="status">
          <span>
            {flash.message}{' '}
            {flash.projectId && (
              <Link to={`/projects/${flash.projectId}`}>Open project</Link>
            )}
          </span>
        </div>
      )}

      {actionError && (
        <ErrorBanner
          message={actionError.message}
          onDismiss={() => setActionError(null)}
          {...(actionError.conflict
            ? {
                action: (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      setActionError(null);
                      void query.refetch();
                    }}
                  >
                    Reload
                  </button>
                ),
              }
            : {})}
        />
      )}

      {query.isPending ? (
        <Loading label="Loading triggers…" />
      ) : query.isError ? (
        listErrorDismissed ? null : (
          <ErrorBanner
            message={errorMessage(query.error)}
            onRetry={() => void query.refetch()}
            onDismiss={() => setListErrorDismissed(true)}
          />
        )
      ) : query.data.triggers.length === 0 ? (
        <EmptyState
          title="No triggers yet"
          action={
            <button type="button" className="button primary" onClick={newTrigger}>
              New trigger
            </button>
          }
        >
          <p>Triggers start a project automatically — on a schedule, or when a GitHub event arrives.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {query.data.triggers.map((trigger) => (
            <TriggerCard
              key={trigger.id}
              trigger={trigger}
              receivesEvents={query.data.meta.receives_events}
              onFlash={(next) => {
                setActionError(null);
                setFlash(next);
              }}
              onActionError={(next) => {
                setFlash(null);
                setActionError(next);
              }}
              onModal={setModal}
            />
          ))}
        </div>
      )}

      {modal?.type === 'delete' && (
        <DeleteTriggerModal
          trigger={modal.trigger}
          onClose={() => setModal(null)}
          onDone={(message) => {
            setModal(null);
            setFlash({ kind: 'success', message });
            void query.refetch();
          }}
        />
      )}
      {modal?.type === 'run' && (
        <RunNowModal
          trigger={modal.trigger}
          onClose={() => setModal(null)}
          onDone={(message, projectId) => {
            setModal(null);
            setFlash({ kind: 'success', message, ...(projectId ? { projectId } : {}) });
            void query.refetch();
          }}
        />
      )}
    </div>
  );
}
