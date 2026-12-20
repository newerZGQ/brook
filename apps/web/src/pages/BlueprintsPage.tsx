import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Blueprint, WorkflowDefinition } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useBlueprints, useWorkflows } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  PageHeader,
} from '../components';
import type { BlueprintSummary } from '../types';

function starterBlueprint(
  id: string,
  name: string,
  workflow: WorkflowDefinition,
): Blueprint {
  return {
    schema: 'blueprint/v1',
    id,
    name,
    description: '',
    segments: [
      {
        key: 'main',
        name: workflow.name,
        workflow,
      },
    ],
    handoffs: [],
    rework: [],
  };
}

export function BlueprintsPage() {
  const blueprints = useBlueprints();
  const workflows = useWorkflows();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [showDuplicate, setShowDuplicate] = useState<BlueprintSummary | null>(null);
  const [showDelete, setShowDelete] = useState<BlueprintSummary | null>(null);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [initialWorkflowId, setInitialWorkflowId] = useState('');
  const [duplicateId, setDuplicateId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const workflowList = workflows.data ?? [];

  const create = useMutation({
    mutationFn: async () => {
      const workflow = await api<WorkflowDefinition>(
        `/api/workflows/${encodeURIComponent(initialWorkflowId)}`,
      );
      return api<Blueprint>('/api/blueprints', {
        method: 'POST',
        body: { blueprint: starterBlueprint(newId.trim(), newName.trim(), workflow) },
      });
    },
    onSuccess: (blueprint) => {
      void queryClient.invalidateQueries({ queryKey: ['blueprints'] });
      setShowCreate(false);
      navigate(`/blueprints/${blueprint.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const duplicate = useMutation({
    mutationFn: () =>
      api<Blueprint>(`/api/blueprints/${encodeURIComponent(showDuplicate?.id ?? '')}/duplicate`, {
        method: 'POST',
        body: { newId: duplicateId.trim() },
      }),
    onSuccess: (blueprint) => {
      void queryClient.invalidateQueries({ queryKey: ['blueprints'] });
      setShowDuplicate(null);
      navigate(`/blueprints/${blueprint.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: () =>
      api<{ ok: boolean }>(`/api/blueprints/${encodeURIComponent(showDelete?.id ?? '')}`, {
        method: 'DELETE',
        body: {},
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['blueprints'] });
      setShowDelete(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div>
      <PageHeader
        title="Blueprints"
        subtitle="Reusable assemblies of workflows. A project copies one blueprint; updating a blueprint does not change existing projects."
        actions={
          <button
            type="button"
            className="button primary"
            onClick={() => {
              setError(null);
              setNewId('');
              setNewName('');
              setInitialWorkflowId(workflowList[0]?.id ?? '');
              setShowCreate(true);
            }}
          >
            New blueprint
          </button>
        }
      />
      <ErrorBanner message={blueprints.error ? errorMessage(blueprints.error) : null} />
      {blueprints.isLoading ? (
        <Loading label="Loading blueprints…" />
      ) : (blueprints.data ?? []).length === 0 ? (
        <EmptyState title="No blueprints">
          <p>Create a blueprint to assemble one or more workflows into a complete project.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {(blueprints.data ?? []).map((blueprint) => (
            <div className="card" key={blueprint.id}>
              <div className="project-card-head">
                <div>
                  <Link to={`/blueprints/${blueprint.id}`} className="card-title">
                    {blueprint.name}
                  </Link>
                  <div className="muted small">
                    {blueprint.segmentCount} segment{blueprint.segmentCount === 1 ? '' : 's'} ·{' '}
                    {blueprint.workflowCount} workflow{blueprint.workflowCount === 1 ? '' : 's'}
                  </div>
                </div>
                {!blueprint.validation.valid && <span className="pill bad">Invalid</span>}
                {blueprint.availableUpdates.length > 0 && (
                  <span className="pill warn">
                    {blueprint.availableUpdates.length} update
                    {blueprint.availableUpdates.length === 1 ? '' : 's'}
                  </span>
                )}
              </div>
              {blueprint.description && <p className="muted small">{blueprint.description}</p>}
              {!blueprint.validation.valid && (
                <div className="banner error">
                  {blueprint.validation.errors.slice(0, 3).map((issue) => (
                    <div key={issue.code + issue.message}>{issue.message}</div>
                  ))}
                </div>
              )}
              <div className="button-row">
                <Link className="button" to={`/blueprints/${blueprint.id}`}>
                  Edit blueprint
                </Link>
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => {
                    setError(null);
                    setDuplicateId(`${blueprint.id}-copy`);
                    setShowDuplicate(blueprint);
                  }}
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  className="button danger"
                  onClick={() => {
                    setError(null);
                    setShowDelete(blueprint);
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
          title="New blueprint"
          onClose={() => setShowCreate(false)}
          footer={
            <>
              <button type="button" className="button" onClick={() => setShowCreate(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={
                  !newId.trim() ||
                  !newName.trim() ||
                  !initialWorkflowId ||
                  create.isPending
                }
                onClick={() => create.mutate()}
              >
                {create.isPending ? 'Creating…' : 'Create blueprint'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="Blueprint id" hint="Lowercase letters, digits, and hyphens.">
            <input
              value={newId}
              onChange={(event) => setNewId(event.target.value)}
              placeholder="delivery-blueprint"
              autoFocus
            />
          </Field>
          <Field label="Name">
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="Delivery Blueprint"
            />
          </Field>
          <Field label="Starting workflow" hint="A snapshot of its current revision is copied into the blueprint.">
            <select
              value={initialWorkflowId}
              onChange={(event) => setInitialWorkflowId(event.target.value)}
            >
              {workflowList.map((workflow) => (
                <option key={workflow.id} value={workflow.id}>
                  {workflow.name} · rev {workflow.revision}
                </option>
              ))}
            </select>
          </Field>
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
                {duplicate.isPending ? 'Duplicating…' : 'Duplicate blueprint'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="New blueprint id">
            <input
              value={duplicateId}
              onChange={(event) => setDuplicateId(event.target.value)}
              autoFocus
            />
          </Field>
        </Modal>
      )}

      {showDelete && (
        <Modal
          title={`Delete “${showDelete.name}”?`}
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
                {remove.isPending ? 'Deleting…' : 'Delete blueprint'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <p>Projects already created from this blueprint keep their copied workflow.</p>
        </Modal>
      )}
    </div>
  );
}
