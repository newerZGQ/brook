import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { errorMessage, isRevisionConflict } from '../api';
import { EmptyState, ErrorBanner, Loading, PageHeader } from '../components';
import { BackIcon, PauseIcon, PlayIcon, TrashIcon } from '../icons';
import { OverflowMenu } from '../OverflowMenu';
import { useSetTriggerEnabled, useTrigger } from '../hooks';
import { ActivityCard, ConfigurationCard, DeleteTriggerModal, RunNowModal } from '../trigger-parts';

interface FlashState {
  kind: 'success' | 'error';
  message: string;
  projectId?: string;
  conflict?: boolean;
}

/** `/triggers/:triggerId` detail page (IX-2 / IX-4 / IX-5). */
export function TriggerDetailPage() {
  const { triggerId = '' } = useParams<{ triggerId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const query = useTrigger(triggerId);
  const setEnabled = useSetTriggerEnabled(triggerId);
  const [flash, setFlash] = useState<FlashState | null>(null);
  const [actionError, setActionError] = useState<FlashState | null>(null);
  const [modal, setModal] = useState<'delete' | 'run' | null>(null);
  const [pending, setPending] = useState(false);
  const [errorDismissed, setErrorDismissed] = useState(false);

  // Navigation folded a success message (created / saved) into location state.
  useEffect(() => {
    const state = location.state as { flash?: unknown } | null;
    if (state && typeof state.flash === 'string') {
      setFlash({ kind: 'success', message: state.flash });
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.state, location.pathname, navigate]);

  const status = (query.error as { status?: number } | null)?.status;
  const notFound = query.isError && status === 404;

  const toggleEnabled = () => {
    if (!query.data || pending) return;
    const target = !query.data.enabled;
    setPending(true);
    setEnabled.mutate(
      { enabled: target, revision: query.data.revision },
      {
        onSuccess: () => {
          setPending(false);
          setActionError(null);
          setFlash({
            kind: 'success',
            message: target
              ? 'Trigger enabled.'
              : 'Trigger paused. It will not fire until you enable it again.',
          });
        },
        onError: (err) => {
          setPending(false);
          setFlash(null);
          if (isRevisionConflict(err)) {
            setActionError({
              kind: 'error',
              message: 'This trigger changed elsewhere. Reload to get the latest version.',
              conflict: true,
            });
            return;
          }
          setActionError({
            kind: 'error',
            message: `${target ? 'Could not enable the trigger.' : 'Could not pause the trigger.'} ${errorMessage(
              err,
            )}`,
          });
        },
      },
    );
  };

  if (query.isPending) {
    return (
      <div className="trigger-page">
        <PageHeader
          breadcrumb={
            <Link to="/triggers" aria-label="Back to triggers" title="Back to triggers">
              <BackIcon /> Triggers
            </Link>
          }
          title="Trigger"
        />
        <Loading label="Loading trigger…" />
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="trigger-page">
        <PageHeader
          breadcrumb={
            <Link to="/triggers" aria-label="Back to triggers" title="Back to triggers">
              <BackIcon /> Triggers
            </Link>
          }
          title="Trigger not found"
        />
        <EmptyState
          title="Trigger not found"
          action={
            <Link to="/triggers" className="button primary">
              Back to triggers
            </Link>
          }
        >
          <p>This trigger may have been deleted.</p>
        </EmptyState>
      </div>
    );
  }

  if (query.isError || !query.data) {
    return (
      <div className="trigger-page">
        <PageHeader
          breadcrumb={
            <Link to="/triggers" aria-label="Back to triggers" title="Back to triggers">
              <BackIcon /> Triggers
            </Link>
          }
          title="Trigger"
        />
        {!errorDismissed && (
          <ErrorBanner
            message={errorMessage(query.error)}
            onRetry={() => void query.refetch()}
            onDismiss={() => setErrorDismissed(true)}
          />
        )}
      </div>
    );
  }

  const trigger = query.data;

  return (
    <div className="trigger-page">
      <PageHeader
        breadcrumb={
          <Link to="/triggers" aria-label="Back to triggers" title="Back to triggers">
            <BackIcon /> Triggers
          </Link>
        }
        title={trigger.name}
        actions={
          <>
            <button type="button" className="button primary" onClick={() => setModal('run')}>
              Run now
            </button>
            <OverflowMenu
              label={`More actions for ${trigger.name}`}
              title="More actions"
              items={[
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
                  onSelect: () => setModal('delete'),
                },
              ]}
            />
          </>
        }
      />

      {flash && (
        <div className="banner success" role="status">
          <span>
            {flash.message}{' '}
            {flash.projectId && <Link to={`/projects/${flash.projectId}`}>Open project</Link>}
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

      <ConfigurationCard trigger={trigger} />
      <ActivityCard triggerId={trigger.id} onRunNow={() => setModal('run')} />

      {modal === 'delete' && (
        <DeleteTriggerModal
          trigger={trigger}
          onClose={() => setModal(null)}
          onDone={(message) => {
            setModal(null);
            navigate('/triggers', { state: { flash: message } });
          }}
        />
      )}
      {modal === 'run' && (
        <RunNowModal
          trigger={trigger}
          onClose={() => setModal(null)}
          onDone={(message, projectId) => {
            setModal(null);
            setActionError(null);
            setFlash({ kind: 'success', message, ...(projectId ? { projectId } : {}) });
            void query.refetch();
          }}
        />
      )}
    </div>
  );
}
