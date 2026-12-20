import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { NodeDefinition } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useNodes } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  PageHeader,
} from '../components';
import type { NodeSummary } from '../types';

function starterNode(id: string, name: string): NodeDefinition {
  return {
    schema: 'node/v1',
    id,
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

export function NodesPage() {
  const nodes = useNodes();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [showDuplicate, setShowDuplicate] = useState<NodeSummary | null>(null);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [duplicateId, setDuplicateId] = useState('');
  const [showDelete, setShowDelete] = useState<NodeSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<NodeDefinition>('/api/nodes', {
        method: 'POST',
        body: { node: starterNode(newId.trim(), newName.trim()) },
      }),
    onSuccess: (node) => {
      void queryClient.invalidateQueries({ queryKey: ['nodes'] });
      setShowCreate(false);
      navigate(`/nodes/${node.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const duplicate = useMutation({
    mutationFn: () =>
      api<NodeDefinition>(`/api/nodes/${encodeURIComponent(showDuplicate?.id ?? '')}/duplicate`, {
        method: 'POST',
        body: { newId: duplicateId.trim() },
      }),
    onSuccess: (node) => {
      void queryClient.invalidateQueries({ queryKey: ['nodes'] });
      setShowDuplicate(null);
      navigate(`/nodes/${node.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: () =>
      api<{ ok: boolean }>(`/api/nodes/${encodeURIComponent(showDelete?.id ?? '')}`, {
        method: 'DELETE',
        body: {},
        ifMatch: showDelete?.revision,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['nodes'] });
      setShowDelete(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div>
      <PageHeader
        title="Node Library"
        subtitle="Reusable nodes for workflows."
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
            New node
          </button>
        }
      />
      <ErrorBanner message={nodes.error ? errorMessage(nodes.error) : null} />
      {nodes.isLoading ? (
        <Loading label="Loading nodes…" />
      ) : (nodes.data ?? []).length === 0 ? (
        <EmptyState title="No nodes">
          <p>Create a node to reuse it while assembling workflows.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {(nodes.data ?? []).map((node) => (
            <div className="card node-item" key={node.id}>
              <div className="project-card-head">
                <div>
                  <Link to={`/nodes/${node.id}`} className="card-title">
                    {node.name}
                  </Link>
                  <div className="muted small">
                    {passMethodLabels[node.pass_method] ?? node.pass_method}
                    {node.hasAi
                      ? ` · AI automation${node.ai?.model ? ` / ${node.ai.model}` : ''}`
                      : node.script
                        ? ' · Script automation'
                        : ' · Manual'}
                  </div>
                </div>
                {!node.validation.valid && <span className="pill bad">Invalid</span>}
              </div>
              {node.description && <p className="muted small">{node.description}</p>}
              {!node.validation.valid && (
                <div className="banner error">
                  {node.validation.errors.slice(0, 3).map((issue) => (
                    <div key={issue.code + issue.message}>{issue.message}</div>
                  ))}
                </div>
              )}
              <div className="button-row">
                <Link className="button" to={`/nodes/${node.id}`}>
                  Edit node
                </Link>
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => {
                    setError(null);
                    setDuplicateId(`${node.id}-copy`);
                    setShowDuplicate(node);
                  }}
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  className="button danger"
                  onClick={() => {
                    setError(null);
                    setShowDelete(node);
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
          title="New node"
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
                {create.isPending ? 'Creating…' : 'Create node'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="Node id" hint="Lowercase letters, digits, and hyphens.">
            <input value={newId} onChange={(event) => setNewId(event.target.value)} placeholder="ai-draft" autoFocus />
          </Field>
          <Field label="Name">
            <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="AI Draft" />
          </Field>
          <p className="muted small">Starts as an owner-submit node.</p>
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
                {duplicate.isPending ? 'Duplicating…' : 'Duplicate node'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="New node id">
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
                {remove.isPending ? 'Deleting…' : 'Delete node'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <p>Nodes already instantiated from this node keep their configuration.</p>
          <p className="muted small">This cannot be undone.</p>
        </Modal>
      )}
    </div>
  );
}
