import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type {
  IoSpec,
  NodeDefinition,
  ValidationIssue,
  ValidationResult,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import {
  useNode,
  useNodes,
  useRuntimes,
  useSkills,
  useWorkerPresets,
  useWorkers,
} from '../hooks';
import { ErrorBanner, Field, InfoBanner, Loading, PageHeader } from '../components';
import { WorkerEditor, type WorkerValue } from '../worker-editor';

const passMethods: Array<{ value: NodeDefinition['pass_method']; label: string }> = [
  { value: 'owner_submit', label: 'Owner submit' },
  { value: 'ai_ready', label: 'Automation ready' },
  { value: 'review', label: 'Review' },
];

export function NodeEditorPage() {
  const { nodeId = '' } = useParams();
  const nodeQuery = useNode(nodeId);
  const runtimes = useRuntimes();
  const skills = useSkills();
  const workers = useWorkers();
  const workerPresets = useWorkerPresets();
  const nodes = useNodes();
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState<NodeDefinition | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const loadedRevisionRef = useRef<number | null>(null);

  useEffect(() => {
    const data = nodeQuery.data;
    if (!data) return;
    if (loadedRevisionRef.current === data.revision && draft) return;
    loadedRevisionRef.current = data.revision;
    setDraft(structuredClone(data));
    setIssues([]);
    setFeedback(null);
    setFormError(null);
    setDirty(false);
  }, [nodeQuery.data, draft]);

  const runtimeList = runtimes.data ?? [];
  const availableWorkerTargets = [
    ...new Set([
      'local',
      ...(workerPresets.data ?? []).map((preset) => preset.name),
      ...(workers.data ?? []).map((worker) => worker.name),
      ...(draft?.worker ? [draft.worker] : []),
    ]),
  ];
  const usedBy = nodes.data?.find((node) => node.id === nodeId)?.usedByWorkflows ?? 0;

  const markDirty = () => {
    setDirty(true);
    setFeedback(null);
    setFormError(null);
  };

  const updateDraft = (updater: (prev: NodeDefinition) => NodeDefinition) => {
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

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setFormError(null);
    setFeedback(null);
    try {
      const validation = await api<ValidationResult>('/api/nodes/validate', {
        method: 'POST',
        body: { node: draft },
      });
      setIssues([...validation.errors, ...validation.warnings]);
      if (!validation.valid) {
        setFeedback('Validation failed — node was not saved.');
        return;
      }
      const saved = await api<NodeDefinition>(`/api/nodes/${encodeURIComponent(nodeId)}`, {
        method: 'PUT',
        body: draft,
        ifMatch: nodeQuery.data?.revision ?? draft.revision,
      });
      setDirty(false);
      setFeedback('Node saved.');
      loadedRevisionRef.current = saved.revision;
      setDraft((prev) => (prev ? { ...prev, revision: saved.revision } : prev));
      queryClient.setQueryData(['library-node', nodeId], saved);
      await queryClient.invalidateQueries({ queryKey: ['nodes'] });
    } catch (err) {
      setFormError(errorMessage(err));
      loadedRevisionRef.current = null;
      await queryClient.invalidateQueries({ queryKey: ['library-node', nodeId] });
    } finally {
      setSaving(false);
    }
  };

  if (nodeQuery.isLoading) return <Loading label="Loading node…" />;
  if (nodeQuery.error) return <ErrorBanner message={errorMessage(nodeQuery.error)} />;
  if (!draft) return null;

  return (
    <div>
      <PageHeader
        breadcrumb={<Link to="/nodes">← Node Library</Link>}
        title={
          <span className="title-with-badge">
            {draft.name}
            {dirty && <span className="pill muted">Unsaved changes</span>}
          </span>
        }
        actions={
          <button
            type="button"
            className="button primary"
            disabled={saving || !dirty}
            onClick={() => void save()}
          >
            {saving ? 'Saving…' : 'Save node'}
          </button>
        }
      />
      <ErrorBanner message={formError} onDismiss={() => setFormError(null)} />
      {feedback && (
        <div className={`banner ${feedback.startsWith('Validation failed') ? 'error' : 'success'}`}>{feedback}</div>
      )}
      <InfoBanner>
        This node is shared by every workflow that references it. Editing it changes those
        workflows and future projects; existing projects keep their own snapshots.
        {usedBy > 0 ? ` Currently used by ${usedBy} workflow${usedBy === 1 ? '' : 's'}.` : ''}
      </InfoBanner>

      <div className="card">
        <div className="card-head">
          <h2>Node definition</h2>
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
          <Field label="Pass method" hint="How a node using this node becomes passed.">
            <select
              value={draft.pass_method}
              onChange={(event) =>
                updateDraft((prev) => ({ ...prev, pass_method: event.target.value as NodeDefinition['pass_method'] }))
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
          <Field
            label="Execution worker override"
            hint="Leave at the workflow default unless this node must run on a specific worker. Push nodes must target the worker holding their source files; pull nodes target the worker that receives them."
          >
            <select
              value={draft.worker ?? ''}
              onChange={(event) =>
                updateDraft((prev) => {
                  if (!event.target.value) {
                    const next = { ...prev };
                    delete next.worker;
                    return next;
                  }
                  return { ...prev, worker: event.target.value };
                })
              }
            >
              <option value="">Use workflow default</option>
              {availableWorkerTargets.map((name) => (
                <option key={name} value={name}>
                  {name === 'local' ? 'Local (coordinator)' : name}
                </option>
              ))}
            </select>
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
                placeholder="team-a/notes.md or team-a/"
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
          <p className="muted small">Mark outputs to send their snapshot upstream on rework.</p>
          {draft.outputs.length === 0 && <p className="muted small">No declared outputs.</p>}
          {draft.outputs.map((io, index) => (
            <div className="io-row" key={index}>
              <input
                value={io.path}
                placeholder="team-b/draft.md"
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

              <WorkerEditor
                ai={draft.ai}
                script={draft.script}
                push={draft.push}
                pull={draft.pull}
                runtimeList={runtimeList}
                skills={skills.data ?? []}
                defaultAgent={defaultAgentId()}
          defaultRetries={2}
          defaultTimeoutSeconds={1800}
          onChange={(next: WorkerValue) =>
            updateDraft((prev) => {
              const updated = { ...prev };
              if (next.ai) updated.ai = next.ai;
              else delete updated.ai;
              if (next.script) updated.script = next.script;
              else delete updated.script;
              if (next.push) updated.push = next.push;
              else delete updated.push;
              if (next.pull) updated.pull = next.pull;
              else delete updated.pull;
              if (next.push || next.pull) updated.pass_method = 'ai_ready';
              return updated;
            })
          }
        />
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
