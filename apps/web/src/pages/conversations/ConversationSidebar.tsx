import { ChevronLeftIcon, ChevronRightIcon, IconButton } from '../../icons';
import { ConversationTabPanel } from './ConversationTabPanel';

export function ConversationSidebar({
  conversationId,
  collapsed,
  onCollapsedChange,
  overlayOpen = false,
  onCloseOverlay,
  panelId = 'shell-right-panel',
}: {
  conversationId?: string;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  overlayOpen?: boolean;
  onCloseOverlay?: () => void;
  panelId?: string;
}) {
  if (collapsed) {
    return (
      <aside className="conversations-sidebar collapsed" aria-label="Sidebar">
        <IconButton
          label="Expand sidebar"
          title="Expand sidebar"
          icon={<ChevronLeftIcon />}
          expanded={false}
          controls={panelId}
          onClick={() => onCollapsedChange(false)}
        />
        <div id={panelId} hidden />
      </aside>
    );
  }

  return (
    <aside
      className={`conversations-sidebar${overlayOpen ? ' is-overlay' : ''}`}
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
            <IconButton
              label="Collapse sidebar"
              title="Collapse sidebar"
              icon={<ChevronRightIcon />}
              expanded
              controls={panelId}
              onClick={() => onCollapsedChange(true)}
            />
          )}
        </div>
      </div>

      <div className="sidebar-panel" id={panelId}>
        <ConversationTabPanel conversationId={conversationId} />
      </div>
    </aside>
  );
}
