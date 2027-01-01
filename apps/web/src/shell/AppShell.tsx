import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useLocation, useMatch, useNavigate, useParams } from 'react-router-dom';
import { errorMessage } from '../api';
import { agentRuntimeIdLabel } from '../agent-labels';
import { ErrorBanner, formatDateTime } from '../components';
import { useConversations, useCreateConversation, useDeleteConversation, useInbox } from '../hooks';
import { ConversationSidebar } from '../pages/conversations/ConversationSidebar';
import { MoreMenu } from './MoreMenu';
import { NarrowToolbar, type NarrowToolbarProps } from './NarrowToolbar';
import { PageTitleProvider, usePageTitle } from './pageTitle';
import { ShellDrawer } from './ShellDrawer';
import { ShellRail } from './ShellRail';
import type { ShellOutletContext } from './outletContext';
import { useLayoutPreferences, useShellBreakpoint } from './useLayoutPreferences';
import { useShellShortcuts } from './useShellShortcuts';

type ShellOverlay = null | 'more' | 'left' | 'right';

/** The narrow toolbar needs the registered page title, which lives in context. */
function NarrowToolbarWithTitle(props: Omit<NarrowToolbarProps, 'pageTitle'>) {
  const pageTitle = usePageTitle();
  return <NarrowToolbar {...props} pageTitle={pageTitle} />;
}

