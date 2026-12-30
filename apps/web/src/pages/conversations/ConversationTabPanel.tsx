import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ConversationDetail, ConversationTargetKind } from '@brook/contracts';
import { errorMessage } from '../../api';
import { ErrorBanner, Loading, relativeTime } from '../../components';
import {
  useClearConversationTarget,
  useComponent,
  useComponents,
  useConversation,
  useProjects,
  useSetConversationTarget,
} from '../../hooks';
import { RecommendationCard } from './RecommendationCard';
import { componentEditorPath, targetKindLabel } from './componentMeta';

interface TargetOption {
  key: string;
  kind: ConversationTargetKind;
  id: string;
  label: string;
}

export function ConversationTabPanel({ conversationId }: { conversationId?: string }) {
  if (!conversationId) {
    return <p className="muted small">Select a conversation to see its bound target.</p>;
  }
  return <ConversationTabContent conversationId={conversationId} />;
}

function ConversationTabContent({ conversationId }: { conversationId: string }) {
  const conversationQuery = useConversation(conversationId);
  const workflows = useComponents({ type: 'workflow' });
  const blueprints = useComponents({ type: 'blueprint' });
  const projectsQuery = useProjects();
  const setTarget = useSetConversationTarget(conversationId);
  const clearTarget = useClearConversationTarget(conversationId);
  const [selected, setSelected] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  const conversation = conversationQuery.data;
  const target = conversation?.target ?? null;
  const targetComponent = useComponent(target?.kind ?? 'workflow', target?.id ?? null);

  const options = useMemo<TargetOption[]>(() => {
    const out: TargetOption[] = [];
    for (const component of workflows.data?.components ?? []) {
      if (component.type === 'workflow' && component.valid) {
        out.push({
          key: `workflow:${component.id}`,
          kind: 'workflow',
          id: component.id,
          label: `Workflow · ${component.name}`,
        });
      }
    }
    for (const component of blueprints.data?.components ?? []) {
      if (component.type === 'blueprint' && component.valid) {
        out.push({
          key: `blueprint:${component.id}`,
          kind: 'blueprint',
          id: component.id,
          label: `Blueprint · ${component.name}`,
        });
      }
    }
    return out;
  }, [workflows.data, blueprints.data]);

  if (conversationQuery.isLoading) return <Loading label="Loading conversation…" />;
  if (conversationQuery.isError) {
    return <ErrorBanner message={errorMessage(conversationQuery.error)} />;
  }
  if (!conversation) return null;

  const unavailable =
    !!target &&
    (targetComponent.isError ||
      (targetComponent.data &&
        (targetComponent.data.type === 'workflow' ||
          targetComponent.data.type === 'blueprint') &&
        !targetComponent.data.validation.valid));

  const bindSelected = () => {
    const option = options.find((item) => item.key === selected);
    if (!option) return;
    setActionError(null);
    setTarget.mutate(
      { kind: option.kind, id: option.id, source: 'manual' },
      { onError: (err) => setActionError(errorMessage(err)) },
    );
  };

  return (
    <div className="sidebar-tab-panel">
      <ErrorBanner message={actionError} onDismiss={() => setActionError(null)} />

      <section className="sidebar-section" aria-label="Execution target">
        <h3>Execution target</h3>
        {target ? (
          <>
            <div className="target-card">
              <span className="badge badge-kind">{targetKindLabel(target.kind)}</span>
              <strong>{target.name}</strong>
              <span className="muted small">rev {target.revision}</span>
              {unavailable ? (
                <span className="badge status-failed">Unavailable</span>
              ) : (
                <span className="badge status-passed">Valid</span>
              )}
            </div>
            {unavailable ? (
              <p className="muted small">
                This target is no longer valid or was removed. Pick another Workflow or Blueprint.
              </p>
            ) : null}
            <div className="sidebar-actions">
              <Link
                className="button small"
                to={componentEditorPath(target.kind, target.id)}
              >
                Open in editor
              </Link>
              <button
                type="button"
                className="button small"
                disabled={clearTarget.isPending}
                onClick={() => {
                  setActionError(null);
                  clearTarget.mutate(undefined, {
                    onError: (err) => setActionError(errorMessage(err)),
                  });
                }}
              >
                {clearTarget.isPending ? 'Removing…' : 'Unbind'}
              </button>
            </div>
          </>
        ) : (
          <>
            <p>
              <span className="badge status-not_run">Unbound</span>
            </p>
            <p className="muted small">
              Bind a valid Workflow or Blueprint to run work from this conversation.
            </p>
          </>
        )}

        <div className="target-selector">
          <label className="muted small" htmlFor="conversation-target-select">
            {target ? 'Change target' : 'Set target'}
          </label>
          <select
            id="conversation-target-select"
            value={selected}
            disabled={workflows.isLoading || blueprints.isLoading}
            onChange={(event) => setSelected(event.target.value)}
          >
            <option value="">Select a valid Workflow or Blueprint…</option>
            {options.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="button small primary"
            disabled={!selected || setTarget.isPending}
            onClick={bindSelected}
          >
            {setTarget.isPending ? 'Binding…' : target ? 'Rebind' : 'Bind'}
          </button>
        </div>
      </section>

      {conversation.open_recommendation ? (
        <section className="sidebar-section" aria-label="Pending recommendation">
          <h3>Pending recommendation</h3>
          <RecommendationCard
            conversationId={conversation.id}
            recommendation={conversation.open_recommendation}
            compact
          />
        </section>
      ) : null}

      <section className="sidebar-section" aria-label="Conversation status">
        <h3>Status</h3>
        <p>
          {conversation.running ? (
            <span className="badge status-running">Running</span>
          ) : (
            <span className="badge status-not_run">Idle</span>
          )}{' '}
          <span className="muted small">
            {conversation.message_count} messages · updated {relativeTime(conversation.updated_at)}
          </span>
        </p>
      </section>

      <section className="sidebar-section" aria-label="Related projects">
        <h3>Projects</h3>
        <ConversationProjects conversation={conversation} />
      </section>
    </div>
  );
}

function ConversationProjects({ conversation }: { conversation: ConversationDetail }) {
  const projectsQuery = useProjects();
  const projects = projectsQuery.data ?? [];
  const ids = conversation.projects ?? [];
  const recent = [...ids].reverse().slice(0, 3);

  const contextProject = conversation.project_id;
  const hasContextProject = !!contextProject && !ids.includes(contextProject);

  return (
    <>
      {recent.length === 0 && !hasContextProject ? (
        <p className="muted small">No project has been created or started from this conversation yet.</p>
      ) : null}
      <ul className="conversation-projects">
        {recent.map((projectId) => {
          const project = projects.find((item) => item.id === projectId);
          if (!project) {
            return (
              <li key={projectId} className="muted small">
                {projectId} · Unavailable
              </li>
            );
          }
          return (
            <li key={projectId}>
              <Link to={`/projects/${encodeURIComponent(project.id)}`}>{project.name}</Link>{' '}
              <span className={`badge status-${project.status}`}>{project.status}</span>
            </li>
          );
        })}
        {hasContextProject ? (
          <li>
            <span className="muted small">Conversation context project: </span>
            <Link to={`/projects/${encodeURIComponent(contextProject)}`}>{contextProject}</Link>
          </li>
        ) : null}
      </ul>
    </>
  );
}
