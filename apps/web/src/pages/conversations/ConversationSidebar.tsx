import { ConversationTabPanel } from './ConversationTabPanel';

export function ConversationSidebar({
  conversationId,
  collapsed,
  onCollapsedChange,
  overlayOpen = false,
  onCloseOverlay,
}: {
  conversationId?: string;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  overlayOpen?: boolean;
  onCloseOverlay?: () => void;
}) {
  if (collapsed) {
    return (
      <aside className="conversations-sidebar collapsed" aria-label="Sidebar">
        <button
          type="button"
          className="button small sidebar-expand"
          aria-expanded={false}
          aria-label="Expand sidebar"
          title="Expand sidebar"
          onClick={() => onCollapsedChange(false)}
        >
          ‹
        </button>
      </aside>
    );
  }

  return (
    <aside
      className={`conversations-sidebar card${overlayOpen ? ' is-overlay' : ''}`}
      aria-label="Sidebar"
    >
      <div className="conversations-sidebar-head">
        <div className="sidebar-head-actions">
          {overlayOpen && onCloseOverlay ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Close sidebar"
              onClick={onCloseOverlay}
            >
              ×
            </button>
          ) : (
            <button
              type="button"
              className="icon-button"
              aria-expanded={true}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              onClick={() => onCollapsedChange(true)}
            >
              ›
            </button>
          )}
        </div>
      </div>

      <div className="sidebar-panel">
        <ConversationTabPanel conversationId={conversationId} />
      </div>
    </aside>
  );
}
