import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../api';
import { kindLabels } from '../agent-labels';
import { useInbox } from '../hooks';
import { EmptyState, ErrorBanner, Field, Loading, PageHeader } from '../components';
import type { InboxItem } from '@brook/contracts';
import type { AgentDetail, ProjectResponse } from '../types';

function InboxQuestionItem({
  item,
  questionId,
}: {
  item: InboxItem;
  questionId: string;
}) {
  const queryClient = useQueryClient();
  const [answer, setAnswer] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const agentUrl = `/api/projects/${encodeURIComponent(item.projectId)}/agents/${encodeURIComponent(
    item.agentId,
  )}`;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['inbox'] });
    void queryClient.invalidateQueries({ queryKey: ['agent', item.projectId, item.agentId] });
    void queryClient.invalidateQueries({ queryKey: ['project', item.projectId] });
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    void queryClient.invalidateQueries({ queryKey: ['events', item.projectId] });
  };

  const submitAnswer = useMutation({
    mutationFn: async (text: string) => {
      // Use the agent's current revision rather than a revision cached with the
      // inbox item; the question may have been closed or answered elsewhere.
      const detail = await api<AgentDetail>(agentUrl);
      return api<ProjectResponse>(
        `${agentUrl}/questions/${encodeURIComponent(questionId)}/answer`,
        { method: 'POST', body: { answer: text }, ifMatch: detail.state.revision },
      );
    },
    onSuccess: () => {
      setAnswer('');
      setLocalError(null);
      invalidate();
    },
    onError: (err) => {
      setLocalError(errorMessage(err));
      invalidate();
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = answer.trim();
    if (!text || submitAnswer.isPending) return;
    submitAnswer.mutate(text);
  };

  return (
    <li>
      <div className="inbox-row inbox-row-question">
        <div className="inbox-question-head">
          <div>
            <div className="inbox-kind">
              <span className={`pill kind-${item.kind}`}>{kindLabels[item.kind]}</span>
            </div>
            <div className="inbox-title">{item.agentTitle}</div>
          </div>
          <div className="muted small">Round {item.round}</div>
        </div>
        {item.questionPreview && (
          <p className="question-text inbox-question-text">{item.questionPreview}</p>
        )}
        <form className="inbox-answer" onSubmit={submit}>
          <Field
            label="Your answer"
            hint="Sent to the waiting agent attempt. Answering does not approve the agent."
          >
            <textarea
              rows={3}
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              placeholder="Type your answer…"
              aria-label={`Answer question for ${item.agentTitle}`}
            />
          </Field>
          <div className="button-row">
            <button
              type="submit"
              className="button primary small"
              disabled={!answer.trim() || submitAnswer.isPending}
            >
              {submitAnswer.isPending ? 'Submitting…' : 'Submit answer'}
            </button>
            <Link
              className="button ghost small"
              to={`/projects/${item.projectId}/agents/${item.agentId}`}
            >
              Open agent →
            </Link>
          </div>
        </form>
        <ErrorBanner message={localError} />
      </div>
    </li>
  );
}

function InboxActionItem({ item }: { item: InboxItem }) {
  const externalUrl =
    item.url && /^https?:\/\//i.test(item.url) ? item.url : undefined;
  const summary =
    item.summary && item.summary.length > 240
      ? `${item.summary.slice(0, 240)}…`
      : item.summary;
  const externalLabel = `Open ${item.title ?? item.agentTitle} (opens in a new tab)`;
  const agentUrl = `/projects/${encodeURIComponent(item.projectId)}/agents/${encodeURIComponent(
    item.agentId,
  )}`;
  return (
    <li>
      <div className="inbox-row inbox-row-action">
        <div>
          <div className="inbox-kind">
            <span className={`pill kind-${item.kind}`}>{kindLabels[item.kind]}</span>
          </div>
          <div className="inbox-title">{item.title ?? item.agentTitle}</div>
          {summary && <p className="question-text inbox-action-text">{summary}</p>}
          <div className="muted small">{item.agentTitle}</div>
          <div className="button-row">
            {externalUrl && (
              <a
                className="button primary small"
                href={externalUrl}
                target="_blank"
                rel="noreferrer noopener"
                aria-label={externalLabel}
                title={externalLabel}
              >
                Open link ↗
              </a>
            )}
            <Link className="button ghost small" to={agentUrl}>
              Open agent →
            </Link>
          </div>
        </div>
        <div className="muted small">Round {item.round}</div>
      </div>
    </li>
  );
}

export function InboxPage() {
  const inbox = useInbox();
  const items = inbox.data?.items ?? [];
  const groups = new Map<string, InboxItem[]>();
  for (const item of items) {
    const list = groups.get(item.projectId) ?? [];
    list.push(item);
    groups.set(item.projectId, list);
  }
  return (
    <div>
      <PageHeader
        title="Inbox"
        subtitle="Items that need your attention across projects."
      />
      <ErrorBanner message={inbox.error ? String((inbox.error as Error).message) : null} />
      {inbox.isLoading ? (
        <Loading label="Loading inbox…" />
      ) : items.length === 0 ? (
        <EmptyState title="Inbox is empty">
          <p>Nothing needs your attention right now.</p>
        </EmptyState>
      ) : (
        <div className="inbox-groups">
          {[...groups.entries()].map(([projectId, projectItems]) => (
            <div className="card" key={projectId}>
              <div className="card-head">
                <h2>{projectItems[0]?.projectName ?? projectId}</h2>
                <Link to={`/projects/${projectId}`} className="small">
                  Open project →
                </Link>
              </div>
              <ul className="inbox-list">
                {projectItems.map((item) =>
                  item.kind === 'agent_question' && item.questionId ? (
                    <InboxQuestionItem
                      key={item.id}
                      item={item}
                      questionId={item.questionId}
                    />
                  ) : item.kind === 'owner_action_required' ? (
                    <InboxActionItem key={item.id} item={item} />
                  ) : (
                    <li key={item.id}>
                      <Link
                        to={`/projects/${projectId}/agents/${item.agentId}`}
                        className="inbox-row"
                      >
                        <div>
                          <div className="inbox-kind">
                            <span className={`pill kind-${item.kind}`}>
                              {kindLabels[item.kind]}
                            </span>
                          </div>
                          <div className="inbox-title">{item.agentTitle}</div>
                          {item.kind === 'review_due' && item.aiDraft && (
                            <div className="muted small">AI draft available</div>
                          )}
                          {item.kind === 'review_due' && !item.aiDraft && (
                            <div className="muted small">
                              No automated worker — do the work, then review.
                            </div>
                          )}
                          {item.kind === 'owner_work_required' && (
                            <div className="muted small">
                              No automated worker — do this step yourself, then submit.
                            </div>
                          )}
                          {item.kind === 'agent_question' && item.questionPreview && (
                            <div className="muted small">
                              {item.questionPreview.length > 240
                                ? `${item.questionPreview.slice(0, 240)}…`
                                : item.questionPreview}
                            </div>
                          )}
                          {item.kind === 'gate_blocked' && (
                            <div className="muted small">
                              The coordinator gate stopped and waits for your decision.
                            </div>
                          )}
                          {item.kind === 'waiting_for_worker' && (
                            <div className="muted small">
                              No worker is available for this node yet.
                            </div>
                          )}
                        </div>
                        <div className="muted small">Round {item.round}</div>
                      </Link>
                    </li>
                  ),
                )}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
