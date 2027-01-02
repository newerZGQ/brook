import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiClientError, api, errorMessage } from '../../api';
import { agentRuntimeIdLabel } from '../../agent-labels';
import { EmptyState, ErrorBanner, Loading, formatDateTime } from '../../components';
import { useConversation } from '../../hooks';
import { VariantSection } from '../../variant-summary';
import { ConversationMessages } from './ConversationMessages';
import { PendingConfirmationsCard } from './PendingConfirmationsCard';
import { RecommendationCard } from './RecommendationCard';

export function ConversationPanel({
  conversationId,
  onNewConversation,
  creatingNew,
}: {
  conversationId?: string;
  onNewConversation: () => void;
  creatingNew: boolean;
}) {
  const queryClient = useQueryClient();
  const conversationQuery = useConversation(conversationId);
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const conversation = conversationQuery.data;

  const send = useMutation({
    mutationFn: async (text: string) =>
      api<{ ok: boolean; turnId: string }>(
        `/api/conversations/${encodeURIComponent(conversationId ?? '')}/messages`,
        { method: 'POST', body: { text } },
      ),
    onSuccess: () => {
      setDraft('');
      setSendError(null);
      void queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
    onError: (err) => setSendError(errorMessage(err)),
  });

  const cancel = useMutation({
    mutationFn: () =>
      api<{ cancelled: boolean }>(
        `/api/conversations/${encodeURIComponent(conversationId ?? '')}/cancel`,
        { method: 'POST', body: {} },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] });
    },
    onError: (err) => setSendError(errorMessage(err)),
  });

  const submitMessage = () => {
    if (!draft.trim() || send.isPending || conversation?.running) return;
    send.mutate(draft);
  };

  const prefillComposer = (text: string) => {
    setDraft(text);
    setSendError(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  if (!conversationId) {
    return (
      <section className="conversation-panel card" aria-label="Conversation">
        <EmptyState
          title="Start a conversation"
          action={
            <button
              type="button"
              className="button primary"
              disabled={creatingNew}
              onClick={onNewConversation}
            >
              {creatingNew ? 'Starting…' : 'New conversation'}
            </button>
          }
        >
          <p>Ask the assistant to change a Skill, Agent, Workflow or Blueprint, or operate a project.</p>
        </EmptyState>
      </section>
    );
  }

  if (conversationQuery.isLoading) {
    return (
      <section className="conversation-panel card" aria-label="Conversation">
        <Loading label="Loading conversation…" />
      </section>
    );
  }

  if (conversationQuery.isError) {
    const error = conversationQuery.error;
    if (error instanceof ApiClientError && error.status === 404) {
      return (
        <section className="conversation-panel card" aria-label="Conversation">
          <EmptyState
            title="Conversation not found"
            action={
              <Link className="button" to="/conversations">
                Back to conversations
              </Link>
            }
          >
            <p>The conversation does not exist or was removed.</p>
          </EmptyState>
        </section>
      );
    }
    return (
      <section className="conversation-panel card" aria-label="Conversation">
        <ErrorBanner message={errorMessage(error)} />
      </section>
    );
  }

  if (!conversation) return null;

  return (
    <section className="conversation-panel card" aria-label="Conversation">
      <div className="agent-chat-head conversation-head">
        <h2 title={conversation.title}>{conversation.title}</h2>
        <div className="muted small">
          {agentRuntimeIdLabel(conversation.runtime)}
          {conversation.model ? ` · ${conversation.model}` : ''}
          {conversation.project_id ? (
            <>
              {' · project '}
              <Link to={`/projects/${encodeURIComponent(conversation.project_id)}`}>
                {conversation.project_id}
              </Link>
            </>
          ) : null}
          {' · '}
          {formatDateTime(conversation.created_at)}
        </div>
      </div>

      <ConversationMessages conversation={conversation} />

      {conversation.pending_confirmations && conversation.pending_confirmations.length > 0 ? (
        <PendingConfirmationsCard
          conversationId={conversation.id}
          confirmations={conversation.pending_confirmations}
        />
      ) : null}

      <VariantSection conversationId={conversation.id} />

      {conversation.open_recommendation ? (
        <RecommendationCard
          conversationId={conversation.id}
          recommendation={conversation.open_recommendation}
          onPrefillComposer={prefillComposer}
        />
      ) : null}

      {conversation.error && (
        <ErrorBanner
          message={`${conversation.error.message}${
            conversation.error.code === 'session_missing'
              ? ' Start a new conversation to continue with clean context.'
              : ''
          }`}
        />
      )}
      {conversation.unanswered && !conversation.error && !conversation.running && (
        <p className="banner warning">
          The last message has no reply. The turn may have been interrupted or the server
          restarted; the SDK context is only resumed if its session is still available.
        </p>
      )}
      <ErrorBanner message={sendError} onDismiss={() => setSendError(null)} />

      <div className="agent-composer">
        <textarea
          ref={textareaRef}
          rows={3}
          value={draft}
          aria-label="Message"
          placeholder="Ask the assistant to change a Skill, Agent, Workflow, Blueprint, or operate a project…"
          disabled={conversation.running || send.isPending}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              submitMessage();
            }
          }}
        />
        <div className="agent-composer-actions">
          <span className="muted small">⌘/Ctrl + Enter to send</span>
          {conversation.running ? (
            <button
              type="button"
              className="button"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
            >
              {cancel.isPending ? 'Stopping…' : 'Stop'}
            </button>
          ) : (
            <button
              type="button"
              className="button primary"
              disabled={!draft.trim() || send.isPending}
              onClick={submitMessage}
            >
              {send.isPending ? 'Sending…' : 'Send'}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
