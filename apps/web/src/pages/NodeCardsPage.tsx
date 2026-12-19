import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { NodeCardTemplate } from '@brook/contracts';
import { askUserLevelLabels } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useNodeCards } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  InfoBanner,
  Loading,
  Modal,
  PageHeader,
} from '../components';
import type { NodeCardSummary } from '../types';

function starterCard(id: string, name: string): NodeCardTemplate {
  return {
    schema: 'node-card/v1',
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
  ai_ready: 'Worker ready',
  review: 'Review',
};

export function NodeCardsPage() {
  const cards = useNodeCards();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [showDuplicate, setShowDuplicate] = useState<NodeCardSummary | null>(null);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [duplicateId, setDuplicateId] = useState('');
  const [showDelete, setShowDelete] = useState<NodeCardSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<NodeCardTemplate>('/api/node-cards', {
        method: 'POST',
        body: { card: starterCard(newId.trim(), newName.trim()) },
      }),
    onSuccess: (card) => {
      void queryClient.invalidateQueries({ queryKey: ['node-cards'] });
      setShowCreate(false);
      navigate(`/node-cards/${card.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const duplicate = useMutation({
    mutationFn: () =>
      api<NodeCardTemplate>(`/api/node-cards/${encodeURIComponent(showDuplicate?.id ?? '')}/duplicate`, {
        method: 'POST',
        body: { newId: duplicateId.trim() },
      }),
    onSuccess: (card) => {
      void queryClient.invalidateQueries({ queryKey: ['node-cards'] });
      setShowDuplicate(null);
      navigate(`/node-cards/${card.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: () =>
      api<{ ok: boolean }>(`/api/node-cards/${encodeURIComponent(showDelete?.id ?? '')}`, {
        method: 'DELETE',
        body: {},
        ifMatch: showDelete?.revision,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['node-cards'] });
      setShowDelete(null);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div>
      <PageHeader
        title="Node Card Library"
        subtitle="Reusable node cards for assembling workflow templates. Add a card to a workflow to create a node; each node can then choose which agent runtime and model it uses."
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
            New node card
          </button>
        }
      />
      <InfoBanner>
        A node card stores a node&apos;s pass method, declared inputs/outputs, AI prompt, default agent and model,
        limits, and retries. Cards are local to the application. Editing a card does not change workflows that
        already instantiated it.
      </InfoBanner>
      <ErrorBanner message={cards.error ? errorMessage(cards.error) : null} />
      {cards.isLoading ? (
        <Loading label="Loading node cards…" />
      ) : (cards.data ?? []).length === 0 ? (
        <EmptyState title="No node cards">
          <p>Create a node card to reuse it while assembling workflow templates.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {(cards.data ?? []).map((card) => (
            <div className="card template-card" key={card.id}>
              <div className="project-card-head">
                <div>
                  <Link to={`/node-cards/${card.id}`} className="card-title">
                    {card.name}
                  </Link>
                  <div className="muted small">
                    <code>{card.id}</code> · revision {card.revision} · {passMethodLabels[card.pass_method] ?? card.pass_method}
                    {card.hasAi
                      ? ` · agent ${card.ai?.agent ?? card.defaultAgent ?? '—'}${
                          card.ai?.model ? ` / ${card.ai.model}` : ''
                        } · questions ${askUserLevelLabels[card.ai?.ask_user_level ?? 'off']}`
                      : card.script
                        ? ' · TypeScript script'
                        : ' · no worker'}
                  </div>
                </div>
                <span className={`pill ${card.validation.valid ? 'good' : 'bad'}`}>
                  {card.validation.valid ? 'Valid' : 'Invalid'}
                </span>
              </div>
              {card.description && <p className="muted small">{card.description}</p>}
              {!card.validation.valid && (
                <div className="banner error">
                  {card.validation.errors.slice(0, 3).map((issue) => (
                    <div key={issue.code + issue.message}>{issue.message}</div>
                  ))}
                </div>
              )}
              <div className="button-row">
                <Link className="button" to={`/node-cards/${card.id}`}>
                  Edit card
                </Link>
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => {
                    setError(null);
                    setDuplicateId(`${card.id}-copy`);
                    setShowDuplicate(card);
                  }}
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  className="button danger"
                  onClick={() => {
                    setError(null);
                    setShowDelete(card);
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
          title="New node card"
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
                {create.isPending ? 'Creating…' : 'Create node card'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="Card id" hint="Lowercase letters, digits, and hyphens. Used for the card filename and as the default node id prefix.">
            <input value={newId} onChange={(event) => setNewId(event.target.value)} placeholder="ai-draft" autoFocus />
          </Field>
          <Field label="Name">
            <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="AI Draft" />
          </Field>
          <p className="muted small">
            The new card starts as an owner-submit node. Configure the pass method, inputs/outputs, worker, and
            default agent/model in the editor.
          </p>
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
                {duplicate.isPending ? 'Duplicating…' : 'Duplicate card'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <Field label="New card id">
            <input value={duplicateId} onChange={(event) => setDuplicateId(event.target.value)} autoFocus />
          </Field>
          <p className="muted small">Duplication copies the full card definition and resets the revision to 1.</p>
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
                {remove.isPending ? 'Deleting…' : 'Delete card'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} />
          <p>
            Delete node card <code>{showDelete.id}</code>? Nodes already instantiated from it keep their
            configuration.
          </p>
          <p className="muted small">This cannot be undone.</p>
        </Modal>
      )}
    </div>
  );
}
