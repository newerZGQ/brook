import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { askUserLevelLabels, phaseLabels, type AgentQuestion } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { agentRuntimeIdLabel } from '../agent-labels';
import { useAgentDetail, useProject } from '../hooks';
import {
  ErrorBanner,
  Field,
  formatDateTime,
  InfoBanner,
  Loading,
  Modal,
  AgentStatusBadge,
  PageHeader,
  PassMethodLabel,
  relativeTime,
} from '../components';
import type { IoAvailability, AgentDetail, ProjectResponse } from '../types';

type AgentAction =
  | 'submit'
  | 'approve'
  | 'reject'
  | 'retry'
  | 'coordinator'
  | 'stop-agent'
  | 'cancel-waiting'
  | 'accept-gate'
  | 'reopen-gate'
  | 'stop-gate';

interface ActionVariables {
  action: AgentAction;
  body: Record<string, unknown>;
  revision: number;
}

const failureLabels: Record<string, string> = {
  rejected: 'Rejected by owner',
  aborted_by_owner: 'Stopped by owner',
  dispatch_cancelled: 'Waiting cancelled by owner',
  missing_inputs: 'Required inputs or parameters are missing',
  missing_outputs: 'Declared outputs are missing',
  agent_failed: 'Automation failed',
  loop_stopped: 'Workflow loop stopped by owner',
};

const attemptStatusLabels: Record<string, string> = {
  succeeded: 'Succeeded',
  failed: 'Failed',
  aborted: 'Stopped',
};

