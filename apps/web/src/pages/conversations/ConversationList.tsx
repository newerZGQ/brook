import { Link } from 'react-router-dom';
import type { ConversationSummary } from '@brook/contracts';
import { ErrorBanner, Loading, relativeTime } from '../../components';
import { targetKindLabel } from './componentMeta';

export function ConversationList({
  conversations,
  activeId,
  isLoading,
  isError,
  error,
  onNew,
  creating,
  createError,
  onDismissCreateError,
}: {
  conversations: ConversationSummary[];
  activeId?: string;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onNew: () => void;
  creating: boolean;
  createError: string | null;
  onDismissCreateError: () => void;
}) {
  return (
    <aside className="conversations-list card" aria-label="Conversations">
      <div className="conversations-list-head">
        <h2>Conversations</h2>
        <button
          type="button"
          className="button small primary"
          disabled={creating}
          onClick={onNew}
        >
          {creating ? 'Starting…' : 'New conversation'}
        </button>
      </div>
      <ErrorBanner message={createError} onDismiss={onDismissCreateError} />
      {isError ? (
        <ErrorBanner message={error instanceof Error ? error.message : String(error)} />
      ) : isLoading ? (
        <Loading label="Loading conversations…" />
      ) : conversations.length === 0 ? (
        <p className="muted small">No conversations yet. Start one with New conversation.</p>
      ) : (
        <nav className="conversations-list-items" aria-label="Conversation list">
          {conversations.map((conversation) => {
            const active = conversation.id === activeId;
            return (
              <Link
                key={conversation.id}
                to={`/conversations/${encodeURIComponent(conversation.id)}`}
                className={`conversations-list-item${active ? ' selected' : ''}`}
                aria-current={active ? 'page' : undefined}
              >
                <span className="conversations-list-title">{conversation.title}</span>
                <span className="conversations-list-meta">
                  <span>{relativeTime(conversation.updated_at)}</span>
                  {conversation.running ? (
                    <span className="badge status-running">running</span>
                  ) : null}
                </span>
                <span className="conversations-list-target muted small">
                  {conversation.target
                    ? `${targetKindLabel(conversation.target.kind)} · ${conversation.target.name}`
                    : 'Unbound'}
                </span>
              </Link>
            );
          })}
        </nav>
      )}
    </aside>
  );
}
