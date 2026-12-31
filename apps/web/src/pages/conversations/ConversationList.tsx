import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { ConversationSummary } from '@brook/contracts';
import { ErrorBanner, Loading, relativeTime } from '../../components';
import { targetKindLabel } from './componentMeta';
import type { ConversationGroup } from './conversationSearch';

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
  onDelete,
  deletingId,
  deleteError,
  onDismissDeleteError,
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
  /** Delete one conversation. Projects created from it are never deleted. */
  onDelete?: (conversation: ConversationSummary) => void;
  deletingId?: string | null;
  deleteError?: string | null;
  onDismissDeleteError?: () => void;
}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const renderItem = (conversation: ConversationSummary) => {
    const active = conversation.id === activeId;
    const confirming = confirmId === conversation.id;
    const deleting = deletingId === conversation.id;
    return (
      <div
        key={conversation.id}
        className={`conversations-list-row${active ? ' selected' : ''}`}
      >
        <Link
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
        {onDelete ? (
          confirming ? (
            <span className="conversations-list-confirm">
              <button
                type="button"
                className="button small danger"
                disabled={deleting}
                title="Deletes only this conversation; its projects are kept."
                onClick={() => {
                  setConfirmId(null);
                  onDelete(conversation);
                }}
              >
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
              <button
                type="button"
                className="button small"
                onClick={() => setConfirmId(null)}
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="icon-button conversations-list-delete"
              aria-label={`Delete conversation ${conversation.title}`}
              title="Delete conversation"
              onClick={() => setConfirmId(conversation.id)}
            >
              ×
            </button>
          )
        ) : null}
      </div>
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
      <ErrorBanner message={deleteError} onDismiss={onDismissDeleteError} />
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