function humanizeToken(value: string): string {
  const text = value.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const questionStatusLabels: Record<AgentQuestion['status'], string> = {
  open: 'Waiting for answer',
  answered: 'Answered',
  closed: 'Closed',
};

const questionCloseLabels: Record<string, string> = {
  stopped_by_owner: 'Stopped by owner',
  attempt_failed: 'Attempt failed',
  attempt_timeout: 'Attempt timed out',
  attempt_aborted: 'Attempt aborted',
  attempt_ended: 'Attempt ended',
  service_restart: 'Service restarted',
};

const waitingLabels: Record<string, string> = {
  worker_unavailable: 'Waiting for its execution worker',
};

interface IoSummary {
  text: string;
  tone: 'good' | 'warn';
}

function ioStatusText(item: IoAvailability): string {
  if (!item.exists) return 'Missing';
  if (item.kind === 'directory') return item.nonEmpty ? 'Directory (non-empty)' : 'Directory (empty)';
  return item.nonEmpty ? 'Present' : 'Empty';
}

function ioStatusClass(item: IoAvailability): 'good' | 'warn' | 'bad' | 'muted' {
  if (!item.exists) return item.required ? 'bad' : 'muted';
  if (!item.nonEmpty && item.required) return 'warn';
  return 'good';
}

function inputsSummary(items: IoAvailability[]): IoSummary | null {
  const required = items.filter((item) => item.required);
  if (required.length === 0) return null;
  const blocked = required.filter((item) => ioStatusClass(item) !== 'good').length;
  if (blocked === 0) return { text: 'All required inputs ready', tone: 'good' };
  return {
    text: `${blocked} required input${blocked === 1 ? '' : 's'} missing or empty`,
    tone: 'warn',
  };
}

function attemptStatusClass(status: string): 'good' | 'bad' | 'warn' | 'muted' {
  if (status === 'succeeded') return 'good';
  if (status === 'failed') return 'bad';
  if (status === 'aborted') return 'warn';
  return 'muted';
}

function workerKindLabel(definition: AgentDetail['definition']): string {
  if (definition.ai) return 'AI automation';
  if (definition.script) return 'Script automation';
  if (definition.push) return 'Push transfer';
  if (definition.pull) return 'Pull transfer';
  return 'Manual';
}

function IoSectionHead({
  title,
  hint,
  summary,
}: {
  title: string;
  hint: ReactNode;
  summary?: IoSummary | null;
}) {
  return (
    <div className="io-section-head">
      <h3>{title}</h3>
      <span className="io-section-meta">
        {summary && <span className={`pill ${summary.tone}`}>{summary.text}</span>}
        <span className="muted small">{hint}</span>
      </span>
    </div>
  );
}

function IoTable({
  title,
  hint,
  summary,
  items,
  projectId,
}: {
  title: string;
  hint: ReactNode;
  summary?: IoSummary | null;
  items: IoAvailability[];
  projectId: string;
}) {
  return (
    <section className="io-section">
      <IoSectionHead title={title} hint={hint} summary={summary} />
      {items.length === 0 ? (
        <p className="muted small">None declared for this agent.</p>
      ) : (
        <table className="io-table responsive-table">
          <thead>
            <tr>
              <th>Path</th>
              <th>Required</th>
              <th>Status</th>
              <th>Description</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const href =
                item.kind === 'directory'
                  ? `/projects/${projectId}/files?dir=${encodeURIComponent(item.path)}`
                  : `/projects/${projectId}/files?path=${encodeURIComponent(item.path)}`;
              return (
                <tr key={item.path}>
                  <td data-label="Path">
                    <Link to={href} className="mono-link">
                      {item.path}
                    </Link>
                  </td>
                  <td data-label="Required">{item.required ? 'Required' : 'Optional'}</td>
                  <td data-label="Status">
                    <span className={`pill ${ioStatusClass(item)}`}>{ioStatusText(item)}</span>
                  </td>
                  <td className="muted small" data-label="Description">
                    {item.description ?? '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

function StringParamsTable({
  params,
  projectId,
}: {
  params: NonNullable<AgentDetail['definition']['string_params']>;
  projectId: string;
}) {
  const href = `/projects/${projectId}/files?path=${encodeURIComponent(params.path)}`;
  return (
    <section className="io-section">
      <IoSectionHead
        title="String parameters"
        hint={
          <>
            JSON file · <Link to={href}>{params.path}</Link>
          </>
        }
      />
      <table className="io-table responsive-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Required</th>
            <th>Description</th>
          </tr>
        </thead>
        <tbody>
          {params.entries.map((entry) => (
            <tr key={entry.name}>
              <td data-label="Name">
                <code>{entry.name}</code>
              </td>
              <td data-label="Required">{entry.required ? 'Required' : 'Optional'}</td>
              <td className="muted small" data-label="Description">
                {entry.description || '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function DeclaredOutputsTable({
  items,
  projectId,
}: {
  items: AgentDetail['definition']['outputs'];
  projectId: string;
}) {
  return (
    <section className="io-section">
      <IoSectionHead
        title="Declared outputs"
        hint="Workspace paths · checked after AI/script automation"
      />
      {items.length === 0 ? (
        <p className="muted small">None declared for this agent.</p>
      ) : (
        <table className="io-table responsive-table">
          <thead>
            <tr>
              <th>Path</th>
              <th>Description</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const href = item.path.endsWith('/')
                ? `/projects/${projectId}/files?dir=${encodeURIComponent(item.path)}`
                : `/projects/${projectId}/files?path=${encodeURIComponent(item.path)}`;
              return (
                <tr key={item.path}>
                  <td data-label="Path">
                    <Link to={href} className="mono-link">
                      {item.path}
                    </Link>
                  </td>
                  <td className="muted small" data-label="Description">
                    {item.description || '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

function statusBanner(detail: AgentDetail) {
  const { state, definition, ai } = detail;
  if (state.status === 'running' && state.phase === 'ai_drafting') {
    const workerName =
      ai.workerKind === 'script'
        ? 'Script automation'
        : ai.workerKind === 'ai'
          ? 'AI automation'
          : ai.workerKind === 'push'
            ? 'Push transfer'
            : ai.workerKind === 'pull'
              ? 'Pull transfer'
              : 'Automation';
    return (
      <InfoBanner>
        {workerName} is running this step for round {state.round}
        {!state.ai.active_attempt_id ? ' (queued)' : ''}.
      </InfoBanner>
    );
  }
  if (state.status === 'running' && state.phase === 'waiting_for_worker') {
    return (
      <InfoBanner>
        Waiting for execution worker <code>{definition.worker ?? 'local'}</code> to accept this round. No
        execution timeout is running while the worker is unavailable.
      </InfoBanner>
    );
  }
  if (state.status === 'running' && state.phase === 'awaiting_answer') {
    return (
      <InfoBanner>
        AI is waiting for your answer in round {state.round}. Answer below to let the same attempt continue,
        or stop the agent to end this attempt.
      </InfoBanner>
    );
  }
  if (state.status === 'running' && state.phase === 'awaiting_review') {
    return <InfoBanner>Ready for your review.</InfoBanner>;
  }
  if (state.status === 'running' && state.phase === 'awaiting_gate') {
    if (detail.gate?.blockedReason) {
      return (
        <InfoBanner>
          Coordinator gate is waiting for your decision ({humanizeToken(detail.gate.blockedReason)}).
          Accept the completion, grant one more return, or stop the agent below.
        </InfoBanner>
      );
    }
    return (
      <InfoBanner>
        Round {state.round} completed; waiting for the coordinator to allow the workflow to
        continue.
      </InfoBanner>
    );
  }
  if (state.status === 'failed') {
    return (
      <div className="banner error">
        Failed in round {state.round}: {failureLabels[state.failure_reason ?? ''] ?? state.failure_reason ?? 'unknown reason'}.
      </div>
    );
  }
  if (state.status === 'passed') {
    return <InfoBanner>This agent passed in round {state.round}.</InfoBanner>;
  }
  if (state.status === 'not_run') {
    return (
      <InfoBanner>
        This agent will start automatically once the project starts and upstream agents pass.
      </InfoBanner>
    );
  }
  if (definition.pass_method === 'owner_submit' && state.phase === 'human_work') {
    return <InfoBanner>Prepare the workspace files in Files, then use Submit when ready.</InfoBanner>;
  }
  return null;
}

export function AgentPage() {
  const { projectId = '', agentId = '' } = useParams();
  const queryClient = useQueryClient();
  const detail = useAgentDetail(projectId, agentId);
  const project = useProject(projectId);
  const [comment, setComment] = useState('');
  const [newComment, setNewComment] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [retryOpen, setRetryOpen] = useState(false);
  const [retryNote, setRetryNote] = useState('');
  const [answerDraft, setAnswerDraft] = useState<{ questionId: string; text: string } | null>(
    null,
  );

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['agent', projectId, agentId] });
    void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    void queryClient.invalidateQueries({ queryKey: ['events', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['inbox'] });
  };

  const action = useMutation({
    mutationFn: (vars: ActionVariables) =>
      api<ProjectResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agentId)}/${vars.action}`,
        { method: 'POST', body: vars.body, ifMatch: vars.revision },
      ),
    onSuccess: () => {
      setLocalError(null);
      setComment('');
      setRetryOpen(false);
      setRetryNote('');
      invalidate();
    },
    onError: (err) => {
      setLocalError(errorMessage(err));
      invalidate();
    },
  });

  const answerQuestion = useMutation({
    mutationFn: (vars: { questionId: string; answer: string; revision: number }) =>
      api<ProjectResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(
          agentId,
        )}/questions/${encodeURIComponent(vars.questionId)}/answer`,
        { method: 'POST', body: { answer: vars.answer }, ifMatch: vars.revision },
      ),
    onSuccess: () => {
      setAnswerDraft(null);
      setLocalError(null);
      invalidate();
    },
    onError: (err) => {
      setLocalError(errorMessage(err));
      invalidate();
    },
  });

  const addComment = useMutation({
    mutationFn: () =>
      api<{ comment: unknown }>(
        `/api/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agentId)}/comments`,
        { method: 'POST', body: { body: newComment } },
      ),
    onSuccess: () => {
      setNewComment('');
      setLocalError(null);
      invalidate();
    },
    onError: (err) => setLocalError(errorMessage(err)),
  });

  const updateComment = useMutation({
    mutationFn: (vars: { commentId: string; status: 'open' | 'resolved' }) =>
      api<unknown>(
        `/api/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(
          agentId,
        )}/comments/${encodeURIComponent(vars.commentId)}`,
        { method: 'PATCH', body: { status: vars.status } },
      ),
    onSuccess: () => {
      setLocalError(null);
      invalidate();
    },
    onError: (err) => setLocalError(errorMessage(err)),
  });

  if (detail.isLoading) return <Loading label="Loading agent…" />;
  if (detail.error) return <ErrorBanner message={errorMessage(detail.error)} />;
  if (!detail.data) return null;
  const agent = detail.data;
  const { state, definition, ai, availableActions } = agent;
  const agentTitles = new Map(
    (project.data?.workflow.agents ?? []).map((entry) => [entry.id, entry.title]),
  );
  const agentTitle = (id: string) => agentTitles.get(id) ?? id;
  const can = (name: string) => availableActions.includes(name);
  const openQuestion = agent.questions.find((question) => question.status === 'open') ?? null;
  const answerText =
    openQuestion && answerDraft?.questionId === openQuestion.id ? answerDraft.text : '';
  const error =
    localError ||
    (action.error ? errorMessage(action.error) : null) ||
    (answerQuestion.error ? errorMessage(answerQuestion.error) : null);
  const workerLabel = workerKindLabel(definition);
  const inputSummary = inputsSummary(agent.inputs);
  const showReviewPanel =
    definition.pass_method === 'review' && state.phase === 'awaiting_review';
  const showSubmitPanel =
    definition.pass_method === 'owner_submit' && state.status === 'running';
  const hasOwnerActions =
    can('cancel-waiting') ||
    can('accept-gate') ||
    showReviewPanel ||
    showSubmitPanel ||
    can('retry');

  const runAction = (actionName: AgentAction, body: Record<string, unknown>) => {
    setLocalError(null);
    action.mutate({ action: actionName, body, revision: state.revision });
  };

  const submit = () => runAction('submit', {});
  const approve = () => runAction('approve', { ...(comment.trim() ? { comment: comment.trim() } : {}) });
  const reject = () => runAction('reject', { ...(comment.trim() ? { comment: comment.trim() } : {}) });
  const submitAnswer = () => {
    if (!openQuestion || !answerText.trim()) return;
    setLocalError(null);
    answerQuestion.mutate({
      questionId: openQuestion.id,
      answer: answerText.trim(),
      revision: state.revision,
    });
  };
  const stopAgent = () => {
    if (!openQuestion) return;
    runAction('stop-agent', {});
  };

  const confirmRetry = () => {
    setLocalError(null);
    action.mutate({
      action: 'retry',
      body: { ...(retryNote.trim() ? { note: retryNote.trim() } : {}) },
      revision: state.revision,
    });
  };

  return (
    <div className="agent-page">
      <PageHeader
        breadcrumb={
          <Link to={`/projects/${projectId}`}>← {project.data?.project.name ?? 'Project'}</Link>
        }
        title={
          <span className="title-with-badge">
            {definition.title} <AgentStatusBadge agent={state} />
          </span>
        }
        subtitle={
          <>
            <PassMethodLabel method={definition.pass_method} /> · Execution worker:{' '}
            <code>{definition.worker ?? 'local'}</code>
          </>
        }
        actions={
          <Link className="button" to={`/projects/${projectId}/files`}>
            Files
          </Link>
        }
      />
      <ErrorBanner message={error} />
      {!(openQuestion && state.phase === 'awaiting_answer') && statusBanner(agent)}
      {openQuestion && state.phase === 'awaiting_answer' && (
        <div className="card question-card" id="agent-question">
          <div className="card-head">
            <h2>Waiting for your answer</h2>
            <span className="muted small">
              Round {openQuestion.round} · Asked {formatDateTime(openQuestion.asked_at)}
            </span>
          </div>
          <p className="question-text">{openQuestion.question}</p>
          <Field
            label="Your answer"
            hint="Sent to the waiting attempt; answering does not pass the agent."
          >
            <textarea
              rows={3}
              value={answerText}
              onChange={(event) =>
                setAnswerDraft({ questionId: openQuestion.id, text: event.target.value })
              }
              placeholder="Type your answer…"
            />
          </Field>
          <div className="button-row">
            <button
              type="button"
              className="button primary"
              disabled={!answerText.trim() || answerQuestion.isPending || action.isPending}
              onClick={submitAnswer}
            >
              {answerQuestion.isPending ? 'Submitting…' : 'Submit answer'}
            </button>
            <button
              type="button"
              className="button danger"
              disabled={!can('stop-agent') || action.isPending || answerQuestion.isPending}
              onClick={stopAgent}
            >
              {action.isPending ? 'Stopping…' : 'Stop agent'}
            </button>
          </div>
        </div>
      )}

      <div className="agent-stats">
        <div className="stat-card">
          <span className="stat-label">Round</span>
          <span>{state.round}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Phase</span>
          <span>{state.phase ? phaseLabels[state.phase] : '—'}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Updated</span>
          <span title={formatDateTime(state.updated_at)}>{relativeTime(state.updated_at)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Automation</span>
          <span>{workerLabel}</span>
        </div>
      </div>

      <div className="agent-detail-layout">
        <div className="agent-detail-main">
          {hasOwnerActions && (
            <div className="card">
              <div className="card-head">
                <h2>Owner actions</h2>
              </div>
              {can('cancel-waiting') && (
                <div className="action-panel">
                  <p className="muted small">
                    This agent has no active attempt yet. Cancelling marks the round failed and
                    leaves the target worker unchanged.
                  </p>
                  <div className="button-row">
                    <button
                      type="button"
                      className="button danger"
                      disabled={action.isPending}
                      onClick={() =>
                        action.mutate({
                          action: 'cancel-waiting',
                          body: {},
                          revision: state.revision,
                        })
                      }
                    >
                      Cancel waiting
                    </button>
                  </div>
                </div>
              )}
              {showReviewPanel && (
                <div className="action-panel">
                  <Field
                    label="Review comment"
                    hint="Optional for Approve and Reject. The comment is included in the generated record file."
                  >
                    <textarea
                      rows={3}
                      value={comment}
                      onChange={(event) => setComment(event.target.value)}
                      placeholder="Explain your decision or what should change…"
                    />
                  </Field>
                  <div className="button-row">
                    <button
                      type="button"
                      className="button primary"
                      disabled={!can('approve') || action.isPending}
                      title={!can('approve') ? 'Required inputs are missing' : undefined}
                      onClick={approve}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="button danger"
                      disabled={!can('reject') || action.isPending}
                      onClick={reject}
                    >
                      Reject
                    </button>
                  </div>
                  {!can('approve') && (
                    <p className="muted small">
                      Approve becomes available after the required inputs exist.
                    </p>
                  )}
                </div>
              )}
              {showSubmitPanel && (
                <div className="action-panel">
                  <p className="muted small">Submit passes the agent when required inputs are ready.</p>
                  <div className="button-row">
                    <button
                      type="button"
                      className="button primary"
                      disabled={!can('submit') || action.isPending}
                      title={!can('submit') ? 'Not available in the current phase or required files are missing' : undefined}
                      onClick={submit}
                    >
                      Submit
                    </button>
                  </div>
                </div>
              )}
              {can('retry') && (
                <div className="action-panel">
                  <p className="muted small">
                    Retry resets this agent and every reachable downstream agent, including passed
                    review gates, then re-executes them in dependency order.
                  </p>
                  <div className="button-row">
                    <button
                      type="button"
                      className="button primary"
                      disabled={action.isPending}
                      onClick={() => setRetryOpen(true)}
                    >
                      Retry from this agent…
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <h2>Automation</h2>
              <span className="muted small">{workerLabel}</span>
            </div>
            {definition.ai ? (
              <div className="attempt-grid">
                <div>
                  <span className="stat-label">Agent</span>
                  <div>{agentRuntimeIdLabel(definition.ai.agent)}</div>
                </div>
                <div>
                  <span className="stat-label">Model</span>
                  <div>{definition.ai.model ?? 'Default'}</div>
                </div>
                <div>
                  <span className="stat-label">Timeout</span>
                  <div>{definition.ai.timeout_seconds ?? '—'}s per attempt</div>
                </div>
              </div>
            ) : definition.script ? (
              <div className="attempt-grid">
                <div>
                  <span className="stat-label">Worker</span>
                  <div>TypeScript script</div>
                </div>
                <div>
                  <span className="stat-label">Timeout</span>
                  <div>{definition.script.timeout_seconds ?? '—'}s per attempt</div>
                </div>
              </div>
            ) : definition.push || definition.pull ? (
              <div className="attempt-grid">
                <div>
                  <span className="stat-label">Direction</span>
                  <div>{definition.push ? 'Worker → coordinator' : 'Coordinator → worker'}</div>
                </div>
                <div>
                  <span className="stat-label">Source</span>
                  <div className="mono">{definition.push?.source ?? definition.pull?.source}</div>
                </div>
                <div>
                  <span className="stat-label">Target</span>
                  <div className="mono">{definition.push?.target ?? definition.pull?.target}</div>
                </div>
                <div>
                  <span className="stat-label">Timeout</span>
                  <div>{(definition.push ?? definition.pull)?.timeout_seconds ?? '—'}s</div>
                </div>
              </div>
            ) : null}
            {definition.ai && (
              <details className="prompt-details">
                <summary>Prompt</summary>
                <pre>{definition.ai.prompt}</pre>
              </details>
            )}
            {definition.script && (
              <details className="prompt-details">
                <summary>Script</summary>
                <pre>{definition.script.source}</pre>
              </details>
            )}
            {definition.ai || definition.script || definition.push || definition.pull ? (
              agent.attempts.length === 0 ? (
                <p className="muted small">No attempts recorded yet.</p>
              ) : (
                <div className="attempts-block">
                  <div className="agent-subhead">
                    <h3>Attempts</h3>
                    <span className="muted small">
                      {agent.attempts.length} recorded · newest first
                    </span>
                  </div>
                  <table className="io-table attempt-table responsive-table">
                    <thead>
                      <tr>
                        <th>Attempt</th>
                        <th>Round</th>
                        <th>Status</th>
                        <th>Runtime / model</th>
                        <th>Started</th>
                        <th>Failure / summary</th>
                      </tr>
                    </thead>
                    <tbody>
                      {agent.attempts.map((attempt) => (
                        <tr key={attempt.attemptId}>
                          <td data-label="Attempt">#{attempt.attempt ?? '—'}</td>
                          <td data-label="Round">{attempt.round ?? '—'}</td>
                          <td data-label="Status">
                            {attempt.status ? (
                              <span className={`pill ${attemptStatusClass(attempt.status)}`}>
                                {attemptStatusLabels[attempt.status] ?? humanizeToken(attempt.status)}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="small" data-label="Runtime / model">
                            {attempt.runtimeId === '__brook_script__'
                              ? 'Script'
                              : attempt.runtimeId === '__brook_transfer__'
                                ? 'Transfer'
                              : attempt.runtimeId
                                ? agentRuntimeIdLabel(attempt.runtimeId)
                                : '—'}
                            {attempt.modelRoute?.model
                              ? ` / ${String(attempt.modelRoute.model)}`
                              : ''}
                          </td>
                          <td className="small" data-label="Started">
                            {formatDateTime(attempt.startedAt)}
                          </td>
                          <td className="small" data-label="Failure / summary">
                            {attempt.failureCode
                              ? `${humanizeToken(attempt.failureCode)}${
                                  attempt.failureMessage ? `: ${attempt.failureMessage}` : ''
                                }`
                              : attempt.summary ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : (
              <p className="muted small">
                No automation configured. Complete this step manually.
              </p>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Inputs &amp; outputs</h2>
              <span className="muted small">Workspace contract for this agent</span>
            </div>
            <IoTable
              title="Declared inputs"
              hint="Workspace paths · read/write by automation"
              summary={inputSummary}
              items={agent.inputs}
              projectId={projectId}
            />
            <DeclaredOutputsTable items={definition.outputs} projectId={projectId} />
            {definition.string_params && (
              <StringParamsTable params={definition.string_params} projectId={projectId} />
            )}
          </div>

          {(definition.ai || agent.questions.length > 0) && (
            <div className="card">
              <div className="card-head">
                <h2>Agent questions</h2>
                <span className="muted small">{askUserLevelLabels[ai.askUserLevel]}</span>
              </div>
              {agent.questions.length === 0 ? (
                <p className="muted small">No agent questions yet.</p>
              ) : (
                <ul className="simple-list question-list">
                  {agent.questions.map((question) => (
                    <li key={question.id}>
                      <div className="list-row-head">
                        <span className="muted small">
                          Round {question.round} · Asked {formatDateTime(question.asked_at)}
                        </span>
                        <span
                          className={`pill ${
                            question.status === 'open'
                              ? 'warn'
                              : question.status === 'answered'
                                ? 'good'
                                : 'muted'
                          }`}
                        >
                          {questionStatusLabels[question.status]}
                        </span>
                      </div>
                      <p className="question-text">
                        <strong>Q:</strong> {question.question}
                      </p>
                      {question.answer !== null && (
                        <p className="question-text">
                          <strong>A:</strong> {question.answer}
                        </p>
                      )}
                      {question.answer !== null && (
                        <div className="muted small">
                          Answered {formatDateTime(question.answered_at)}
                          {question.answered_by ? ` by ${question.answered_by}` : ''}
                        </div>
                      )}
                      {question.status === 'closed' && (
                        <div className="muted small">
                          Closed {formatDateTime(question.closed_at)}
                          {question.close_reason
                            ? ` · ${questionCloseLabels[question.close_reason] ?? question.close_reason}`
                            : ''}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <h2>Comments</h2>
              {agent.comments.length > 0 && (
                <span className="muted small">
                  {agent.comments.length} comment{agent.comments.length === 1 ? '' : 's'}
                </span>
              )}
            </div>
            {agent.comments.length === 0 ? (
              <p className="muted small">No comments yet.</p>
            ) : (
              <ul className="comment-list">
                {agent.comments.map((item) => (
                  <li key={item.id} className={item.status === 'resolved' ? 'resolved' : undefined}>
                    <div className="list-row-head">
                      <span className="muted small">
                        {item.author} · {formatDateTime(item.createdAt)}
                      </span>
                      <span className="comment-actions">
                        <span className={`pill ${item.status === 'open' ? 'warn' : 'good'}`}>
                          {item.status === 'open' ? 'Open' : 'Resolved'}
                        </span>
                        <button
                          type="button"
                          className="link-button"
                          disabled={updateComment.isPending}
                          onClick={() =>
                            updateComment.mutate({
                              commentId: item.id,
                              status: item.status === 'open' ? 'resolved' : 'open',
                            })
                          }
                        >
                          {item.status === 'open' ? 'Resolve' : 'Reopen'}
                        </button>
                      </span>
                    </div>
                    <p>{item.body}</p>
                  </li>
                ))}
              </ul>
            )}
            <div className="action-panel comment-form">
              <Field label="Add comment" hint="Feedback only; open comments are included in AI agent attempts.">
                <textarea
                  rows={2}
                  value={newComment}
                  onChange={(event) => setNewComment(event.target.value)}
                  placeholder="Leave feedback on the current content…"
                />
              </Field>
              <div className="button-row">
                <button
                  type="button"
                  className="button"
                  disabled={!newComment.trim() || addComment.isPending}
                  onClick={() => addComment.mutate()}
                >
                  {addComment.isPending ? 'Adding…' : 'Add comment'}
                </button>
              </div>
            </div>
          </div>
        </div>

        <aside className="agent-detail-side">
          <div className="card">
            <div className="card-head">
              <h2>State</h2>
            </div>
            <dl className="kv">
              <dt>Phase</dt>
              <dd>{state.phase ? phaseLabels[state.phase] : '—'}</dd>
              <dt>Waiting reason</dt>
              <dd>
                {state.waiting_reason
                  ? waitingLabels[state.waiting_reason] ?? state.waiting_reason
                  : '—'}
              </dd>
              <dt>Failure reason</dt>
              <dd>
                {state.failure_reason
                  ? failureLabels[state.failure_reason] ?? state.failure_reason
                  : '—'}
              </dd>
              <dt>Updated</dt>
              <dd>{formatDateTime(state.updated_at)}</dd>
            </dl>
          </div>

          {agent.coordinator && (
            <div className="card">
              <div className="card-head">
                <h2>Coordinator</h2>
                <span className="muted small">
                  {agent.coordinator.active
                    ? 'Evaluating failure…'
                    : `${agent.coordinator.calls} of ${agent.coordinator.maxCalls} calls used`}
                </span>
              </div>
              <p className="muted small">
                Runs automatically when this agent fails, and after an automated agent completes
                when the coordinator gate is enabled in this workflow. It can retry one eligible
                agent in this workflow segment, let a completed node proceed, or take no action;
                it cannot edit the workflow.
              </p>
              <dl className="kv">
                <dt>Calls</dt>
                <dd>
                  {agent.coordinator.calls} / {agent.coordinator.maxCalls}
                </dd>
                <dt>Human decision lock</dt>
                <dd>{agent.coordinator.locked ? 'Locked' : 'None'}</dd>
                {agent.coordinator.maxTokens !== null && (
                  <>
                    <dt>Tokens</dt>
                    <dd>
                      {agent.coordinator.tokens} / {agent.coordinator.maxTokens}
                    </dd>
                  </>
                )}
              </dl>
              {agent.coordinator.locked && (
                <p className="muted small">
                  A human Reject, Stop, or Cancel waiting protects this agent. The coordinator cannot
                  rerun it or an ancestor until you retry it manually.
                </p>
              )}
              {agent.coordinator.lastDecision && (
                <div className="last-decision">
                  <div className="muted small">Last coordinator decision</div>
                  <div className="decision-line">
                    <strong>
                      {agent.coordinator.lastDecision.action === 'retry'
                        ? `Retry ${agent.coordinator.lastDecision.target_agent_id ? agentTitle(agent.coordinator.lastDecision.target_agent_id) : ''}`
                        : agent.coordinator.lastDecision.action === 'proceed'
                          ? 'Proceed'
                          : 'No action'}
                    </strong>{' '}
                    · {formatDateTime(agent.coordinator.lastDecision.at)}
                    {agent.coordinator.lastDecision.applied === false && (
                      <> · not applied</>
                    )}
                  </div>
                  <p>{agent.coordinator.lastDecision.reason}</p>
                </div>
              )}
              {agent.coordinator.lastError && (
                <p className="muted small">
                  Last coordinator error ({formatDateTime(agent.coordinator.lastError.at)}):{' '}
                  {agent.coordinator.lastError.message}
                </p>
              )}
              {agent.retryNote && (
                <p className="muted small">
                  <strong>Retry instruction:</strong> {agent.retryNote}
                </p>
              )}
              {can('trigger-coordinator') && (
                <div className="button-row">
                  <button
                    type="button"
                    className="button"
                    disabled={action.isPending}
                    onClick={() => runAction('coordinator', {})}
                  >
                    Ask coordinator
                  </button>
                </div>
              )}
            </div>
          )}

          {agent.gate && (agent.gate.enabled || state.phase === 'awaiting_gate' || state.gate) && (
            <div className="card">
              <div className="card-head">
                <h2>Coordinator gate</h2>
                <span className="muted small">
                  {agent.gate.enabled
                    ? `Triggered returns ${agent.gate.returns} / ${agent.gate.maxReturns} · Consultations ${agent.gate.consultations}`
                    : 'Gate disabled'}
                </span>
              </div>
              <dl className="kv">
                <dt>Phase</dt>
                <dd>{state.phase ? phaseLabels[state.phase] : '—'}</dd>
                <dt>Gate role</dt>
                <dd>
                  {agent.gate.role === 'requester'
                    ? `Requested upstream change${agent.gate.peerAgentId ? ` · waiting for ${agentTitle(agent.gate.peerAgentId)}` : ''}`
                    : agent.gate.role === 'target'
                      ? `Returned to re-run · ${agent.gate.snapshotReturns ?? agent.gate.returns} / ${agent.gate.snapshotMaxReturns ?? agent.gate.maxReturns}`
                      : '—'}
                </dd>
                <dt>Blocked reason</dt>
                <dd>
                  {agent.gate.blockedReason
                    ? humanizeToken(agent.gate.blockedReason)
                    : '—'}
                </dd>
              </dl>
              {(can('accept-gate') || can('reopen-gate') || can('stop-gate')) && (
                <div className="button-row">
                  {can('accept-gate') && (
                    <button
                      type="button"
                      className="button primary"
                      disabled={action.isPending}
                      onClick={() => runAction('accept-gate', {})}
                    >
                      Accept &amp; continue
                    </button>
                  )}
                  {can('reopen-gate') && (
                    <button
                      type="button"
                      className="button"
                      disabled={action.isPending}
                      onClick={() => runAction('reopen-gate', {})}
                    >
                      Give one more return
                    </button>
                  )}
                  {can('stop-gate') && (
                    <button
                      type="button"
                      className="button danger"
                      disabled={action.isPending}
                      onClick={() => runAction('stop-gate', {})}
                    >
                      Stop
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <h2>Review record</h2>
            </div>
            {state.last_decision ? (
              <div className="last-decision">
                <div className="muted small">Last decision</div>
                <div className="decision-line">
                  <strong>{humanizeToken(state.last_decision.decision)}</strong> · round{' '}
                  {state.last_decision.round}
                </div>
                <div className="muted small">
                  {formatDateTime(state.last_decision.at)} by {state.last_decision.by}
                </div>
                {state.last_decision.comment && <p>{state.last_decision.comment}</p>}
              </div>
            ) : (
              <p className="muted small">No review decision recorded yet.</p>
            )}
            <p className="muted small">
              Generated file:{' '}
              {agent.recordFile.exists ? (
                <Link to={`/projects/${projectId}/files?path=${encodeURIComponent(agent.recordFile.path)}`}>
                  {agent.recordFile.path}
                </Link>
              ) : (
                <code>{agent.recordFile.path}</code>
              )}
              {agent.recordFile.exists ? '' : ' (not generated yet)'}
            </p>
          </div>
        </aside>
      </div>

      {retryOpen && (
        <Modal
          title="Retry from this agent"
          onClose={() => setRetryOpen(false)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setRetryOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={action.isPending}
                onClick={confirmRetry}
              >
                {action.isPending ? 'Starting retry…' : 'Retry'}
              </button>
            </>
          }
        >
          <p>
            Retrying <strong>{definition.title}</strong> resets this agent and every reachable
            downstream agent, including passed review gates, then re-executes them in dependency
            order.
          </p>
          {agent.coordinator?.locked && (
            <p className="muted small">
              This agent is protected by a human Reject, Stop, or Cancel decision. A manual retry
              clears that lock for the affected agents.
            </p>
          )}
          <Field
            label="Retry instruction"
            hint="Optional. It is injected into this agent's next attempt prompt; it does not edit the workflow."
          >
            <textarea
              rows={3}
              value={retryNote}
              onChange={(event) => setRetryNote(event.target.value)}
              placeholder="Tell this agent what to fix or do differently…"
            />
          </Field>
        </Modal>
      )}
    </div>
  );
}
