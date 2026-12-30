import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ConversationDetail } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { agentAdapterLabel, agentRuntimeIdLabel } from '../agent-labels';
import {
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  formatDateTime,
} from '../components';
import { useConversation, useConversations, useRuntimeModels, useRuntimes } from '../hooks';
import type { RuntimeInfo } from '../types';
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

function conversationRuntimes(runtimeList: RuntimeInfo[]): RuntimeInfo[] {
  return runtimeList
    .filter((runtime) => runtime.registered && runtime.capabilities?.conversation === true)
    .sort((a, b) => {
      const rank = (runtime: RuntimeInfo) =>
        runtime.id === 'dsh' ? 0 : runtime.id === 'codex' ? 1 : runtime.adapter === 'builtin:fake' ? 99 : 50;
      return rank(a) - rank(b);
    });
}

function runtimeLabel(runtime: RuntimeInfo): string {
  return runtime.displayName ?? agentAdapterLabel(runtime.adapter);
}

function NewConversationModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (conversation: ConversationDetail) => void;
}) {
  const queryClient = useQueryClient();
  const runtimesQuery = useRuntimes();
  const runtimes = conversationRuntimes(runtimesQuery.data ?? []);
  const [runtimeId, setRuntimeId] = useState('');
  const [model, setModel] = useState('');
  const [provider, setProvider] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState('');
  const [error, setError] = useState<string | null>(null);
  const effectiveRuntimeId = runtimeId || runtimes[0]?.id || '';
  const selectedRuntime = runtimes.find((runtime) => runtime.id === effectiveRuntimeId);
  const modelDiscovery =
    selectedRuntime?.adapter === 'builtin:dsh' || selectedRuntime?.adapter === 'builtin:codex';
  const modelsQuery = useRuntimeModels(modelDiscovery ? effectiveRuntimeId : undefined);
  const discoveredModels = modelDiscovery ? (modelsQuery.data?.models ?? []) : [];
  const useModelSelect = modelDiscovery && !modelsQuery.isError && discoveredModels.length > 0;

  const create = useMutation({
    mutationFn: () =>
      api<ConversationDetail>('/api/conversations', {
        method: 'POST',
        body: {
          runtime: effectiveRuntimeId,
          ...(model.trim() ? { model: model.trim() } : {}),
          ...(provider.trim() ? { provider: provider.trim() } : {}),
          ...(reasoningEffort.trim() ? { reasoning_effort: reasoningEffort.trim() } : {}),
        },
      }),
    onSuccess: (conversation) => {
      setError(null);
      setModel('');
      setProvider('');
      setReasoningEffort('');
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      onCreated(conversation);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  if (!open) return null;

  const close = () => {
    setError(null);
    create.reset();
    onClose();
  };

  return (
    <Modal
      title="New conversation"
      onClose={close}
      footer={
        <>
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!effectiveRuntimeId || create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending ? 'Starting…' : 'Start conversation'}
          </button>
        </>
      }
    >
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
      <p className="muted small">
        Conversations are local. The assistant can read Brook’s libraries and projects, and write
        through Brook’s validated tools. Runtime and model are fixed for this conversation.
      </p>
      {runtimesQuery.isLoading ? (
        <Loading label="Loading agent runtimes…" />
      ) : runtimes.length === 0 ? (
        <ErrorBanner message="No registered agent runtime supports conversations. Configure DSH or Codex in Settings first." />
      ) : (
        <>
          <Field
            label="Runtime"
            hint="Uses the same agentRuntimes configuration and credentials as workflow Agents. Unhealthy runtimes remain selectable and will report the error on send."
          >
            <select
              value={effectiveRuntimeId}
              onChange={(event) => {
                setRuntimeId(event.target.value);
                setModel('');
                setProvider('');
                setReasoningEffort('');
              }}
            >
              {runtimes.map((runtime) => (
                <option key={runtime.id} value={runtime.id}>
                  {runtimeLabel(runtime)} ({runtime.id})
                  {runtime.health?.ok === false ? ' — unavailable' : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Model"
            hint={
              modelDiscovery
                ? modelsQuery.isError
                  ? `Could not load models: ${errorMessage(modelsQuery.error)}. Enter a model ID or leave blank for the runtime default.`
                  : 'Loaded from the runtime. Leave blank for the runtime default.'
                : 'Optional model ID. Leave blank for the runtime default.'
            }
          >
            {useModelSelect ? (
              <select value={model} onChange={(event) => setModel(event.target.value)}>
                <option value="">Runtime default</option>
                {discoveredModels.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name && item.name !== item.id ? `${item.name} (${item.id})` : item.id}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder="Runtime default"
              />
            )}
          </Field>
          <details className="prompt-details">
            <summary>Advanced model options</summary>
            <Field label="Provider" hint="Optional provider id, mainly for DSH.">
              <input
                value={provider}
                placeholder="e.g. deepseek-official"
                onChange={(event) => setProvider(event.target.value)}
              />
            </Field>
            <Field label="Reasoning effort" hint="Optional, for runtimes that support it.">
              <input
                value={reasoningEffort}
                placeholder="e.g. high"
                onChange={(event) => setReasoningEffort(event.target.value)}
              />
            </Field>
          </details>
          {selectedRuntime?.health?.ok === false && (
            <p className="muted small">
              Runtime health: {selectedRuntime.health.details ?? 'unavailable'}. You can still start
              the conversation; sending will show the runtime error.
            </p>
          )}
        </>
      )}
    </Modal>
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
  const [newOpen, setNewOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);

  const conversation = conversationQuery.data;
  const conversations = conversationsQuery.data ?? [];

  useEffect(() => {
    if (!open || conversationId || !conversationsQuery.data) return;
    const first = conversationsQuery.data[0];
    if (first) setConversationId(first.id);
  }, [open, conversationId, conversationsQuery.data]);

  useEffect(() => {
    if (!open || newOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, newOpen, onClose]);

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
            <button type="button" className="button small" onClick={() => setNewOpen(true)}>
              New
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
          {conversationsQuery.isError ? (
            <ErrorBanner message={errorMessage(conversationsQuery.error)} />
          ) : !conversationId ? (
            conversationsQuery.isLoading ? (
              <Loading label="Loading conversations…" />
            ) : (
              <EmptyState
                title="Start a conversation"
                action={
                  <button type="button" className="button primary" onClick={() => setNewOpen(true)}>
                    New conversation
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

      {newOpen && (
        <NewConversationModal
          open
          onClose={() => setNewOpen(false)}
          onCreated={(conversation) => {
            setNewOpen(false);
            setConversationId(conversation.id);
            setDraft('');
            setSendError(null);
            void queryClient.invalidateQueries({ queryKey: ['conversations'] });
          }}
        />
      )}
    </>
  );
}