export function AppShell() {
  const { conversationId } = useParams<{ conversationId?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const inConversations = useMatch({ path: '/conversations', end: false }) !== null;

  const breakpoint = useShellBreakpoint();
  const prefs = useLayoutPreferences(breakpoint);
  const [overlay, setOverlay] = useState<ShellOverlay>(null);
  const [pendingFocus, setPendingFocus] = useState<'search' | null>(null);

  const conversationsQuery = useConversations();
  const inboxQuery = useInbox();
  const inboxCount = inboxQuery.isError ? 0 : (inboxQuery.data?.items.length ?? 0);
  const createConversation = useCreateConversation();
  const deleteConversation = useDeleteConversation();
  const creatingNew = createConversation.isPending;
  const [createError, setCreateError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingConversationId, setDeletingConversationId] = useState<string | null>(null);

  const moreRailButtonRef = useRef<HTMLButtonElement>(null);
  const moreToolbarButtonRef = useRef<HTMLButtonElement>(null);
  const leftToolbarTriggerRef = useRef<HTMLButtonElement>(null);
  const rightToolbarTriggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const startNewConversation = useCallback(() => {
    if (createConversation.isPending) return;
    setCreateError(null);
    createConversation.mutate(undefined, {
      onSuccess: (created) => {
        navigate(`/conversations/${encodeURIComponent(created.id)}`);
      },
      onError: (err) => setCreateError(errorMessage(err)),
    });
  }, [createConversation, navigate]);

  // Delete the conversation only; its projects stay available and keep running.
  const removeConversation = useCallback(
    (id: string) => {
      setDeleteError(null);
      setDeletingConversationId(id);
      deleteConversation.mutate(id, {
        onSuccess: () => {
          setDeletingConversationId(null);
          if (conversationId === id) navigate('/conversations');
        },
        onError: (err) => {
          setDeletingConversationId(null);
          setDeleteError(errorMessage(err));
        },
      });
    },
    [conversationId, deleteConversation, navigate],
  );

  const outletContext = useMemo<ShellOutletContext>(
    () => ({ startNewConversation, creatingNew }),
    [startNewConversation, creatingNew],
  );

  // Close the active overlay whenever the route, breakpoint or route family changes.
  useEffect(() => {
    setOverlay(null);
  }, [location.pathname, breakpoint, inConversations]);

  // Escape closes the single active overlay; each panel restores focus itself.
  useEffect(() => {
    if (!overlay) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setOverlay(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [overlay]);

  // Focus the conversation search once the rail / drawer is visible.
  useEffect(() => {
    if (pendingFocus !== 'search') return;
    const input = searchInputRef.current;
    if (!input) return;
    if (input.closest('[hidden]')) return;
    input.focus();
    input.select();
    setPendingFocus(null);
  }, [pendingFocus, overlay, breakpoint, prefs.leftCollapsed]);

  const closeOverlay = useCallback(() => setOverlay(null), []);

  const toggleMore = useCallback(() => {
    setOverlay((current) => (current === 'more' ? null : 'more'));
  }, []);

  const toggleLeft = useCallback(() => {
    if (breakpoint === 'narrow') {
      setOverlay((current) => (current === 'left' ? null : 'left'));
    } else {
      prefs.setLeftCollapsed(!prefs.leftCollapsed);
    }
  }, [breakpoint, prefs]);

  const toggleRight = useCallback(() => {
    if (!inConversations) return;
    if (breakpoint === 'narrow') {
      setOverlay((current) => (current === 'right' ? null : 'right'));
    } else {
      prefs.setRightCollapsed(!prefs.rightCollapsed);
    }
  }, [breakpoint, inConversations, prefs]);

  const focusSearch = useCallback(() => {
    if (breakpoint === 'narrow') {
      setPendingFocus('search');
      setOverlay('left');
      return;
    }
    if (prefs.leftCollapsed) {
      setPendingFocus('search');
      prefs.setLeftCollapsed(false);
      return;
    }
    const input = searchInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [breakpoint, prefs]);

  useShellShortcuts({ focusSearch, toggleLeft, toggleRight });

  const conversations = conversationsQuery.data ?? [];
  // The narrow toolbar centers the open conversation title instead of repeating
  // it in the panel head, so it is read from the already loaded feed.
  const activeConversation = conversations.find((item) => item.id === conversationId);
  const activeConversationDetail = activeConversation
    ? `${agentRuntimeIdLabel(activeConversation.runtime)}${
        activeConversation.model ? ` · ${activeConversation.model}` : ''
      } · ${formatDateTime(activeConversation.created_at)}`
    : undefined;
  const shellClass = [
    'app-shell',
    inConversations ? 'has-right' : null,
    inConversations && prefs.rightCollapsed ? 'right-collapsed' : null,
    breakpoint !== 'narrow' && prefs.leftCollapsed ? 'left-collapsed' : null,
  ]
    .filter(Boolean)
    .join(' ');

  const railProps = {
    conversations,
    activeConversationId: conversationId,
    isLoading: conversationsQuery.isLoading,
    isError: conversationsQuery.isError,
    error: conversationsQuery.error,
    onCreate: startNewConversation,
    creating: creatingNew,
    createError,
    onDismissCreateError: () => setCreateError(null),
    onDeleteConversation: removeConversation,
    deletingConversationId,
    deleteConversationError: deleteError,
    onDismissDeleteConversationError: () => setDeleteError(null),
    moreOpen: overlay === 'more',
    onToggleMore: toggleMore,
    inboxCount,
    searchInputRef,
  };

  return (
    <div className={shellClass}>
      {breakpoint !== 'narrow' ? (
        <ShellRail
          {...railProps}
          variant="column"
          collapsed={prefs.leftCollapsed}
          onToggleCollapsed={() => prefs.setLeftCollapsed(!prefs.leftCollapsed)}
          moreButtonRef={moreRailButtonRef}
          inboxCountId="shell-more-inbox-count"
        />
      ) : null}

      <main className={`shell-middle${inConversations ? ' is-conversation' : ''}`}>
        <PageTitleProvider>
          {breakpoint === 'narrow' ? (
            <NarrowToolbarWithTitle
              leftOpen={overlay === 'left'}
              leftTriggerRef={leftToolbarTriggerRef}
              onToggleLeft={() =>
                setOverlay((current) => (current === 'left' ? null : 'left'))
              }
              showRight={inConversations}
              rightOpen={overlay === 'right'}
              rightTriggerRef={rightToolbarTriggerRef}
              onToggleRight={() =>
                setOverlay((current) => (current === 'right' ? null : 'right'))
              }
              moreOpen={overlay === 'more'}
              moreTriggerRef={moreToolbarButtonRef}
              onToggleMore={toggleMore}
              inboxCount={inboxCount}
              conversationTitle={activeConversation?.title}
              conversationDetail={activeConversationDetail}
            />
          ) : null}
          {breakpoint === 'narrow' && createError && overlay !== 'left' ? (
            <div className="shell-narrow-error">
              <ErrorBanner message={createError} onDismiss={() => setCreateError(null)} />
            </div>
          ) : null}
          <div className={`shell-outlet${inConversations ? ' is-conversation' : ''}`}>
            <Outlet context={outletContext} />
          </div>
        </PageTitleProvider>
      </main>

      {inConversations && breakpoint !== 'narrow' ? (
        <ConversationSidebar
          conversationId={conversationId}
          collapsed={prefs.rightCollapsed}
          onCollapsedChange={prefs.setRightCollapsed}
          panelId="shell-right-panel"
        />
      ) : null}

      {breakpoint === 'narrow' ? (
        <>
          <ShellDrawer
            id="shell-left-drawer"
            label="Conversations"
            side="left"
            open={overlay === 'left'}
            onClose={closeOverlay}
            triggerRef={leftToolbarTriggerRef}
          >
            <ShellRail
              {...railProps}
              variant="drawer"
              collapsed={false}
              onToggleCollapsed={() => undefined}
              moreButtonRef={moreRailButtonRef}
              inboxCountId="shell-more-inbox-count-drawer"
            />
          </ShellDrawer>
          {inConversations ? (
            <ShellDrawer
              id="shell-right-drawer"
              label="Sidebar"
              side="right"
              open={overlay === 'right'}
              onClose={closeOverlay}
              triggerRef={rightToolbarTriggerRef}
            >
              <ConversationSidebar
                conversationId={conversationId}
                collapsed={false}
                onCollapsedChange={prefs.setRightCollapsed}
                overlayOpen
                onCloseOverlay={closeOverlay}
                panelId="shell-right-panel"
              />
            </ShellDrawer>
          ) : null}
        </>
      ) : null}

      <MoreMenu
        open={overlay === 'more'}
        modal={breakpoint === 'narrow'}
        inboxCount={inboxCount}
        onClose={closeOverlay}
        triggerRef={breakpoint === 'narrow' ? moreToolbarButtonRef : moreRailButtonRef}
      />
    </div>
  );
}
