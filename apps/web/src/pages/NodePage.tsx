import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { askUserLevelLabels, type AgentQuestion, type ReopenImpact, type ReworkImpact } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useNodeDetail } from '../hooks';
import {
  ErrorBanner,
  Field,
  formatDateTime,
  InfoBanner,
  Loading,
  Modal,
  NodeStatusBadge,
  PageHeader,
  PassMethodExplanation,
  PassMethodLabel,
} from '../components';
import type { IoAvailability, NodeDetail, ProjectResponse } from '../types';

type NodeAction =
  | 'submit'
  | 'approve'
  | 'request-changes'
  | 'reject'
  | 'retry'
  | 'reopen'
  | 'rework'
  | 'stop-agent';

interface ActionVariables {
  action: NodeAction;
  body: Record<string, unknown>;
  revision: number;
}

const failureLabels: Record<string, string> = {
  max_rounds: 'Maximum rounds reached',
  rejected: 'Rejected by owner',
  ai_retries_exhausted: 'AI retries exhausted',
  aborted_by_owner: 'Stopped by owner',
};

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
  missing_inputs: 'Required inputs are missing',
  upstream_rework: 'Waiting for upstream rework',
  review_rework: 'Waiting for reworked content',
};

const reworkTriggerLabels: Record<string, string> = {
  review_changes: 'Review changes',
  manual: 'Manual rework',
  content_failure: 'Content failure',
};

function ioStatusText(item: IoAvailability): string {
  if (!item.exists) return 'Missing';
  if (item.kind === 'directory') return item.nonEmpty ? 'Directory (non-empty)' : 'Directory (empty)';
  return item.nonEmpty ? 'Present' : 'Empty';
}

function ioStatusClass(item: IoAvailability): string {
  if (!item.exists) return item.required ? 'bad' : 'muted';
  if (!item.nonEmpty && item.required) return 'warn';
  return 'good';
}

