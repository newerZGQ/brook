import { Link } from 'react-router-dom';
import type { ConversationSummary } from '@brook/contracts';
import { ErrorBanner, Loading, relativeTime } from '../../components';
import { targetKindLabel } from './componentMeta';
import type { ConversationGroup } from './conversationSearch';
import type { ReactNode } from 'react';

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
  toolbar,
  emptyMessage,
  groups,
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
  toolbar?: ReactNode;
  emptyMessage?: ReactNode;
  groups?: readonly ConversationGroup[];
}) {
  const renderItem = (conversation: ConversationSummary) => {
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
  };

  return (
    <aside className="conversations-list" aria-label="Conversations">
      <div className="conversations-list-head">
        <button
          type="button"
          className="button small primary"
          disabled={creating}
          onClick={onNew}
        >
          {creating ? 'Starting…' : 'New conversation'}
        </button>
        {toolbar}
      </div>
      <ErrorBanner message={createError} onDismiss={onDismissCreateError} />
      {isError ? (
        <ErrorBanner message={error instanceof Error ? error.message : String(error)} />
      ) : isLoading ? (
        <Loading label="Loading conversations…" />
      ) : conversations.length === 0 ? (
        <p className="muted small">
          {emptyMessage ?? 'No conversations yet. Start one with New conversation.'}
        </p>
      ) : (
        <nav className="conversations-list-items" aria-label="Conversation list">
          {groups
            ? groups.map((group) => (
                <div key={group.key} className="conversations-group">
                  <h3 className="conversations-group-label">{group.label}</h3>
                  {group.items.map(renderItem)}
                </div>
              ))
            : conversations.map(renderItem)}
        </nav>
      )}
    </aside>
  );
}
