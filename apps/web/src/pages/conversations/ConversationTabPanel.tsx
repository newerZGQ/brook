import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { ConversationDetail } from '@brook/contracts';
import { errorMessage } from '../../api';
import { ErrorBanner, Loading } from '../../components';
import { useConversation, useProjects } from '../../hooks';
import { conversationProjectRows } from './conversationProjects';

export function ConversationTabPanel({ conversationId }: { conversationId?: string }) {
  if (!conversationId) {
    return (
      <p className="muted small">Select a conversation to see its related projects.</p>
    );
  }
  return <ConversationTabContent conversationId={conversationId} />;
}

function ConversationTabContent({ conversationId }: { conversationId: string }) {
  const conversationQuery = useConversation(conversationId);

  if (conversationQuery.isLoading) return <Loading label="Loading conversation…" />;
  if (conversationQuery.isError) {
    return <ErrorBanner message={errorMessage(conversationQuery.error)} />;
  }
  if (!conversationQuery.data) return null;

  return (
    <div className="sidebar-tab-panel">
      <section className="sidebar-section" aria-label="Related projects">
        <h3>Projects</h3>
        <ConversationProjects conversation={conversationQuery.data} />
      </section>
    </div>
  );
}

function ConversationProjects({ conversation }: { conversation: ConversationDetail }) {
  const projectsQuery = useProjects();
  const rows = useMemo(
    () => conversationProjectRows(conversation.projects ?? [], projectsQuery.data ?? []),
    [conversation.projects, projectsQuery.data],
  );

  // Avoid flagging every recorded id as unavailable while GET /api/projects is in flight.
  if (projectsQuery.isLoading) {
    return <p className="muted small">Loading projects…</p>;
  }

  if (rows.length === 0) {
    return (
      <p className="muted small">No project has been created or started from this conversation yet.</p>
    );
  }

  return (
    <>
      {projectsQuery.isError ? <p className="muted small">Could not load projects.</p> : null}
      <ul className="conversation-projects">
        {rows.map(({ id, project }) =>
          project ? (
            <li key={id} className="conversation-project-item">
              <Link
                className="conversation-project-link"
                to={`/projects/${encodeURIComponent(id)}`}
              >
                {project.name}{' '}
                <span className={`badge status-${project.status}`}>{project.status}</span>
              </Link>
            </li>
          ) : (
            <li key={id} className="conversation-project-item is-unavailable">
              <span className="muted small">{id} · Unavailable</span>
            </li>
          ),
        )}
      </ul>
    </>
  );
}