function IoTable({
  title,
  hint,
  items,
  projectId,
}: {
  title: string;
  hint: string;
  items: IoAvailability[];
  projectId: string;
}) {
  return (
    <div className="io-block">
      <div className="card-head">
        <h2>{title}</h2>
        <span className="muted small">{hint}</span>
      </div>
      {items.length === 0 ? (
        <p className="muted small">None declared for this node.</p>
      ) : (
        <table className="io-table">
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
                  <td>
                    <Link to={href} className="mono-link">
                      {item.path}
                    </Link>
                    {item.reworkCarry && (
                      <span className="pill warn" style={{ marginLeft: 8 }} title="Snapshot is carried to an upstream node on rework">
                        rework carry
                      </span>
                    )}
                  </td>
                  <td>{item.required ? 'Required' : 'Optional'}</td>
                  <td>
                    <span className={`io-status ${ioStatusClass(item)}`}>{ioStatusText(item)}</span>
                  </td>
                  <td className="muted small">{item.description ?? '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function statusBanner(detail: NodeDetail) {
  const { state, definition, ai } = detail;
  if (state.status === 'running' && state.phase === 'ai_drafting') {
    const workerName = ai.workerKind === 'script' ? 'Script' : ai.workerKind === 'ai' ? 'AI' : 'Worker';
    return (
      <InfoBanner>
        {workerName} is running this node for round {state.round}
        {ai.configured ? ` (attempt ${state.ai.attempt} of ${ai.maxAttempts})` : ''}.{' '}
        {!state.ai.active_attempt_id && 'The attempt is queued. '}
        In-app editing of the declared outputs is disabled while the worker runs. Direct edits to workspace files
        are still possible, but the successful attempt will overwrite them.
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
  if (state.status === 'running' && state.phase === 'waiting_for_human') {
    return (
      <InfoBanner>
        {waitingLabels[state.waiting_reason ?? 'missing_inputs']}. Add the required inputs in the{' '}
        <Link to={`/projects/${detail.projectId}/files?dir=inputs`}>Files</Link> page; the node continues
        automatically when the inputs arrive.
      </InfoBanner>
    );
  }
  if (state.status === 'running' && state.phase === 'changes_requested') {
    return (
      <InfoBanner>
        {waitingLabels[state.waiting_reason ?? 'review_rework']}. This node waits until its predecessors pass
        before it can start its next round.
      </InfoBanner>
    );
  }
  if (state.status === 'running' && state.phase === 'awaiting_review') {
    return <InfoBanner>Content is ready for the owner to review. Approve, Request changes, or Reject below.</InfoBanner>;
  }
  if (state.status === 'failed') {
    return (
      <div className="banner error">
        Failed in round {state.round}: {failureLabels[state.failure_reason ?? ''] ?? state.failure_reason ?? 'unknown reason'}.
        A manual Retry starts a new round and explicitly bypasses the max_rounds limit.
      </div>
    );
  }
  if (state.status === 'passed') {
    return (
      <InfoBanner>
        This node passed in round {state.round}. Reopen is an explicit owner action: it starts a new round here and
        cascades to passed downstream nodes. Editing files without Reopen does not change node state.
      </InfoBanner>
    );
  }
  if (state.status === 'not_run') {
    return (
      <InfoBanner>
        This node has not run yet (round 0). It starts automatically after the project starts and all predecessors of
        this node have passed.
      </InfoBanner>
    );
  }
  if (definition.pass_method === 'owner_submit' && state.phase === 'human_work') {
    return <InfoBanner>Edit the declared outputs in Files, then use Submit when the required outputs are ready.</InfoBanner>;
  }
  return null;
}

export function NodePage() {
  const { projectId = '', nodeId = '' } = useParams();
  const queryClient = useQueryClient();
  const detail = useNodeDetail(projectId, nodeId);
  const [comment, setComment] = useState('');
  const [newComment, setNewComment] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [reopenImpact, setReopenImpact] = useState<ReopenImpact | null>(null);
  const [reopenLoading, setReopenLoading] = useState(false);
  const [reworkImpact, setReworkImpact] = useState<ReworkImpact | null>(null);
  const [reworkTargetId, setReworkTargetId] = useState('');
  const [reworkComment, setReworkComment] = useState('');
  const [reworkLoading, setReworkLoading] = useState(false);
  const [answerDraft, setAnswerDraft] = useState<{ questionId: string; text: string } | null>(
    null,
  );

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['node', projectId, nodeId] });
    void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    void queryClient.invalidateQueries({ queryKey: ['events', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['inbox'] });
  };

  const action = useMutation({
    mutationFn: (vars: ActionVariables) =>
      api<ProjectResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(nodeId)}/${vars.action}`,
        { method: 'POST', body: vars.body, ifMatch: vars.revision },
      ),
    onSuccess: () => {
      setLocalError(null);
      setComment('');
      setReopenImpact(null);
      setReworkImpact(null);
      setReworkComment('');
      setReworkTargetId('');
      invalidate();
    },
    onError: (err) => {
      setLocalError(errorMessage(err));
      setReopenImpact(null);
      setReworkImpact(null);
      invalidate();
    },
  });

  const answerQuestion = useMutation({
    mutationFn: (vars: { questionId: string; answer: string; revision: number }) =>
      api<ProjectResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(
          nodeId,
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
        `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(nodeId)}/comments`,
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
        `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(
          nodeId,
        )}/comments/${encodeURIComponent(vars.commentId)}`,
        { method: 'PATCH', body: { status: vars.status } },
      ),
    onSuccess: () => {
      setLocalError(null);
      invalidate();
    },
    onError: (err) => setLocalError(errorMessage(err)),
  });

  if (detail.isLoading) return <Loading label="Loading node…" />;
  if (detail.error) return <ErrorBanner message={errorMessage(detail.error)} />;
  if (!detail.data) return null;
  const node = detail.data;
  const { state, definition, ai, availableActions } = node;
  const can = (name: string) => availableActions.includes(name);
  const openQuestion = node.questions.find((question) => question.status === 'open') ?? null;
  const answerText =
    openQuestion && answerDraft?.questionId === openQuestion.id ? answerDraft.text : '';
  const error =
    localError ||
    (action.error ? errorMessage(action.error) : null) ||
    (answerQuestion.error ? errorMessage(answerQuestion.error) : null);

  const runAction = (actionName: NodeAction, body: Record<string, unknown>) => {
    setLocalError(null);
    action.mutate({ action: actionName, body, revision: state.revision });
  };

  const submit = () => runAction('submit', {});
  const approve = () => runAction('approve', { ...(comment.trim() ? { comment: comment.trim() } : {}) });
  const reject = () => runAction('reject', { ...(comment.trim() ? { comment: comment.trim() } : {}) });
  const requestChanges = () => {
    if (!comment.trim()) {
      setLocalError('A comment is required to request changes.');
      return;
    }
    runAction('request-changes', { comment: comment.trim() });
  };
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

  const openReopen = async () => {
    setLocalError(null);
    setReopenLoading(true);
    try {
      const impact = await api<ReopenImpact>(
        `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(nodeId)}/reopen-impact`,
      );
      setReopenImpact(impact);
    } catch (err) {
      setLocalError(errorMessage(err));
      invalidate();
    } finally {
      setReopenLoading(false);
    }
  };

  const confirmReopen = () => {
    if (!reopenImpact) return;
    setLocalError(null);
    action.mutate({
      action: 'reopen',
      body: { impactToken: reopenImpact.impactToken },
      revision: state.revision,
    });
  };

  const openRework = async () => {
    setLocalError(null);
    setReworkLoading(true);
    try {
      const impact = await api<ReworkImpact>(
        `/api/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(nodeId)}/rework-impact`,
      );
      setReworkImpact(impact);
      setReworkTargetId(impact.defaultTargetNodeId ?? impact.candidates[0]?.targetNodeId ?? '');
      setReworkComment('');
    } catch (err) {
      setLocalError(errorMessage(err));
      invalidate();
    } finally {
      setReworkLoading(false);
    }
  };

  const selectedReworkCandidate =
    reworkImpact?.candidates.find((candidate) => candidate.targetNodeId === reworkTargetId) ?? null;
  const hasReworkDocuments = reworkImpact?.documents.some((doc) => doc.exists) ?? false;

  const confirmRework = () => {
    if (!selectedReworkCandidate) return;
    setLocalError(null);
    action.mutate({
      action: 'rework',
      body: {
        targetNodeId: selectedReworkCandidate.targetNodeId,
        impactToken: selectedReworkCandidate.impactToken,
        ...(reworkComment.trim() ? { comment: reworkComment.trim() } : {}),
      },
      revision: state.revision,
    });
  };

  return (
    <div>
      <PageHeader
        breadcrumb={<Link to={`/projects/${projectId}`}>← Project</Link>}
        title={
          <span className="title-with-badge">
            {definition.title} <NodeStatusBadge node={state} />
          </span>
        }
        subtitle={
          <>
            <code>{definition.id}</code> · <PassMethodLabel method={definition.pass_method} /> ·{' '}
            <PassMethodExplanation method={definition.pass_method} />
          </>
        }
        actions={
          <>
            <Link className="button" to={`/projects/${projectId}`}>
              Project
            </Link>
            <Link className="button" to={`/projects/${projectId}/files`}>
              Files
            </Link>
          </>
        }
      />
      <ErrorBanner message={error} />
      {statusBanner(node)}
      {openQuestion && state.phase === 'awaiting_answer' && (
        <div className="card question-card" id="agent-question">
          <div className="card-head">
            <h2>Waiting for your answer</h2>
            <span className="muted small">
              Round {openQuestion.round} · Attempt #{openQuestion.attempt} · Asked{' '}
              {formatDateTime(openQuestion.asked_at)}
            </span>
          </div>
          <p className="question-text">{openQuestion.question}</p>
          <Field
            label="Your answer"
            hint="Your answer is sent to the waiting AI attempt. Answering a question does not approve or pass the node."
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

      <div className="node-layout">
        <div className="node-main">
          <div className="card">
            <div className="card-head">
              <h2>Owner actions</h2>
              <span className="muted small">Node revision {state.revision}</span>
            </div>
            {definition.pass_method === 'review' && state.phase === 'awaiting_review' && (
              <div className="action-panel">
                <Field
                  label="Review comment"
                  hint="Required for Request changes; optional for Approve and Reject. The comment is included in the generated record file."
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
                    title={!can('approve') ? 'Required inputs or outputs are missing' : undefined}
                    onClick={approve}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="button warning"
                    disabled={!can('request-changes') || action.isPending}
                    onClick={requestChanges}
                  >
                    Request changes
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
                    Approve becomes available after the required inputs exist and the required outputs are present.
                  </p>
                )}
                {node.reworkTarget && (
                  <p className="muted small">
                    Request changes creates a change request and returns work to <code>{node.reworkTarget}</code>.
                  </p>
                )}
              </div>
            )}
            {definition.pass_method === 'owner_submit' && (
              <div className="action-panel">
                <p className="muted small">
                  Submit passes the node when the required inputs exist and the required outputs are present and
                  non-empty.
                </p>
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
            {state.status === 'failed' && (
              <div className="action-panel">
                <p className="muted small">
                  Retry starts round {state.round + 1} and clears the failure reason. Manual retry overrides the
                  automatic max_rounds limit.
                </p>
                <div className="button-row">
                  <button
                    type="button"
                    className="button primary"
                    disabled={!can('retry') || action.isPending}
                    onClick={() => runAction('retry', {})}
                  >
                    Retry
                  </button>
                </div>
              </div>
            )}
            {state.status === 'passed' && (
              <div className="action-panel">
                <p className="muted small">
                  Reopen starts a new round for this node and all passed downstream nodes. You will see the affected
                  nodes before confirming.
                </p>
                <div className="button-row">
                  <button
                    type="button"
                    className="button"
                    disabled={!can('reopen') || action.isPending || reopenLoading}
                    onClick={() => void openReopen()}
                  >
                    {reopenLoading ? 'Calculating impact…' : 'Reopen…'}
                  </button>
                </div>
              </div>
            )}
            {can('rework') && (
              <div className="action-panel">
                <p className="muted small">
                  Rework can restart any ancestor and cascade through the affected downstream nodes. Outputs marked
                  <code>rework carry</code> are snapshotted and sent to the chosen upstream node as read-only feedback.
                </p>
                <div className="button-row">
                  <button
                    type="button"
                    className="button"
                    disabled={action.isPending || reworkLoading}
                    onClick={() => void openRework()}
                  >
                    {reworkLoading ? 'Loading upstream nodes…' : 'Rework from upstream…'}
                  </button>
                </div>
              </div>
            )}
            {!['submit', 'approve', 'request-changes', 'reject', 'retry', 'reopen', 'rework', 'stop-agent'].some(can) &&
              state.status !== 'failed' &&
              state.status !== 'passed' && (
                <p className="muted small">
                  No pass/fail action is available while this node is {state.status === 'running' ? `running · ${state.phase}` : state.status}.
                </p>
              )}
          </div>

          <div className="card">
            <IoTable title="Declared inputs" hint="Read-only snapshot for each worker attempt" items={node.inputs} projectId={projectId} />
            <div className="divider" />
            <IoTable title="Declared outputs" hint="Current workspace artifacts" items={node.outputs} projectId={projectId} />
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Worker</h2>
              {definition.ai ? (
                <span className="muted small">AI · automatic · no manual Generate button</span>
              ) : definition.script ? (
                <span className="muted small">TypeScript script · automatic</span>
              ) : (
                <span className="muted small">Not configured</span>
              )}
            </div>
            {definition.ai ? (
              <div className="attempt-grid">
                <div>
                  <span className="stat-label">Agent</span>
                  <div>{definition.ai.agent}</div>
                </div>
                <div>
                  <span className="stat-label">Model</span>
                  <div>{definition.ai.model ?? 'runtime default'}</div>
                </div>
                <div>
                  <span className="stat-label">Retries</span>
                  <div>{definition.ai.retries ?? 0} (max {ai.maxAttempts} attempts)</div>
                </div>
                <div>
                  <span className="stat-label">Timeout</span>
                  <div>{definition.ai.timeout_seconds ?? '—'}s per attempt</div>
                </div>
                <div>
                  <span className="stat-label">Agent questions</span>
                  <div>
                    {askUserLevelLabels[ai.askUserLevel]} · {ai.questionsUsedThisRound}/
                    {ai.questionLimit} used this round
                  </div>
                </div>
                <div>
                  <span className="stat-label">Attempts this round</span>
                  <div>{state.ai.attempt}</div>
                </div>
                <div>
                  <span className="stat-label">Active attempt</span>
                  <div>{state.ai.active_attempt_id ? <code>{state.ai.active_attempt_id}</code> : state.phase === 'ai_drafting' ? 'Queued' : 'None'}</div>
                </div>
                <div>
                  <span className="stat-label">Completed round</span>
                  <div>{state.ai.completed_round || '—'}</div>
                </div>
              </div>
            ) : definition.script ? (
              <div className="attempt-grid">
                <div>
                  <span className="stat-label">Worker</span>
                  <div>TypeScript script</div>
                </div>
                <div>
                  <span className="stat-label">Retries</span>
                  <div>{definition.script.retries ?? 0} (max {ai.maxAttempts} attempts)</div>
                </div>
                <div>
                  <span className="stat-label">Timeout</span>
                  <div>{definition.script.timeout_seconds ?? '—'}s per attempt</div>
                </div>
                <div>
                  <span className="stat-label">Attempts this round</span>
                  <div>{state.ai.attempt}</div>
                </div>
                <div>
                  <span className="stat-label">Active attempt</span>
                  <div>{state.ai.active_attempt_id ? <code>{state.ai.active_attempt_id}</code> : state.phase === 'ai_drafting' ? 'Queued' : 'None'}</div>
                </div>
                <div>
                  <span className="stat-label">Completed round</span>
                  <div>{state.ai.completed_round || '—'}</div>
                </div>
              </div>
            ) : null}
            {definition.ai && (
              <details className="prompt-details">
                <summary>Stage prompt</summary>
                <pre>{definition.ai.prompt}</pre>
              </details>
            )}
            {definition.script && (
              <details className="prompt-details">
                <summary>Stage script</summary>
                <pre>{definition.script.source}</pre>
              </details>
            )}
            {definition.ai || definition.script ? (
              node.attempts.length === 0 ? (
                <p className="muted small">No attempts recorded yet.</p>
              ) : (
                <table className="io-table attempt-table">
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
                    {node.attempts.map((attempt) => (
                      <tr key={attempt.attemptId}>
                        <td>
                          #{attempt.attempt ?? '—'}{' '}
                          <span className="muted small">
                            <code>{attempt.attemptId.slice(0, 14)}</code>
                          </span>
                        </td>
                        <td>{attempt.round ?? '—'}</td>
                        <td>{attempt.status ?? '—'}</td>
                        <td className="small">
                          {attempt.runtimeId === '__brook_script__'
                            ? 'script'
                            : attempt.runtimeId ?? '—'}
                          {attempt.modelRoute?.model
                            ? ` / ${String(attempt.modelRoute.model)}`
                            : ''}
                        </td>
                        <td className="small">{formatDateTime(attempt.startedAt)}</td>
                        <td className="small">
                          {attempt.failureCode
                            ? `${attempt.failureCode}${attempt.failureMessage ? `: ${attempt.failureMessage}` : ''}`
                            : attempt.summary ?? '—'}
                          {attempt.sessionRef && (
                            <div className="muted mono-small">{attempt.sessionRef}</div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : (
              <p className="muted small">
                This node does not use an AI or script worker. Complete it by editing files and using its pass
                method (<PassMethodLabel method={definition.pass_method} />).
              </p>
            )}
          </div>

          {(definition.ai || node.questions.length > 0) && (
          <div className="card">
            <div className="card-head">
              <h2>Agent questions</h2>
              <span className="muted small">
                {node.questions.length} total · {askUserLevelLabels[ai.askUserLevel]}
              </span>
            </div>
            {node.questions.length === 0 ? (
              <p className="muted small">No agent questions yet.</p>
            ) : (
              <ul className="simple-list question-list">
                {node.questions.map((question) => (
                  <li key={question.id}>
                    <div className="list-row-head">
                      <span className="muted small">
                        Round {question.round} · Attempt #{question.attempt} · Asked{' '}
                        {formatDateTime(question.asked_at)}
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
              <h2>Change requests</h2>
              <span className="muted small">{node.openChangeRequestsForTarget.length} open for this node</span>
            </div>
            {node.changeRequests.length === 0 ? (
              <p className="muted small">No change requests touch this node.</p>
            ) : (
              <ul className="simple-list">
                {node.changeRequests.map((cr) => (
                  <li key={cr.id}>
                    <div className="list-row-head">
                      <span>
                        <code>{cr.sourceNode}</code> → <code>{cr.targetNode}</code>{' '}
                        <span className="pill muted">
                          {reworkTriggerLabels[cr.trigger] ?? cr.trigger}
                        </span>
                      </span>
                      <span
                        className={`pill ${
                          cr.status === 'open' ? 'warn' : cr.status === 'resolved' ? 'good' : 'muted'
                        }`}
                      >
                        {cr.status}
                      </span>
                    </div>
                    {cr.comment && <p>{cr.comment}</p>}
                    {cr.documents.length > 0 && (
                      <details className="prompt-details">
                        <summary>{cr.documents.length} rework document(s)</summary>
                        {cr.documents.map((doc) => (
                          <div key={`${cr.id}:${doc.path}`}>
                            <div className="mono-small">
                              {doc.path} · round {doc.round} · {doc.bytes} bytes
                            </div>
                            {doc.description && <div className="muted small">{doc.description}</div>}
                            <pre>{doc.content}</pre>
                          </div>
                        ))}
                      </details>
                    )}
                    <div className="muted small">
                      Created {formatDateTime(cr.createdAt)} · Round {cr.sourceRound}
                      {cr.resolvedAt
                        ? ` · ${cr.status === 'superseded' ? 'Superseded' : 'Resolved'} ${formatDateTime(cr.resolvedAt)}`
                        : ''}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Comments</h2>
              <span className="muted small">{node.comments.length} total · no @mentions or notifications</span>
            </div>
            {node.comments.length === 0 ? (
              <p className="muted small">No comments yet.</p>
            ) : (
              <ul className="comment-list">
                {node.comments.map((item) => (
                  <li key={item.id} className={item.status === 'resolved' ? 'resolved' : undefined}>
                    <div className="list-row-head">
                      <span className="muted small">
                        {item.author} · {formatDateTime(item.createdAt)}
                      </span>
                      <span className="comment-actions">
                        <span className={`pill ${item.status === 'open' ? 'warn' : 'good'}`}>{item.status}</span>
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
              <Field label="Add comment" hint="Comments are feedback only; they never change node state. Open comments are included in AI rework input.">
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

        <aside className="node-side">
          <div className="card">
            <div className="card-head">
              <h2>State</h2>
            </div>
            <dl className="kv">
              <dt>Status</dt>
              <dd>
                <NodeStatusBadge node={state} />
              </dd>
              <dt>Round</dt>
              <dd>{state.round}</dd>
              <dt>Phase</dt>
              <dd>{state.phase ?? '—'}</dd>
              <dt>Waiting reason</dt>
              <dd>{state.waiting_reason ? waitingLabels[state.waiting_reason] ?? state.waiting_reason : '—'}</dd>
              <dt>Round pending</dt>
              <dd>{state.round_pending ? 'Yes — review waits for new content' : 'No'}</dd>
              <dt>Failure reason</dt>
              <dd>{state.failure_reason ? failureLabels[state.failure_reason] ?? state.failure_reason : '—'}</dd>
              <dt>Max rounds</dt>
              <dd>{definition.max_rounds ?? node.state.round}</dd>
              <dt>Rework target</dt>
              <dd>{node.reworkTarget ?? '—'}</dd>
              <dt>Updated</dt>
              <dd>{formatDateTime(state.updated_at)}</dd>
            </dl>
            <p className="muted small">
              Status, round, and phase are persisted in <code>progress/nodes/{nodeId}/node.yaml</code>.
            </p>
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Review record</h2>
            </div>
            {state.last_decision ? (
              <div className="last-decision">
                <div className="muted small">Last decision</div>
                <div className="decision-line">
                  <strong>{state.last_decision.decision.replace('_', ' ')}</strong> · round {state.last_decision.round}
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
              {node.recordFile.exists ? (
                <Link to={`/projects/${projectId}/files?path=${encodeURIComponent(node.recordFile.path)}`}>
                  {node.recordFile.path}
                </Link>
              ) : (
                <code>{node.recordFile.path}</code>
              )}
              {node.recordFile.exists ? '' : ' (not generated yet)'}
            </p>
            <p className="muted small">
              Records are overwritten on the next decision and are not version history.
            </p>
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Scope reminders</h2>
            </div>
            <ul className="scope-list">
              <li>No manual Generate/Regenerate: entering Running starts its AI or script worker automatically.</li>
              <li>No artifact versions, diffs, or rollback.</li>
              <li>No reviewers, roles, or multi-user approvals — the single owner decides.</li>
              <li>Editing files never passes, fails, or reopens a node by itself.</li>
            </ul>
          </div>
        </aside>
      </div>

      {reworkImpact && (
        <Modal
          title="Rework from upstream"
          onClose={() => setReworkImpact(null)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setReworkImpact(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={
                  action.isPending ||
                  !selectedReworkCandidate ||
                  (!reworkComment.trim() && !hasReworkDocuments)
                }
                onClick={confirmRework}
              >
                {action.isPending ? 'Starting rework…' : 'Start rework'}
              </button>
            </>
          }
        >
          <p>
            Rework is requested by <strong>{reworkImpact.originNodeTitle}</strong> (round{' '}
            {reworkImpact.originRound}, {reworkImpact.originStatus}). Choose any ancestor node to restart. Its
            downstream nodes, including the requesting node, are reset and gated behind the new upstream result.
          </p>

          <h3>Rework documents</h3>
          {reworkImpact.documents.length === 0 ? (
            <p className="muted small">
              This node has no outputs marked <code>rework carry</code>. Provide a rework note below.
            </p>
          ) : (
            <table className="io-table">
              <thead>
                <tr>
                  <th>Output</th>
                  <th>Required</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {reworkImpact.documents.map((doc) => (
                  <tr key={doc.path}>
                    <td>
                      <code>{doc.path}</code>
                      {doc.description && <div className="muted small">{doc.description}</div>}
                    </td>
                    <td>{doc.required ? 'Required' : 'Optional'}</td>
                    <td>
                      {doc.exists ? (
                        <span className="io-status good">Snapshot available</span>
                      ) : (
                        <span className="io-status warn">File missing</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted small">
            Marked outputs are snapshotted when the rework starts and injected into the upstream worker attempt as
            read-only documents. They are not declared inputs of the target node.
          </p>

          <Field
            label="Restart from"
            hint="Any ancestor of the requesting node can be the target. The default comes from the template rework mapping when present."
          >
            <select
              value={reworkTargetId}
              onChange={(event) => setReworkTargetId(event.target.value)}
              disabled={reworkImpact.candidates.length === 0}
            >
              {reworkImpact.candidates.map((candidate) => (
                <option key={candidate.targetNodeId} value={candidate.targetNodeId}>
                  {candidate.targetNodeTitle} ({candidate.targetNodeId}) — {candidate.targetStatus} · round{' '}
                  {candidate.targetRound}
                  {candidate.targetNodeId === reworkImpact.defaultTargetNodeId ? ' · default' : ''}
                </option>
              ))}
            </select>
          </Field>
          {reworkImpact.candidates.length === 0 && (
            <p className="muted small">This node has no ancestors to restart.</p>
          )}

          {selectedReworkCandidate && (
            <>
              <h3>Affected nodes</h3>
              <table className="io-table">
                <thead>
                  <tr>
                    <th>Node</th>
                    <th>State</th>
                    <th>Round</th>
                    <th>Warning</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedReworkCandidate.affected.map((plan) => (
                    <tr key={plan.nodeId}>
                      <td>
                        {plan.nodeTitle} <code>{plan.nodeId}</code>
                        {plan.isTarget && <span className="pill muted"> target</span>}
                        {plan.isOrigin && <span className="pill muted"> origin</span>}
                      </td>
                      <td>
                        {plan.currentStatus}
                        {plan.nodeId === reworkTargetId ? ' → restarts now' : ' → waits for upstream'}
                      </td>
                      <td>
                        {plan.currentRound} → {plan.nextRound}
                      </td>
                      <td>
                        {plan.willExceedMaxRounds ? (
                          <span className="io-status warn">
                            Exceeds max_rounds — node will fail and need manual Retry
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}

          <Field
            label="Rework note"
            hint={
              hasReworkDocuments
                ? 'Optional when rework documents are available; also included in the target prompt.'
                : 'Required when no rework document is available.'
            }
          >
            <textarea
              rows={3}
              value={reworkComment}
              onChange={(event) => setReworkComment(event.target.value)}
              placeholder="Explain what must change upstream and what the downstream node will check…"
            />
          </Field>
          <p className="muted small">
            The impact token is tied to the current project revision and the marked output snapshots. If anything
            changes before you confirm, the request returns 409 and you must review the impact again.
          </p>
        </Modal>
      )}

      {reopenImpact && (
        <Modal
          title="Confirm reopen"
          onClose={() => setReopenImpact(null)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setReopenImpact(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={action.isPending}
                onClick={confirmReopen}
              >
                {action.isPending ? 'Reopening…' : 'Reopen affected nodes'}
              </button>
            </>
          }
        >
          <p>
            Reopening <strong>{definition.title}</strong> starts a new round for the affected nodes below. Nodes
            with an AI or script worker run again automatically, and passed downstream content is invalidated.
          </p>
          <table className="io-table">
            <thead>
              <tr>
                <th>Node</th>
                <th>Round</th>
                <th>Warning</th>
              </tr>
            </thead>
            <tbody>
              {reopenImpact.affected.map((plan) => (
                <tr key={plan.nodeId}>
                  <td>
                    {plan.nodeTitle} <code>{plan.nodeId}</code>
                  </td>
                  <td>
                    {plan.currentRound} → {plan.nextRound}
                  </td>
                  <td>
                    {plan.willExceedMaxRounds ? (
                      <span className="io-status warn">Exceeds max_rounds — node will fail and need manual Retry</span>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">
            The impact token is tied to the current project revision. If anything changes before you confirm, the
            request returns 409 and you must review the impact again.
          </p>
        </Modal>
      )}
    </div>
  );
}
