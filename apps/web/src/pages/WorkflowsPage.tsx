import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { WorkflowDefinition } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useWorkflows } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  PageHeader,
} from '../components';
import type { WorkflowSummary } from '../types';

function starterWorkflow(id: string, name: string): WorkflowDefinition {
  return {
    schema: 'workflow-definition/v1',
    id,
    name,
    revision: 1,
    description: '',
    return_paths: [],
    initial_inputs: [
      {
        type: 'file',
        path: 'inputs/notes.md',
        description: 'Starting document for every project created from this workflow.',
        content: '# Notes\n\nReplace this starter document with the initial input for the workflow.\n',
        encoding: 'utf8',
      },
    ],
    defaults: { max_rounds: 3, ai_retries: 2, ai_timeout_seconds: 1800 },
    nodes: [
      {
        id: 'step-1',
        title: 'Step 1',
        pass_method: 'owner_submit',
        inputs: [],
        outputs: [],
      },
    ],
    edges: [],
    rework: {},
  };
}

export function WorkflowsPage() {
  const workflows = useWorkflows();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [showDuplicate, setShowDuplicate] = useState<WorkflowSummary | null>(null);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [duplicateId, setDuplicateId] = useState('');
  const [showDelete, setShowDelete] = useState<WorkflowSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<WorkflowDefinition>('/api/workflows', {
        method: 'POST',
        body: { workflow: starterWorkflow(newId.trim(), newName.trim()) },
      }),
    onSuccess: (workflow) => {
      void queryClient.invalidateQueries({ queryKey: ['workflows'] });
      setShowCreate(false);
      navigate(`/workflows/${workflow.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const duplicate = useMutation({
    mutationFn: () =>
      api<WorkflowDefinition>(`/api/workflows/${encodeURIComponent(showDuplicate?.id ?? '')}/duplicate`, {
        method: 'POST',
        body: { newId: duplicateId.trim() },
      }),
    onSuccess: (workflow) => {
      void queryClient.invalidateQueries({ queryKey: ['workflows'] });
      setShowDuplicate(null);
      navigate(`/workflows/${workflow.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: () =>
      api<{ ok: boolean }>(`/api/workflows/${encodeURIComponent(showDelete?.id ?? '')}`, {
        method: 'DELETE',
        body: {},
        ifMatch: showDelete?.revision,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['workflows'] });
      setShowDelete(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div>
      <PageHeader
        title="Workflow Library"
        subtitle="Workflows for new projects; changes do not affect projects already created."
        actions={
          <button
            type="button"
            className="button primary"
            onClick={() => {
              setError(null);
              setNewId('');
              setNewName('');
              setShowCreate(true);
            }}
          >
            New workflow
          </button>
        }
      />
      <ErrorBanner message={workflows.error ? errorMessage(workflows.error) : null} />
      {workflows.isLoading ? (
        <Loading label="Loading workflows…" />
      ) : (workflows.data ?? []).length === 0 ? (
        <EmptyState title="No workflows">
          <p>Create a workflow to define a fixed workflow before creating projects.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {(workflows.data ?? []).map((workflow) => (
            <div className="card workflow-card" key={workflow.id}>
              <div className="project-card-head">
                <div>
                  <Link to={`/workflows/${workflow.id}`} className="card-title">
                    {workflow.name}
                  </Link>
                  <div className="muted small">
                    {workflow.nodeCount} node{workflow.nodeCount === 1 ? '' : 's'} ·{' '}
                    {workflow.initialInputCount} initial input{workflow.initialInputCount === 1 ? '' : 's'}
                  </div>
                </div>
                {!workflow.validation.valid && <span className="pill bad">Invalid</span>}
              </div>
              {workflow.description && <p className="muted small">{workflow.description}</p>}
              {!workflow.validation.valid && (
                <div className="banner error">
                  {workflow.validation.errors.slice(0, 3).map((issue) => (
                    <div key={issue.code + issue.message}>{issue.message}</div>
                  ))}
                </div>
              )}
              <div className="button-row">
                <Link className="button" to={`/workflows/${workflow.id}`}>
                  Edit workflow
                </Link>
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => {
                    setError(null);
                    setDuplicateId(`${workflow.id}-copy`);
                    setShowDuplicate(workflow);
                  }}
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  className="button danger"
                  onClick={() => {
                    setError(null);
                    setShowDelete(workflow);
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
          title="New workflow"
          onClose={() => setShowCreate(false)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setShowCreate(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={!newId.trim() || !newName.trim() || create.isPending}
                onClick={() => create.mutate()}
              >
                {create.isPending ? 'Creating…' : 'Create workflow'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="Workflow id" hint="Lowercase letters, digits, and hyphens.">
            <input value={newId} onChange={(event) => setNewId(event.target.value)} placeholder="my-workflow" autoFocus />
          </Field>
          <Field label="Name">
            <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="My Workflow" />
          </Field>
          <p className="muted small">Starts with one owner-submit node and one initial input.</p>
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
                disabled={!duplicateId.trim() || duplicate.isPending}
                onClick={() => duplicate.mutate()}
              >
                {duplicate.isPending ? 'Duplicating…' : 'Duplicate workflow'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="New workflow id">
            <input value={duplicateId} onChange={(event) => setDuplicateId(event.target.value)} autoFocus />
          </Field>
          <p className="muted small">Creates an independent copy.</p>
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
                {remove.isPending ? 'Deleting…' : 'Delete workflow'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <p>
            Existing projects keep their workflow; new projects can no longer use this workflow.
          </p>
          <p className="muted small">This cannot be undone.</p>
        </Modal>
      )}
    </div>
  );
}
