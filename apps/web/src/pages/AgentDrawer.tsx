import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ConversationDetail } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { agentRuntimeIdLabel } from '../agent-labels';
import {
  EmptyState,
  ErrorBanner,
  Loading,
  formatDateTime,
} from '../components';
import { useAssistantSettings, useConversation, useConversations } from '../hooks';
import { splitProjectPaths } from '../project-links';

function renderMessageText(text: string): ReactNode[] {
  return splitProjectPaths(text).map((segment, index) =>
    segment.type === 'link' && segment.to ? (
      <Link key={`link-${index}`} to={segment.to}>
        {segment.text}
      </Link>
    ) : (
      <Fragment key={`text-${index}`}>{segment.text}</Fragment>
    ),
  );
}

export function AgentDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const conversationsQuery = useConversations();
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const conversationQuery = useConversation(open ? conversationId : undefined);
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const assistantSettings = useAssistantSettings();

  const conversation = conversationQuery.data;
  const conversations = conversationsQuery.data ?? [];
  const route = assistantSettings.data;
  const routeSummary = route
    ? [
        route.runtime ? agentRuntimeIdLabel(route.runtime) : 'first available runtime',
        route.model || 'runtime default model',
      ].join(' · ')
    : null;

  useEffect(() => {
    if (!open || conversationId || !conversationsQuery.data) return;
    const first = conversationsQuery.data[0];
    if (first) setConversationId(first.id);
  }, [open, conversationId, conversationsQuery.data]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const newConversation = useMutation({
    mutationFn: () =>
      api<ConversationDetail>('/api/conversations', {
        method: 'POST',
        body: {},
      }),
    onSuccess: (created) => {
      setCreateError(null);
      setConversationId(created.id);
      setDraft('');
      setSendError(null);
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['conversation', created.id] });
    },
    onError: (err) => setCreateError(errorMessage(err)),
  });

  const startConversation = () => {
    if (newConversation.isPending) return;
    setCreateError(null);
    newConversation.mutate();
  };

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

  const selectConversation = (nextId: string) => {
    setConversationId(nextId);
    setDraft('');
    setSendError(null);
  };

  const submitMessage = () => {
    if (!draft.trim() || send.isPending || conversation?.running) return;
    send.mutate(draft);
  };

  if (!open) return null;

  return (
    <>
      <aside
        id="agent-drawer"
        className="agent-drawer"
        role="dialog"
        aria-modal="false"
        aria-label="AI assistant"
      >
        <div className="agent-drawer-head">
          <div>
            <div className="agent-drawer-title">Assistant</div>
            <div className="muted small">Edit libraries or operate projects from any page.</div>
          </div>
          <div className="agent-drawer-head-actions">
            <button
              type="button"
              className="button small"
              disabled={newConversation.isPending}
              title={
                routeSummary
                  ? `New conversation — ${routeSummary} (Settings)`
                  : 'New conversation using the runtime and model from Settings.'
              }
              onClick={startConversation}
            >
              {newConversation.isPending ? 'Starting…' : 'New'}
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Close AI assistant"
              title="Close"
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </div>

        <div className="agent-drawer-bar">
          <select
            className="agent-session-select"
            aria-label="Conversation"
            value={conversationId ?? ''}
            disabled={conversationsQuery.isLoading || conversations.length === 0}
            onChange={(event) => {
              if (event.target.value) selectConversation(event.target.value);
            }}
          >
            {!conversationId && (
              <option value="">
                {conversationsQuery.isLoading
                  ? 'Loading conversations…'
                  : conversations.length === 0
                    ? 'No conversations yet'
                    : 'Select conversation…'}
              </option>
            )}
            {conversations.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
                {item.running ? ' · running' : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="agent-drawer-body">
          <ErrorBanner message={createError} onDismiss={() => setCreateError(null)} />
          {conversationsQuery.isError ? (
            <ErrorBanner message={errorMessage(conversationsQuery.error)} />
          ) : !conversationId ? (
            conversationsQuery.isLoading ? (
              <Loading label="Loading conversations…" />
            ) : (
              <EmptyState
                title="Start a conversation"
                action={
                  <button
                    type="button"
                    className="button primary"
                    disabled={newConversation.isPending}
                    onClick={startConversation}
                  >
                    {newConversation.isPending ? 'Starting…' : 'New conversation'}
                  </button>
                }
              >
                <p>Ask the assistant to change a Skill, Agent, Workflow or Blueprint, or operate a project.</p>
              </EmptyState>
            )
          ) : conversationQuery.isLoading ? (
            <Loading label="Loading conversation…" />
          ) : conversationQuery.isError ? (
            <ErrorBanner message={errorMessage(conversationQuery.error)} />
          ) : conversation ? (
            <>
              <div className="agent-chat-head">
                <h2>{conversation.title}</h2>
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

              <div className="agent-messages" aria-live="polite">
                {conversation.messages.length === 0 ? (
                  <p className="muted">
                    Ask for a change in plain language. The agent reads the current files first,
                    validates a draft, then writes through Brook tools. Start a new conversation
                    at any time to begin with a clean model context.
                  </p>
                ) : (
                  conversation.messages.map((message, index) => (
                    <div
                      key={`${message.at}-${index}`}
                      className={`agent-message agent-message-${message.role}`}
                    >
                      <div className="agent-message-meta">
                        {message.role === 'user' ? 'You' : 'Assistant'} · {formatDateTime(message.at)}
                      </div>
                      <div className="agent-message-text">{renderMessageText(message.text)}</div>
                    </div>
                  ))
                )}
                {conversation.running && (
                  <div className="agent-running" role="status">
                    <span className="agent-running-dot" aria-hidden="true" />
                    Assistant is working…
                  </div>
                )}
              </div>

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
                  rows={3}
                  value={draft}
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
            </>
          ) : null}
        </div>
      </aside>
    </>
  );
}
