import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { WorkflowTemplate } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useTemplates } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  PageHeader,
} from '../components';
import type { TemplateSummary } from '../types';

function starterTemplate(id: string, name: string): WorkflowTemplate {
  return {
    schema: 'workflow-template/v1',
    id,
    name,
    revision: 1,
    description: '',
    initial_inputs: [
      {
        type: 'file',
        path: 'inputs/notes.md',
        description: 'Starting document for every project created from this template.',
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

export function TemplatesPage() {
  const templates = useTemplates();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [showDuplicate, setShowDuplicate] = useState<TemplateSummary | null>(null);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [duplicateId, setDuplicateId] = useState('');
  const [showDelete, setShowDelete] = useState<TemplateSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<WorkflowTemplate>('/api/templates', {
        method: 'POST',
        body: { template: starterTemplate(newId.trim(), newName.trim()) },
      }),
    onSuccess: (template) => {
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
      setShowCreate(false);
      navigate(`/templates/${template.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const duplicate = useMutation({
    mutationFn: () =>
      api<WorkflowTemplate>(`/api/templates/${encodeURIComponent(showDuplicate?.id ?? '')}/duplicate`, {
        method: 'POST',
        body: { newId: duplicateId.trim() },
      }),
    onSuccess: (template) => {
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
      setShowDuplicate(null);
      navigate(`/templates/${template.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: () =>
      api<{ ok: boolean }>(`/api/templates/${encodeURIComponent(showDelete?.id ?? '')}`, {
        method: 'DELETE',
        body: {},
        ifMatch: showDelete?.revision,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
      setShowDelete(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div>
      <PageHeader
        title="Template Library"
        subtitle="Templates for new projects; changes do not affect projects already created."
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
            New template
          </button>
        }
      />
      <ErrorBanner message={templates.error ? errorMessage(templates.error) : null} />
      {templates.isLoading ? (
        <Loading label="Loading templates…" />
      ) : (templates.data ?? []).length === 0 ? (
        <EmptyState title="No templates">
          <p>Create a template to define a fixed workflow before creating projects.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {(templates.data ?? []).map((template) => (
            <div className="card template-card" key={template.id}>
              <div className="project-card-head">
                <div>
                  <Link to={`/templates/${template.id}`} className="card-title">
                    {template.name}
                  </Link>
                  <div className="muted small">
                    {template.nodeCount} node{template.nodeCount === 1 ? '' : 's'} ·{' '}
                    {template.initialInputCount} initial input{template.initialInputCount === 1 ? '' : 's'}
                  </div>
                </div>
                {!template.validation.valid && <span className="pill bad">Invalid</span>}
              </div>
              {template.description && <p className="muted small">{template.description}</p>}
              {!template.validation.valid && (
                <div className="banner error">
                  {template.validation.errors.slice(0, 3).map((issue) => (
                    <div key={issue.code + issue.message}>{issue.message}</div>
                  ))}
                </div>
              )}
              <div className="button-row">
                <Link className="button" to={`/templates/${template.id}`}>
                  Edit template
                </Link>
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => {
                    setError(null);
                    setDuplicateId(`${template.id}-copy`);
                    setShowDuplicate(template);
                  }}
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  className="button danger"
                  onClick={() => {
                    setError(null);
                    setShowDelete(template);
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
          title="New template"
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
                {create.isPending ? 'Creating…' : 'Create template'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="Template id" hint="Lowercase letters, digits, and hyphens.">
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
                {duplicate.isPending ? 'Duplicating…' : 'Duplicate template'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="New template id">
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
                {remove.isPending ? 'Deleting…' : 'Delete template'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <p>
            Existing projects keep their workflow; new projects can no longer use this template.
          </p>
          <p className="muted small">This cannot be undone.</p>
        </Modal>
      )}
    </div>
  );
}
