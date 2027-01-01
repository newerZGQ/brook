import type { RefObject } from 'react';
import { ConversationListIcon, MoreDotsIcon, SidebarPanelIcon } from './toolbarIcons';

export interface NarrowToolbarProps {
  leftOpen: boolean;
  leftTriggerRef: RefObject<HTMLButtonElement>;
  onToggleLeft: () => void;
  showRight: boolean;
  rightOpen: boolean;
  rightTriggerRef: RefObject<HTMLButtonElement>;
  onToggleRight: () => void;
  moreOpen: boolean;
  moreTriggerRef: RefObject<HTMLButtonElement>;
  onToggleMore: () => void;
  inboxCount: number;
  /** Title of the open conversation, centered between the icon triggers. */
  conversationTitle?: string;
  /** Title of the current page (used when no conversation is open). */
  pageTitle?: string;
  /** Extra context for the centered title tooltip (runtime, model, created at). */
  conversationDetail?: string;
}

/**
 * Narrow-viewport toolbar. It carries the only visible navigation triggers when
 * the left rail and right sidebar live in drawers, including More (AC-3.8).
 * The triggers are icon-only so the open conversation title sits in the middle
 * and the transcript keeps the vertical space the old text buttons ate.
 */
export function NarrowToolbar({
  leftOpen,
  leftTriggerRef,
  onToggleLeft,
  showRight,
  rightOpen,
  rightTriggerRef,
  onToggleRight,
  moreOpen,
  moreTriggerRef,
  onToggleMore,
  inboxCount,
  conversationTitle,
  pageTitle,
  conversationDetail,
}: NarrowToolbarProps) {
  const title = conversationTitle?.trim() || pageTitle?.trim();
  const titleHint = title
    ? conversationDetail
      ? `${title}\n${conversationDetail}`
      : title
    : undefined;

  return (
    <div className="shell-toolbar">
      <div className="shell-toolbar-side">
        <button
          type="button"
          className="icon-button shell-toolbar-trigger"
          ref={leftTriggerRef}
          aria-label="Conversation list"
          title="Conversation list"
          aria-expanded={leftOpen}
          aria-controls="shell-left-drawer"
          onClick={onToggleLeft}
        >
          <ConversationListIcon />
        </button>
      </div>

      <div className="shell-toolbar-title" title={titleHint}>
        {title ?? ''}
      </div>

      <div className="shell-toolbar-side end">
        {showRight ? (
          <button
            type="button"
            className="icon-button shell-toolbar-trigger"
            ref={rightTriggerRef}
            aria-label="Sidebar"
            title="Sidebar"
            aria-expanded={rightOpen}
            aria-controls="shell-right-drawer"
            onClick={onToggleRight}
          >
            <SidebarPanelIcon />
          </button>
        ) : null}
        <button
          type="button"
          className="icon-button shell-toolbar-trigger"
          ref={moreTriggerRef}
          aria-label="More"
          title="More"
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          aria-controls="shell-more-panel"
          aria-describedby={inboxCount > 0 ? 'shell-more-inbox-count-toolbar' : undefined}
          onClick={onToggleMore}
        >
          <MoreDotsIcon />
          {inboxCount > 0 ? (
            <span className="badge shell-more-count shell-toolbar-count" aria-hidden="true">
              {inboxCount}
            </span>
          ) : null}
        </button>
      </div>

      {inboxCount > 0 ? (
        <span id="shell-more-inbox-count-toolbar" className="sr-only">
          {inboxCount} pending
        </span>
      ) : null}
    </div>
  );
}
