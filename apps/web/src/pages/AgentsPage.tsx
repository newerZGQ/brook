import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { nextCopyName, type AgentDefinition } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useAgents } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  PageHeader,
} from '../components';
import type { AgentSummary } from '../types';

function starterAgent(name: string): Omit<AgentDefinition, 'id'> {
  return {
    schema: 'agent/v1',
    name,
    revision: 1,
    description: '',
    pass_method: 'owner_submit',
    inputs: [],
    outputs: [],
  };
}

const passMethodLabels: Record<string, string> = {
  owner_submit: 'Owner submit',
  ai_ready: 'Automation ready',
  review: 'Review',
};

export function AgentsPage() {
  const agents = useAgents();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [showDuplicate, setShowDuplicate] = useState<AgentSummary | null>(null);
  const [newName, setNewName] = useState('');
  const [duplicateName, setDuplicateName] = useState('');
  const [showDelete, setShowDelete] = useState<AgentSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<AgentDefinition>('/api/agents', {
        method: 'POST',
        body: { agent: starterAgent(newName.trim()) },
      }),
    onSuccess: (agent) => {
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
      setShowCreate(false);
      navigate(`/agents/${agent.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const duplicate = useMutation({
    mutationFn: () =>
      api<AgentDefinition>(`/api/agents/${encodeURIComponent(showDuplicate?.id ?? '')}/duplicate`, {
        method: 'POST',
        body: { name: duplicateName.trim() },
      }),
    onSuccess: (agent) => {
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
      setShowDuplicate(null);
      navigate(`/agents/${agent.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: () =>
      api<{ ok: boolean }>(`/api/agents/${encodeURIComponent(showDelete?.id ?? '')}`, {
        method: 'DELETE',
        body: {},
        ifMatch: showDelete?.revision,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
      setShowDelete(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div>
      <PageHeader
        title="Agent Library"
        subtitle="Reusable agents for workflows."
        actions={
          <button
            type="button"
            className="button primary"
            onClick={() => {
              setError(null);
              setNewName('');
              setShowCreate(true);
            }}
          >
            New agent
          </button>
        }
      />
      <ErrorBanner message={agents.error ? errorMessage(agents.error) : null} />
      {agents.isLoading ? (
        <Loading label="Loading agents…" />
      ) : (agents.data ?? []).length === 0 ? (
        <EmptyState title="No agents">
          <p>Create an agent to reuse it while assembling workflows.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {(agents.data ?? []).map((agent) => (
            <div className="card agent-item" key={agent.id}>
              <div className="project-card-head">
                <div>
                  <Link to={`/agents/${agent.id}`} className="card-title">
                    {agent.name}
                  </Link>
                  <div className="muted small">
                    {passMethodLabels[agent.pass_method] ?? agent.pass_method}
                    {agent.hasAi
                      ? ` · AI automation${agent.ai?.model ? ` / ${agent.ai.model}` : ''}`
                      : agent.script
                        ? ' · Script automation'
                        : agent.push
                          ? ' · Push to coordinator'
                          : agent.pull
                            ? ' · Pull from coordinator'
                            : ' · Manual'}
                  </div>
                </div>
                {!agent.validation.valid && <span className="pill bad">Invalid</span>}
              </div>
              {agent.description && <p className="muted small">{agent.description}</p>}
              {!agent.validation.valid && (
                <div className="banner error">
                  {agent.validation.errors.slice(0, 3).map((issue) => (
                    <div key={issue.code + issue.message}>{issue.message}</div>
                  ))}
                </div>
              )}
              <div className="button-row">
                <Link className="button" to={`/agents/${agent.id}`}>
                  Edit agent
                </Link>
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => {
                    setError(null);
                    setDuplicateName(
                      nextCopyName(
                        agent.name,
                        (agents.data ?? []).map((item) => item.name),
                      ),
                    );
                    setShowDuplicate(agent);
                  }}
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  className="button danger"
                  onClick={() => {
                    setError(null);
                    setShowDelete(agent);
                  }}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {showCreate && (
        <Modal
          title="New agent"
          onClose={() => setShowCreate(false)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setShowCreate(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={!newName.trim() || create.isPending}
                onClick={() => create.mutate()}
              >
                {create.isPending ? 'Creating…' : 'Create agent'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="Name" hint="Names must be unique in the agent library.">
            <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="AI Draft" autoFocus />
          </Field>
          <p className="muted small">Starts as an owner-submit agent.</p>
        </Modal>
      )}

      {showDuplicate && (
        <Modal
          title={`Duplicate “${showDuplicate.name}”`}
          onClose={() => setShowDuplicate(null)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setShowDuplicate(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={!duplicateName.trim() || duplicate.isPending}
                onClick={() => duplicate.mutate()}
              >
                {duplicate.isPending ? 'Duplicating…' : 'Duplicate agent'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="Name" hint="Names must be unique in the agent library.">
            <input
              value={duplicateName}
              onChange={(event) => setDuplicateName(event.target.value)}
              autoFocus
            />
          </Field>
          <p className="muted small">Creates an independent copy with a generated id.</p>
        </Modal>
      )}

      {showDelete && (
        <Modal
          title={`Delete “${showDelete.name}”`}
          onClose={() => setShowDelete(null)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setShowDelete(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="button danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
              >
                {remove.isPending ? 'Deleting…' : 'Delete agent'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <p>Agents already instantiated from this agent keep their configuration.</p>
          <p className="muted small">This cannot be undone.</p>
        </Modal>
      )}
    </div>
  );
}
