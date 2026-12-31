import type { RefObject } from 'react';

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
}

/**
 * Narrow-viewport toolbar. It carries the only visible navigation triggers when
 * the left rail and right sidebar live in drawers, including More (AC-3.8).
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
}: NarrowToolbarProps) {
  return (
    <div className="shell-toolbar">
      <button
        type="button"
        className="button small"
        ref={leftTriggerRef}
        aria-expanded={leftOpen}
        aria-controls="shell-left-drawer"
        onClick={onToggleLeft}
      >
        Conversation list
      </button>
      {showRight ? (
        <button
          type="button"
          className="button small"
          ref={rightTriggerRef}
          aria-expanded={rightOpen}
          aria-controls="shell-right-drawer"
          onClick={onToggleRight}
        >
          Sidebar
        </button>
      ) : null}
      <button
        type="button"
        className="button small shell-toolbar-more"
        ref={moreTriggerRef}
        aria-haspopup="dialog"
        aria-expanded={moreOpen}
        aria-controls="shell-more-panel"
        aria-label="More"
        aria-describedby={inboxCount > 0 ? 'shell-more-inbox-count-toolbar' : undefined}
        onClick={onToggleMore}
      >
        <span aria-hidden="true">⋯</span>
        <span>More</span>
        {inboxCount > 0 ? (
          <span className="badge shell-more-count" aria-hidden="true">
            {inboxCount}
          </span>
        ) : null}
      </button>
      {inboxCount > 0 ? (
        <span id="shell-more-inbox-count-toolbar" className="sr-only">
          {inboxCount} pending
        </span>
      ) : null}
    </div>
  );
}
