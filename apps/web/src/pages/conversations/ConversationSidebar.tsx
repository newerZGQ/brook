import type { ComponentType } from '@brook/contracts';
import { ComponentTabPanel } from './ComponentTabPanel';
import { ConversationTabPanel } from './ConversationTabPanel';

export type PrimarySidebarTab = 'conversation' | 'component';

export function ConversationSidebar({
  conversationId,
  collapsed,
  onCollapsedChange,
  primaryTab,
  onPrimaryTab,
  componentTab,
  onComponentTab,
  overlayOpen = false,
  onCloseOverlay,
}: {
  conversationId?: string;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  primaryTab: PrimarySidebarTab;
  onPrimaryTab: (tab: PrimarySidebarTab) => void;
  componentTab: ComponentType;
  onComponentTab: (type: ComponentType) => void;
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
        <div className="sidebar-tabs" role="tablist" aria-label="Sidebar sections">
          <button
            type="button"
            role="tab"
            id="sidebar-tab-conversation"
            aria-selected={primaryTab === 'conversation'}
            aria-controls="sidebar-panel-conversation"
            className={`sidebar-tab${primaryTab === 'conversation' ? ' active' : ''}`}
            onClick={() => onPrimaryTab('conversation')}
          >
            Conversation
          </button>
          <button
            type="button"
            role="tab"
            id="sidebar-tab-component"
            aria-selected={primaryTab === 'component'}
            aria-controls="sidebar-panel-component"
            className={`sidebar-tab${primaryTab === 'component' ? ' active' : ''}`}
            onClick={() => onPrimaryTab('component')}
          >
            Component
          </button>
        </div>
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

      {primaryTab === 'conversation' ? (
        <div
          role="tabpanel"
          id="sidebar-panel-conversation"
          aria-labelledby="sidebar-tab-conversation"
          className="sidebar-panel"
        >
          <ConversationTabPanel conversationId={conversationId} />
        </div>
      ) : (
        <div
          role="tabpanel"
          id="sidebar-panel-component"
          aria-labelledby="sidebar-tab-component"
          className="sidebar-panel"
        >
          <ComponentTabPanel componentTab={componentTab} onComponentTab={onComponentTab} />
        </div>
      )}
    </aside>
  );
}
