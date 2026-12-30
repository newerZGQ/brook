import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Skill } from '@brook/contracts';
import { api, errorMessage } from '../api';
import { useSkills } from '../hooks';
import {
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  PageHeader,
} from '../components';

interface SkillDraft {
  id?: string;
  revision?: number;
  name: string;
  description: string;
  instructions: string;
}

function emptyDraft(): SkillDraft {
  return { name: '', description: '', instructions: '' };
}

export function SkillsPage() {
  const skillsQuery = useSkills();
  const queryClient = useQueryClient();
  const [editor, setEditor] = useState<SkillDraft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string; revision: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingSkill, setLoadingSkill] = useState(false);

  const save = useMutation({
    mutationFn: async (draft: SkillDraft) => {
      const payload = {
        schema: 'skill/v1',
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name.trim(),
        ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
        instructions: draft.instructions,
        revision: draft.revision ?? 1,
      };
      if (!draft.id) {
        return api<Skill>('/api/skills', { method: 'POST', body: { skill: payload } });
      }
      return api<Skill>(`/api/skills/${encodeURIComponent(draft.id)}`, {
        method: 'PUT',
        body: { skill: payload },
        ifMatch: draft.revision,
      });
    },
    onSuccess: () => {
      setEditor(null);
      void queryClient.invalidateQueries({ queryKey: ['skills'] });
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: async (target: { id: string; revision: number }) =>
      api<{ ok: boolean }>(`/api/skills/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
        body: {},
        ifMatch: target.revision,
      }),
    onSuccess: () => {
      setDeleteTarget(null);
      void queryClient.invalidateQueries({ queryKey: ['skills'] });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const openSkill = async (id: string) => {
    setError(null);
    setLoadingSkill(true);
    try {
      const skill = await api<Skill>(`/api/skills/${encodeURIComponent(id)}`);
      setEditor({
        id: skill.id,
        revision: skill.revision,
        name: skill.name,
        description: skill.description ?? '',
        instructions: skill.instructions,
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoadingSkill(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Skill Library"
        subtitle="Shared instruction blocks that AI agents can select. Agents reference skills; existing projects keep the snapshot they were created with."
        actions={
          <button
            type="button"
            className="button primary"
            onClick={() => {
              setError(null);
              setEditor(emptyDraft());
            }}
          >
            New skill
          </button>
        }
      />
      <ErrorBanner message={skillsQuery.error ? errorMessage(skillsQuery.error) : error} />
      {skillsQuery.isLoading ? (
        <Loading label="Loading skills…" />
      ) : (skillsQuery.data ?? []).length === 0 ? (
        <EmptyState title="No skills">
          <p>Create a skill to reuse instructions across AI agents.</p>
        </EmptyState>
      ) : (
        <div className="card-list">
          {(skillsQuery.data ?? []).map((skill) => (
            <div className="card" key={skill.id}>
              <div className="project-card-head">
                <div>
                  <span className="card-title">{skill.name}</span>
                  <div className="muted small">
                    {skill.id} · rev {skill.revision} · {skill.instructionsBytes} bytes
                    {skill.usedByAgents > 0
                      ? ` · used by ${skill.usedByAgents} agent${skill.usedByAgents === 1 ? '' : 's'}`
                      : ''}
                  </div>
                </div>
              </div>
              {skill.description && <p className="muted small">{skill.description}</p>}
              <div className="button-row">
                <button
                  type="button"
                  className="button"
                  disabled={loadingSkill}
                  onClick={() => void openSkill(skill.id)}
                >
                  Edit skill
                </button>
                <button
                  type="button"
                  className="button danger"
                  onClick={() => {
                    setError(null);
                    setDeleteTarget({ id: skill.id, name: skill.name, revision: skill.revision });
                  }}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editor && (
        <Modal
          wide
          title={editor.id ? `Edit skill “${editor.name}”` : 'New skill'}
          onClose={() => {
            setEditor(null);
            setError(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setEditor(null);
                  setError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={
                  !editor.name.trim() ||
                  !editor.instructions.trim() ||
                  save.isPending
                }
                onClick={() => save.mutate(editor)}
              >
                {save.isPending ? 'Saving…' : 'Save skill'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
          <Field label="Name" hint="Names must be unique in the Skill Library.">
            <input
              value={editor.name}
              onChange={(event) => setEditor({ ...editor, name: event.target.value })}
              autoFocus
            />
          </Field>
          <Field label="Description" hint="Helps owners choose the skill.">
            <input
              value={editor.description}
              onChange={(event) => setEditor({ ...editor, description: event.target.value })}
            />
          </Field>
          <Field
            label="Instructions"
            hint="Injected into every AI agent that selects this skill. Changes apply to workflows and future projects; existing projects keep their snapshot."
          >
            <textarea
              rows={18}
              value={editor.instructions}
              onChange={(event) => setEditor({ ...editor, instructions: event.target.value })}
            />
          </Field>
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title={`Delete “${deleteTarget.name}”?`}
          onClose={() => {
            setDeleteTarget(null);
            setError(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setDeleteTarget(null);
                  setError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(deleteTarget)}
              >
                {remove.isPending ? 'Deleting…' : 'Delete skill'}
              </button>
            </>
          }
        >
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
          <p>
            A skill that is still selected by an agent cannot be deleted. Existing projects keep
            their own skill snapshots.
          </p>
        </Modal>
      )}
    </div>
  );
}
