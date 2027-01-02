import { useLocation, useParams } from 'react-router-dom';
import { ErrorBanner, PageHeader } from '../../components';
import { useShellContext } from '../../shell/outletContext';
import { useShellBreakpoint } from '../../shell/useLayoutPreferences';
import { ConversationPanel } from './ConversationPanel';

export function ConversationsPage() {
  const { conversationId } = useParams<{ conversationId?: string }>();
  const location = useLocation();
  const { startNewConversation, creatingNew } = useShellContext();
  const notice = (location.state as { notice?: string } | null)?.notice;
  // Desktop widths no longer render the page heading: the conversation rail
  // already names the page and an open conversation carries its own title. At
  // narrow widths only the empty state keeps the heading, because it registers
  // the "Conversations" title the narrow toolbar shows when no conversation is
  // open; an open conversation's title comes from the toolbar itself.
  const breakpoint = useShellBreakpoint();
  const showHeader = breakpoint === 'narrow' && !conversationId;
  // An open conversation is the page itself on a phone: styles.css drops the page
  // gutter and the panel's card chrome for this state so the transcript and the
  // composer use the whole screen width instead of sitting in a rounded bubble.
  const detailClass = conversationId ? 'conversations-page is-detail' : 'conversations-page';

  return (
    <div className={detailClass}>
      {showHeader ? <PageHeader title="Conversations" /> : null}
      <ErrorBanner message={notice} />
      <ConversationPanel
        conversationId={conversationId}
        onNewConversation={startNewConversation}
        creatingNew={creatingNew}
      />
    </div>
  );
}
