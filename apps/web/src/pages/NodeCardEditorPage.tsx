import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type {
  IoSpec,
  NodeCardTemplate,
  TemplateValidationIssue,
  TemplateValidationResult,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useNodeCard, useRuntimes } from '../hooks';
import {
  AskUserLevelField,
  ErrorBanner,
  Field,
  InfoBanner,
  Loading,
  PageHeader,
} from '../components';

const passMethods: Array<{ value: NodeCardTemplate['pass_method']; label: string }> = [
  { value: 'owner_submit', label: 'Owner submit' },
  { value: 'ai_ready', label: 'AI ready' },
  { value: 'review', label: 'Review' },
];

export function NodeCardEditorPage() {
  const { cardId = '' } = useParams();
  const cardQuery = useNodeCard(cardId);
  const runtimes = useRuntimes();
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState<NodeCardTemplate | null>(null);
  const [issues, setIssues] = useState<TemplateValidationIssue[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const loadedRevisionRef = useRef<number | null>(null);

  useEffect(() => {
    const data = cardQuery.data;
    if (!data) return;
    if (loadedRevisionRef.current === data.revision && draft) return;
    loadedRevisionRef.current = data.revision;
    setDraft(structuredClone(data));
    setIssues([]);
    setFeedback(null);
    setFormError(null);
    setDirty(false);
  }, [cardQuery.data, draft]);

  const runtimeList = runtimes.data ?? [];

  const markDirty = () => {
    setDirty(true);
    setFeedback(null);
    setFormError(null);
  };

  const updateDraft = (updater: (prev: NodeCardTemplate) => NodeCardTemplate) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    markDirty();
  };

  const setIo = (field: 'inputs' | 'outputs', list: IoSpec[]) => {
    updateDraft((prev) => ({ ...prev, [field]: list }));
  };

  const defaultAgentId = (): string =>
    runtimeList.find((runtime) => runtime.adapter === 'builtin:codex')?.id ??
    runtimeList[0]?.id ??
    'fake';

  const toggleAi = (enabled: boolean) => {
    if (enabled) {
      updateDraft((prev) => ({
        ...prev,
        ai: {
          agent: defaultAgentId(),
          prompt: '',
          retries: 2,
          timeout_seconds: 1800,
          ask_user_level: 'medium',
        },
      }));
    } else {
      updateDraft((prev) => {
        const next = { ...prev };
        delete next.ai;
        return next;
      });
    }
  };

  const setAiOptionalString = (key: 'model' | 'provider' | 'reasoningEffort', value: string) => {
    updateDraft((prev) => {
      if (!prev.ai) return prev;
      const ai = { ...prev.ai };
      if (value.trim()) ai[key] = value;
      else delete ai[key];
      return { ...prev, ai };
    });
  };

  const setAiMaxTokens = (value: string) => {
    updateDraft((prev) => {
      if (!prev.ai) return prev;
      const ai = { ...prev.ai };
      if (value.trim()) ai.maxTokens = Number(value);
      else delete ai.maxTokens;
      return { ...prev, ai };
    });
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setFormError(null);
    setFeedback(null);
    try {
      const validation = await api<TemplateValidationResult>('/api/node-cards/validate', {
        method: 'POST',
        body: { card: draft },
      });
      setIssues([...validation.errors, ...validation.warnings]);
      if (!validation.valid) {
        setFeedback('Validation failed — node card was not saved.');
        return;
      }
      const saved = await api<NodeCardTemplate>(`/api/node-cards/${encodeURIComponent(cardId)}`, {
        method: 'PUT',
        body: draft,
        ifMatch: cardQuery.data?.revision ?? draft.revision,
      });
      setDirty(false);
      setFeedback(`Saved revision ${saved.revision}. Existing workflows keep the copy they already instantiated.`);
      loadedRevisionRef.current = saved.revision;
      setDraft((prev) => (prev ? { ...prev, revision: saved.revision } : prev));
      queryClient.setQueryData(['node-card', cardId], saved);
      await queryClient.invalidateQueries({ queryKey: ['node-cards'] });
    } catch (err) {
      setFormError(errorMessage(err));
      loadedRevisionRef.current = null;
      await queryClient.invalidateQueries({ queryKey: ['node-card', cardId] });
    } finally {
      setSaving(false);
    }
  };

  if (cardQuery.isLoading) return <Loading label="Loading node card…" />;
  if (cardQuery.error) return <ErrorBanner message={errorMessage(cardQuery.error)} />;
  if (!draft) return null;

  return (
    <div>
      <PageHeader
        breadcrumb={<Link to="/node-cards">← Node Card Library</Link>}
        title={
          <span className="title-with-badge">
            {draft.name}
            <span className="pill muted">
              {dirty ? 'Unsaved changes' : `Revision ${cardQuery.data?.revision ?? draft.revision}`}
            </span>
          </span>
        }
        subtitle={
          <>
            <code>{draft.id}</code> · Reusable node card. Assemble it into a workflow template from the template editor;
            each instantiated node can override its agent and model.
          </>
        }
        actions={
          <button
            type="button"
            className="button primary"
            disabled={saving || !dirty}
            onClick={() => void save()}
          >
            {saving ? 'Saving…' : 'Save node card'}
          </button>
        }
      />
      <ErrorBanner message={formError} onDismiss={() => setFormError(null)} />
      {feedback && (
        <div className={`banner ${feedback.startsWith('Validation failed') ? 'error' : 'success'}`}>{feedback}</div>
      )}
      <InfoBanner>
        The agent runtime and model stored on a card are copied into new nodes; each node in a workflow can
        override them. API keys, provider endpoints, and other runtime credentials live in Settings.
      </InfoBanner>

      <div className="card">
        <div className="card-head">
          <h2>Card definition</h2>
          <span className="muted small">rev {draft.revision}</span>
        </div>
        <Field label="Name">
          <input
            value={draft.name}
            onChange={(event) => updateDraft((prev) => ({ ...prev, name: event.target.value }))}
          />
        </Field>
        <Field label="Description">
          <textarea
            rows={2}
            value={draft.description ?? ''}
            onChange={(event) => updateDraft((prev) => ({ ...prev, description: event.target.value }))}
          />
        </Field>
        <div className="defaults-grid">
          <Field label="Pass method" hint="How a node using this card becomes passed.">
            <select
              value={draft.pass_method}
              onChange={(event) =>
                updateDraft((prev) => ({ ...prev, pass_method: event.target.value as NodeCardTemplate['pass_method'] }))
              }
            >
              {passMethods.map((method) => (
                <option key={method.value} value={method.value}>
                  {method.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Max rounds" hint="Leave empty to use the workflow default.">
            <input
              type="number"
              min={1}
              value={draft.max_rounds ?? ''}
              onChange={(event) =>
                updateDraft((prev) => ({
                  ...prev,
                  max_rounds: event.target.value === '' ? undefined : Number(event.target.value),
                }))
              }
            />
          </Field>
        </div>

        <div className="sidebar-section">
          <div className="card-head">
            <h3>Inputs</h3>
            <button
              type="button"
              className="button small"
              onClick={() => setIo('inputs', [...draft.inputs, { path: '', required: true }])}
            >
              + Input
            </button>
          </div>
          {draft.inputs.length === 0 && <p className="muted small">No declared inputs.</p>}
          {draft.inputs.map((io, index) => (
            <div className="io-row" key={index}>
              <input
                value={io.path}
                placeholder="inputs/notes.md or inputs/"
                onChange={(event) =>
                  setIo(
                    'inputs',
                    draft.inputs.map((item, i) => (i === index ? { ...item, path: event.target.value } : item)),
                  )
                }
              />
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={io.required}
                  onChange={(event) =>
                    setIo(
                      'inputs',
                      draft.inputs.map((item, i) =>
                        i === index ? { ...item, required: event.target.checked } : item,
                      ),
                    )
                  }
                />
                Required
              </label>
              <button
                type="button"
                className="icon-button"
                aria-label="Remove input"
                onClick={() => setIo('inputs', draft.inputs.filter((_item, i) => i !== index))}
              >
                ×
              </button>
            </div>
          ))}
        </div>

        <div className="sidebar-section">
          <div className="card-head">
            <h3>Outputs</h3>
            <button
              type="button"
              className="button small"
              onClick={() => setIo('outputs', [...draft.outputs, { path: '', required: true }])}
            >
              + Output
            </button>
          </div>
          <p className="muted small">
            Mark an output as rework material to send its current snapshot to an upstream node when a node using
            this card requests rework.
          </p>
          {draft.outputs.length === 0 && <p className="muted small">No declared outputs.</p>}
          {draft.outputs.map((io, index) => (
            <div className="io-row" key={index}>
              <input
                value={io.path}
                placeholder="artifacts/draft.md"
                onChange={(event) =>
                  setIo(
                    'outputs',
                    draft.outputs.map((item, i) => (i === index ? { ...item, path: event.target.value } : item)),
                  )
                }
              />
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={io.required}
                  onChange={(event) =>
                    setIo(
                      'outputs',
                      draft.outputs.map((item, i) =>
                        i === index ? { ...item, required: event.target.checked } : item,
                      ),
                    )
                  }
                />
                Required
              </label>
              <label className="checkbox" title="Send this output snapshot to an upstream target when a node requests rework">
                <input
                  type="checkbox"
                  checked={!!io.rework_carry}
                  onChange={(event) =>
                    setIo(
                      'outputs',
                      draft.outputs.map((item, i) =>
                        i === index ? { ...item, rework_carry: event.target.checked } : item,
                      ),
                    )
                  }
                />
                Carry on rework
              </label>
              <button
                type="button"
                className="icon-button"
                aria-label="Remove output"
                onClick={() => setIo('outputs', draft.outputs.filter((_item, i) => i !== index))}
              >
                ×
              </button>
            </div>
          ))}
        </div>

        <div className="sidebar-section">
          <div className="card-head">
            <h3>AI worker</h3>
          </div>
          <label className="checkbox">
            <input type="checkbox" checked={!!draft.ai} onChange={(event) => toggleAi(event.target.checked)} />
            Enable AI worker for nodes using this card
          </label>
          {draft.ai && (
            <>
              <Field
                label="Agent"
                hint="Agent runtime id such as codex, dsh, or fake. API keys and endpoints are configured in Settings."
              >
                <select
                  value={draft.ai.agent}
                  onChange={(event) =>
                    updateDraft((prev) => ({
                      ...prev,
                      ai: { ...prev.ai!, agent: event.target.value },
                    }))
                  }
                >
                  {!runtimeList.some((runtime) => runtime.id === draft.ai!.agent) && (
                    <option value={draft.ai.agent}>{draft.ai.agent} (not configured)</option>
                  )}
                  {runtimeList.map((runtime) => (
                    <option key={runtime.id} value={runtime.id}>
                      {runtime.id} · {runtime.adapter}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Model" hint="Model id for this agent runtime. Leave blank to use the runtime default.">
                <input
                  value={draft.ai.model ?? ''}
                  placeholder="e.g. gpt-5-codex or deepseek-flash"
                  onChange={(event) => setAiOptionalString('model', event.target.value)}
                />
              </Field>
              <details className="prompt-details">
                <summary>Advanced model options</summary>
                <Field label="Provider" hint="Optional provider id, mainly for DSH.">
                  <input
                    value={draft.ai.provider ?? ''}
                    placeholder="e.g. deepseek-official"
                    onChange={(event) => setAiOptionalString('provider', event.target.value)}
                  />
                </Field>
                <Field label="Reasoning effort" hint="Optional, for runtimes that support it.">
                  <input
                    value={draft.ai.reasoningEffort ?? ''}
                    placeholder="e.g. high"
                    onChange={(event) =>
                      setAiOptionalString('reasoningEffort', event.target.value)
                    }
                  />
                </Field>
                <Field label="Max tokens" hint="Optional token cap.">
                  <input
                    type="number"
                    min={1}
                    value={draft.ai.maxTokens ?? ''}
                    onChange={(event) => setAiMaxTokens(event.target.value)}
                  />
                </Field>
              </details>
              <Field label="Stage prompt" hint="Required for AI workers. Describes the task, output requirements, and quality bar.">
                <textarea
                  rows={5}
                  value={draft.ai.prompt}
                  onChange={(event) =>
                    updateDraft((prev) => ({
                      ...prev,
                      ai: { ...prev.ai!, prompt: event.target.value },
                    }))
                  }
                />
              </Field>
              <AskUserLevelField
                value={draft.ai.ask_user_level}
                onChange={(level) =>
                  updateDraft((prev) => ({
                    ...prev,
                    ai: { ...prev.ai!, ask_user_level: level },
                  }))
                }
              />
              <div className="defaults-grid">
                <Field label="Retries" hint="Attempts = retries + 1">
                  <input
                    type="number"
                    min={0}
                    value={draft.ai.retries ?? 0}
                    onChange={(event) =>
                      updateDraft((prev) => ({
                        ...prev,
                        ai: { ...prev.ai!, retries: Number(event.target.value) },
                      }))
                    }
                  />
                </Field>
                <Field label="Timeout (s)">
                  <input
                    type="number"
                    min={1}
                    value={draft.ai.timeout_seconds ?? 1800}
                    onChange={(event) =>
                      updateDraft((prev) => ({
                        ...prev,
                        ai: { ...prev.ai!, timeout_seconds: Number(event.target.value) },
                      }))
                    }
                  />
                </Field>
              </div>
            </>
          )}
        </div>
      </div>

      {issues.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h2>Validation</h2>
          </div>
          <ul className="issue-list">
            {issues.map((issue, index) => (
              <li key={`${issue.code}-${index}`} className={issue.severity}>
                <span className={`pill ${issue.severity === 'error' ? 'bad' : 'warn'}`}>{issue.severity}</span>{' '}
                {issue.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
