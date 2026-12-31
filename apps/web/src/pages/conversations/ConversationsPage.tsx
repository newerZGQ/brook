import { useLocation, useParams } from 'react-router-dom';
import { ErrorBanner, PageHeader } from '../../components';
import { useShellContext } from '../../shell/outletContext';
import { ConversationPanel } from './ConversationPanel';

export function ConversationsPage() {
  const { conversationId } = useParams<{ conversationId?: string }>();
  const location = useLocation();
  const { startNewConversation, creatingNew } = useShellContext();
  const notice = (location.state as { notice?: string } | null)?.notice;

  return (
    <div className="conversations-page">
      <PageHeader title="Conversations" />
      <ErrorBanner message={notice} />
      <ConversationPanel
        conversationId={conversationId}
        onNewConversation={startNewConversation}
        creatingNew={creatingNew}
      />
    </div>
  );
}
