import { useMemo, useState, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import type { ConversationSummary } from '@brook/contracts';
import { ConversationList } from '../pages/conversations/ConversationList';
import {
  filterConversations,
  groupConversationsByRecency,
} from '../pages/conversations/conversationSearch';
import { ConversationSearch } from './ConversationSearch';
import { useWorkspaceState } from '../workspace';

export interface ShellRailProps {
  variant: 'column' | 'drawer';
  conversations: readonly ConversationSummary[];
  activeConversationId?: string;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onCreate: () => void;
  creating: boolean;
  createError: string | null;
  onDismissCreateError: () => void;
  onDeleteConversation: (id: string) => void;
  deletingConversationId: string | null;
  deleteConversationError: string | null;
  onDismissDeleteConversationError: () => void;
  /** FR-10: true renders the <=64px icon rail. */
  collapsed: boolean;
  onToggleCollapsed: () => void;
  moreOpen: boolean;
  moreButtonRef: RefObject<HTMLButtonElement>;
  onToggleMore: () => void;
  inboxCount: number;
  /** Unique id for the screen-reader pending count (one per rail instance). */
  inboxCountId: string;
  searchInputRef: RefObject<HTMLInputElement>;
}

export function ShellRail({
  variant,
  conversations,
  activeConversationId,
  isLoading,
  isError,
  error,
  onCreate,
  creating,
  createError,
  onDismissCreateError,
  onDeleteConversation,
  deletingConversationId,
  deleteConversationError,
  onDismissDeleteConversationError,
  collapsed,
  onToggleCollapsed,
  moreOpen,
  moreButtonRef,
  onToggleMore,
  inboxCount,
  inboxCountId,
  searchInputRef,
}: ShellRailProps) {
  const workspaceState = useWorkspaceState();
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => filterConversations(conversations, query), [conversations, query]);
  const groups = useMemo(() => groupConversationsByRecency(filtered, Date.now()), [filtered]);
  const normalizedQuery = query.trim();

  const moreLabel = (
    <>
      <span aria-hidden="true">⋯</span>
      <span>More</span>
      {inboxCount > 0 ? (
        <span className="badge shell-more-count" aria-hidden="true">
          {inboxCount}
        </span>
      ) : null}
    </>
  );

  const moreDescribedBy = inboxCount > 0 ? inboxCountId : undefined;

  if (collapsed && variant === 'column') {
    return (
      <div className="shell-rail shell-rail-column collapsed">
        <div className="shell-rail-head">
          <Link className="shell-brand" to="/conversations" aria-label="Brook" title="Brook">
            <span className="shell-brand-mark" aria-hidden="true">
              ◈
            </span>
          </Link>
        </div>
        <div className="shell-rail-icons" id="shell-rail-panel">
          <button
            type="button"
            className="icon-button shell-rail-icon-button"
            aria-label="Expand conversations"
            title="Expand conversations"
            aria-expanded={false}
            aria-controls="shell-rail-panel"
            onClick={onToggleCollapsed}
          >
            ›
          </button>
          <button
            type="button"
            className="icon-button shell-rail-icon-button"
            aria-label="New conversation"
            title="New conversation"
            disabled={creating}
            onClick={onCreate}
          >
            +
          </button>
          <button
            type="button"
            className="icon-button shell-rail-icon-button"
            ref={moreButtonRef}
            aria-label="More"
            title="More"
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-controls="shell-more-panel"
            aria-describedby={moreDescribedBy}
            onClick={onToggleMore}
          >
            ⋯
          </button>
          {inboxCount > 0 ? (
            <span id={inboxCountId} className="sr-only">
              {inboxCount} pending
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className={`shell-rail shell-rail-${variant}`}>
      <div className="shell-rail-head">
        <Link className="shell-brand" to="/conversations">
          <span className="shell-brand-mark" aria-hidden="true">
            ◈
          </span>
          <span>Brook</span>
        </Link>
        {workspaceState.workspace ? (
          <span
            className="shell-workspace-badge"
            title={`Current workspace: ${workspaceState.workspace.name}`}
          >
            {workspaceState.workspace.name}
          </span>
        ) : null}
        {variant === 'column' ? (
          <button
            type="button"
            className="icon-button"
            aria-label="Collapse conversations"
            title="Collapse conversations"
            aria-expanded={true}
            aria-controls="shell-rail-panel"
            onClick={onToggleCollapsed}
          >
            ‹
          </button>
        ) : null}
      </div>
      <div className="shell-rail-body" id="shell-rail-panel">
        <ConversationList
          conversations={filtered}
          activeId={activeConversationId}
          isLoading={isLoading}
          isError={isError}
          error={error}
          onNew={onCreate}
          creating={creating}
          createError={createError}
          onDismissCreateError={onDismissCreateError}
          onDelete={onDeleteConversation ? (conversation) => onDeleteConversation(conversation.id) : undefined}
          deletingId={deletingConversationId}
          deleteError={deleteConversationError}
          onDismissDeleteError={onDismissDeleteConversationError}
          toolbar={
            <ConversationSearch value={query} onChange={setQuery} inputRef={searchInputRef} />
          }
          emptyMessage={normalizedQuery ? 'No conversations match' : undefined}
          groups={groups}
        />
        <div className="shell-rail-footer">
          <button
            type="button"
            className="shell-more-button"
            ref={moreButtonRef}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-controls="shell-more-panel"
            aria-label="More"
            aria-describedby={moreDescribedBy}
            onClick={onToggleMore}
          >
            {moreLabel}
          </button>
          {inboxCount > 0 ? (
            <span id={inboxCountId} className="sr-only">
              {inboxCount} pending
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
