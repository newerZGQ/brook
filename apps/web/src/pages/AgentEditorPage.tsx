import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type {
  AgentDefinition,
  ValidationIssue,
  ValidationResult,
} from '@brook/contracts';
import { api, errorMessage } from '../api';
import {
  useAgent,
  useAgents,
  useRuntimes,
  useSkills,
  useMcpServers,
  useWorkerPresets,
  useWorkers,
} from '../hooks';
import { ErrorBanner, Field, InfoBanner, Loading, PageHeader } from '../components';
import { WorkerEditor, type WorkerValue } from '../worker-editor';

const passMethods: Array<{ value: AgentDefinition['pass_method']; label: string }> = [
  { value: 'owner_submit', label: 'Owner submit' },
  { value: 'ai_ready', label: 'Automation ready' },
  { value: 'review', label: 'Review' },
];

export function AgentEditorPage() {
  const { agentId = '' } = useParams();
  const agentQuery = useAgent(agentId);
  const runtimes = useRuntimes();
  const skills = useSkills();
  const mcpServers = useMcpServers();
  const workers = useWorkers();
  const workerPresets = useWorkerPresets();
  const agents = useAgents();
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState<AgentDefinition | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const loadedRevisionRef = useRef<number | null>(null);

  useEffect(() => {
    const data = agentQuery.data;
    if (!data) return;
    if (loadedRevisionRef.current === data.revision && draft) return;
    loadedRevisionRef.current = data.revision;
    setDraft(structuredClone(data));
    setIssues([]);
    setFeedback(null);
    setFormError(null);
    setDirty(false);
  }, [agentQuery.data, draft]);

  const runtimeList = runtimes.data ?? [];
  const availableWorkerTargets = [
    ...new Set([
      'local',
      ...(workerPresets.data ?? []).map((preset) => preset.name),
      ...(workers.data ?? []).map((worker) => worker.name),
      ...(draft?.worker ? [draft.worker] : []),
    ]),
  ];
  const usedBy = agents.data?.find((agent) => agent.id === agentId)?.usedByWorkflows ?? 0;

  const markDirty = () => {
    setDirty(true);
    setFeedback(null);
    setFormError(null);
  };

  const updateDraft = (updater: (prev: AgentDefinition) => AgentDefinition) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    markDirty();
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
      const validation = await api<ValidationResult>('/api/agents/validate', {
        method: 'POST',
        body: { agent: draft },
      });
      setIssues([...validation.errors, ...validation.warnings]);
      if (!validation.valid) {
        setFeedback('Validation failed — agent was not saved.');
        return;
      }
      const saved = await api<AgentDefinition>(`/api/agents/${encodeURIComponent(agentId)}`, {
        method: 'PUT',
        body: draft,
        ifMatch: agentQuery.data?.revision ?? draft.revision,
      });
      setDirty(false);
      setFeedback('Agent saved.');
      loadedRevisionRef.current = saved.revision;
      setDraft((prev) => (prev ? { ...prev, revision: saved.revision } : prev));
      queryClient.setQueryData(['library-agent', agentId], saved);
      await queryClient.invalidateQueries({ queryKey: ['agents'] });
    } catch (err) {
      setFormError(errorMessage(err));
      loadedRevisionRef.current = null;
      await queryClient.invalidateQueries({ queryKey: ['library-agent', agentId] });
    } finally {
      setSaving(false);
    }
  };

  if (agentQuery.isLoading) return <Loading label="Loading agent…" />;
  if (agentQuery.error) return <ErrorBanner message={errorMessage(agentQuery.error)} />;
  if (!draft) return null;

  return (
    <div>
      <PageHeader
        breadcrumb={<Link to="/agents">← Agent Library</Link>}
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
            {saving ? 'Saving…' : 'Save agent'}
          </button>
        }
      />
      <ErrorBanner message={formError} onDismiss={() => setFormError(null)} />
      {feedback && (
        <div className={`banner ${feedback.startsWith('Validation failed') ? 'error' : 'success'}`}>{feedback}</div>
      )}
      <InfoBanner>
        This agent is shared by every workflow that references it. Editing it changes those
        workflows and future projects; existing projects keep their own snapshots.
        {usedBy > 0 ? ` Currently used by ${usedBy} workflow${usedBy === 1 ? '' : 's'}.` : ''}
      </InfoBanner>

      <div className="card">
        <div className="card-head">
          <h2>Agent definition</h2>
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
          <Field label="Pass method" hint="How an agent using this agent becomes passed.">
            <select
              value={draft.pass_method}
              onChange={(event) =>
                updateDraft((prev) => ({ ...prev, pass_method: event.target.value as AgentDefinition['pass_method'] }))
              }
            >
              {passMethods.map((method) => (
                <option key={method.value} value={method.value}>
                  {method.label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Execution worker override"
            hint="Leave at the workflow default unless this agent must run on a specific worker. Push agents must target the worker holding their source files; pull agents target the worker that receives them."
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

        <div className="card-head">
          <h3>Context files and paths</h3>
        </div>
        <p className="muted small">
          Inputs, outputs, string parameter files, and transfer paths are managed in the
          Context tab so every file this agent can access lives in one place.
        </p>
        <div className="button-row">
          <Link className="button small" to={`/context?agent=${encodeURIComponent(agentId)}`}>
            Manage in Context
          </Link>
        </div>

              <WorkerEditor
                ai={draft.ai}
                script={draft.script}
                push={draft.push}
                pull={draft.pull}
                runtimeList={runtimeList}
                skills={skills.data ?? []}
                mcpServers={mcpServers.data ?? []}
                defaultAgent={defaultAgentId()}
                agentId={agentId}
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
