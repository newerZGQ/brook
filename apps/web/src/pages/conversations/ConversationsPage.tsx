import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { ComponentType } from '@brook/contracts';
import { errorMessage } from '../../api';
import { ErrorBanner, PageHeader } from '../../components';
import { useConversations, useCreateConversation, useMediaQuery } from '../../hooks';
import { ConversationList } from './ConversationList';
import { ConversationPanel } from './ConversationPanel';
import {
  ConversationSidebar,
  type PrimarySidebarTab,
} from './ConversationSidebar';
import { COMPONENT_TAB_ORDER } from './componentMeta';

export const SIDEBAR_KEYS = {
  collapsed: 'brook.conversations.sidebar.collapsed',
  primaryTab: 'brook.conversations.sidebar.tab',
  componentTab: 'brook.conversations.sidebar.component',
} as const;

function readStored<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw && (allowed as readonly string[]).includes(raw)) return raw as T;
  } catch {
    // localStorage may be unavailable (private mode); fall back to defaults.
  }
  return fallback;
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage failures: the sidebar still works for this page view.
  }
}

export function ConversationsPage() {
  const { conversationId } = useParams<{ conversationId?: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const narrow = useMediaQuery('(max-width: 760px)');

  const conversationsQuery = useConversations();
  const createConversation = useCreateConversation();
  const [createError, setCreateError] = useState<string | null>(null);

  const [collapsed, setCollapsed] = useState(
    () => readStored<'1' | '0'>(SIDEBAR_KEYS.collapsed, '0', ['0', '1']) === '1',
  );
  const [primaryTab, setPrimaryTab] = useState<PrimarySidebarTab>(() =>
    readStored<PrimarySidebarTab>(SIDEBAR_KEYS.primaryTab, 'conversation', [
      'conversation',
      'component',
    ]),
  );
  const [componentTab, setComponentTab] = useState<ComponentType>(() =>
    readStored<ComponentType>(SIDEBAR_KEYS.componentTab, 'workflow', COMPONENT_TAB_ORDER),
  );
  const [overlayOpen, setOverlayOpen] = useState(false);

  const notice = (location.state as { notice?: string } | null)?.notice;

  useEffect(() => {
    if (!overlayOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOverlayOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [overlayOpen]);

  const updateCollapsed = (next: boolean) => {
    setCollapsed(next);
    writeStored(SIDEBAR_KEYS.collapsed, next ? '1' : '0');
  };

  const updatePrimaryTab = (next: PrimarySidebarTab) => {
    setPrimaryTab(next);
    writeStored(SIDEBAR_KEYS.primaryTab, next);
  };

  const updateComponentTab = (next: ComponentType) => {
    setComponentTab(next);
    writeStored(SIDEBAR_KEYS.componentTab, next);
  };

  const startNewConversation = () => {
    if (createConversation.isPending) return;
    setCreateError(null);
    createConversation.mutate(undefined, {
      onSuccess: (created) => {
        navigate(`/conversations/${encodeURIComponent(created.id)}`);
      },
      onError: (err) => setCreateError(errorMessage(err)),
    });
  };

  const conversations = conversationsQuery.data ?? [];
  const sidebarVisible = narrow ? overlayOpen : !collapsed;

  return (
    <div className={`conversations-page${narrow ? ' narrow' : ''}`}>
      <PageHeader
        title="Conversations"
        subtitle="Chat with the assistant, bind a Workflow or Blueprint, and browse components."
        actions={
          <>
            {narrow ? (
              <button
                type="button"
                className="button small"
                aria-expanded={overlayOpen}
                aria-label="Toggle sidebar"
                onClick={() => setOverlayOpen((current) => !current)}
              >
                {overlayOpen ? 'Close sidebar' : 'Sidebar'}
              </button>
            ) : null}
            {narrow && conversationId ? (
              <Link className="button small" to="/conversations">
                Back to conversations
              </Link>
            ) : null}
          </>
        }
      />

      <ErrorBanner message={notice} />

      <div
        className={`conversations-layout${collapsed && !narrow ? ' sidebar-collapsed' : ''}`}
      >
        {!narrow || !conversationId ? (
          <ConversationList
            conversations={conversations}
            activeId={conversationId}
            isLoading={conversationsQuery.isLoading}
            isError={conversationsQuery.isError}
            error={conversationsQuery.error}
            onNew={startNewConversation}
            creating={createConversation.isPending}
            createError={createError}
            onDismissCreateError={() => setCreateError(null)}
          />
        ) : null}

        {narrow && !conversationId ? null : (
          <ConversationPanel
            conversationId={conversationId}
            onNewConversation={startNewConversation}
            creatingNew={createConversation.isPending}
          />
        )}

        {narrow ? (
          sidebarVisible ? (
            <>
              <button
                type="button"
                className="conversations-sidebar-scrim"
                aria-label="Close sidebar"
                tabIndex={-1}
                onClick={() => setOverlayOpen(false)}
              />
              <ConversationSidebar
                conversationId={conversationId}
                collapsed={false}
                onCollapsedChange={updateCollapsed}
                primaryTab={primaryTab}
                onPrimaryTab={updatePrimaryTab}
                componentTab={componentTab}
                onComponentTab={updateComponentTab}
                overlayOpen
                onCloseOverlay={() => setOverlayOpen(false)}
              />
            </>
          ) : null
        ) : (
          <ConversationSidebar
            conversationId={conversationId}
            collapsed={collapsed}
            onCollapsedChange={updateCollapsed}
            primaryTab={primaryTab}
            onPrimaryTab={updatePrimaryTab}
            componentTab={componentTab}
            onComponentTab={updateComponentTab}
          />
        )}
      </div>
    </div>
  );
}
