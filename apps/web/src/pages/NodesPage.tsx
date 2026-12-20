import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { nextCopyName, type NodeDefinition } from '@brook/contracts';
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

function starterNode(name: string): Omit<NodeDefinition, 'id'> {
  return {
    schema: 'node/v1',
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
  const [newName, setNewName] = useState('');
  const [duplicateName, setDuplicateName] = useState('');
  const [showDelete, setShowDelete] = useState<NodeSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<NodeDefinition>('/api/nodes', {
        method: 'POST',
        body: { node: starterNode(newName.trim()) },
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
        body: { name: duplicateName.trim() },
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
                        : node.push
                          ? ' · Push to coordinator'
                          : node.pull
                            ? ' · Pull from coordinator'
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
                    setDuplicateName(
                      nextCopyName(
                        node.name,
                        (nodes.data ?? []).map((item) => item.name),
                      ),
                    );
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
                disabled={!newName.trim() || create.isPending}
                onClick={() => create.mutate()}
              >
                {create.isPending ? 'Creating…' : 'Create node'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="Name" hint="Names must be unique in the node library.">
            <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="AI Draft" autoFocus />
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
                disabled={!duplicateName.trim() || duplicate.isPending}
                onClick={() => duplicate.mutate()}
              >
                {duplicate.isPending ? 'Duplicating…' : 'Duplicate node'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="Name" hint="Names must be unique in the node library.">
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
