import { useId, useState } from 'react';
import {
  nextVariantName,
  type ValidationResult,
  type WorkflowVariantDiff,
  type WorkflowVariantSummary,
} from '@brook/contracts';
import { errorMessage } from './api';
import { ErrorBanner, Modal } from './components';
import { useConversationVariants, useSaveVariantAsWorkflow, useWorkflows } from './hooks';

/** Text of the temporary-variant badge (English UI copy, same style as `Workflow:`). */
export function variantBadgeText(
  base: { name: string; revision: number },
  outdated?: boolean,
  currentRevision?: number | null,
): string {
  const baseText = `Temporary variant (based on ${base.name} r${base.revision})`;
  return outdated ? `${baseText} · base updated to r${currentRevision ?? '?'}` : baseText;
}

export function VariantBadge({
  base,
  outdated,
  currentRevision,
}: {
  base: { name: string; revision: number };
  outdated?: boolean;
  currentRevision?: number | null;
}) {
  return (
    <span className="badge variant-badge">
      {variantBadgeText(base, outdated, currentRevision)}
    </span>
  );
}

const DELETED_REASON = 'Variant definition was in a deleted conversation';
const GATE_WARNING_EXPLANATION = 'This variant changes gate / pass / loop semantics';

/**
 * Request body of `POST …/save-as-workflow`. The prefilled name is only sent
 * when the workflow library list was available (so the prefill really is the
 * server's `nextVariantName` default) or when the operator edited it; otherwise
 * `name` is omitted and the server picks the default name, avoiding a 400 from
 * a client-side guess that could collide (CR-19).
 */
export function variantSavePayload(
  variantId: string,
  name: string,
  options: { nameEdited: boolean; workflowsLoaded: boolean },
): { variantId: string; name?: string } {
  const trimmed = name.trim();
  if (trimmed && (options.nameEdited || options.workflowsLoaded)) {
    return { variantId, name: trimmed };
  }
  return { variantId };
}

function fieldSummary(items: Array<{ agent_id: string; fields: string[] }>): string {
  return items.map((item) => `${item.agent_id} (${item.fields.join(', ')})`).join('; ');
}

/**
 * Expanded structured rows of the difference (the collapsible body of
 * `VariantDiffPanel`). Exported so the rows can be rendered and asserted
 * without a DOM (the panel itself defaults to collapsed).
 */
export function VariantDiffDetails({
  diff,
  validation,
}: {
  diff: WorkflowVariantDiff;
  validation: ValidationResult;
}) {
  return (
    <ul className="variant-diff-list small">
      <li>Added agents: {diff.added_agents.length > 0 ? diff.added_agents.join(', ') : 'none'}</li>
      <li>Removed agents: {diff.removed_agents.length > 0 ? diff.removed_agents.join(', ') : 'none'}</li>
      <li>
        Added edges:{' '}
        {diff.added_edges.length > 0
          ? diff.added_edges.map((edge) => `${edge.from} → ${edge.to}`).join(', ')
          : 'none'}
      </li>
      <li>
        Removed edges:{' '}
        {diff.removed_edges.length > 0
          ? diff.removed_edges.map((edge) => `${edge.from} → ${edge.to}`).join(', ')
          : 'none'}
      </li>
      <li>
        Changed agents:{' '}
        {diff.changed_agents.length > 0 ? fieldSummary(diff.changed_agents) : 'none'}
      </li>
      {diff.added_agents_overrides.length > 0 && (
        <li>Added agent overrides: {fieldSummary(diff.added_agents_overrides)}</li>
      )}
      <li>
        Coordinator fields:{' '}
        {diff.coordinator_fields.length > 0 ? diff.coordinator_fields.join(', ') : 'none'}
      </li>
      <li>Loop fields: {diff.loop_fields.length > 0 ? diff.loop_fields.join(', ') : 'none'}</li>
      <li>Worker changed: {diff.worker_changed ? 'yes' : 'no'}</li>
      <li>
        Validation: {validation.valid ? 'valid' : 'invalid'} · {validation.errors.length} error(s) ·{' '}
        {validation.warnings.length} warning(s)
      </li>
    </ul>
  );
}

/** Collapsible structured difference between the base workflow and the variant. */
export function VariantDiffPanel({
  diff,
  validation,
  gateAffected,
}: {
  diff: WorkflowVariantDiff;
  validation: ValidationResult;
  gateAffected: boolean;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <div className="variant-diff card">
      <div className="variant-diff-head">
        <div>
          <div className="variant-diff-title">Difference from base</div>
          <div className="muted small">{diff.summary}</div>
        </div>
        {gateAffected && (
          <span
            className="badge variant-gate-warning"
            title={GATE_WARNING_EXPLANATION}
            aria-label={`Gate / pass changed — ${GATE_WARNING_EXPLANATION}`}
          >
            Gate / pass changed
          </span>
        )}
        <button
          type="button"
          className="button small"
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Hide details' : 'Show details'}
        </button>
      </div>
      <div id={detailsId}>
        {open && <VariantDiffDetails diff={diff} validation={validation} />}
      </div>
    </div>
  );
}

function SaveVariantControl({
  conversationId,
  variant,
  baseRef,
}: {
  conversationId: string;
  variant: Pick<WorkflowVariantSummary, 'id' | 'status' | 'saved_workflow'>;
  baseRef: { name: string; revision: number };
}) {
  const save = useSaveVariantAsWorkflow(conversationId);
  const workflows = useWorkflows();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(`${baseRef.name} (variant)`);
  const [nameEdited, setNameEdited] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const closeModal = () => {
    setOpen(false);
    setSaveError(null);
  };

  if (variant.status === 'saved' && variant.saved_workflow) {
    return (
      <button type="button" className="button small" disabled>
        {`Saved as ${variant.saved_workflow.name} r${variant.saved_workflow.revision}`}
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        className="button small primary"
        // Wait for the workflow library list before opening the confirm modal:
        // the prefilled name is `nextVariantName(base, 库中工作流名)` and must
        // not be a guess that can collide with an existing library workflow
        // (CR-19).
        disabled={save.isPending || workflows.isPending}
        onClick={() => {
          setSaveError(null);
          setNameEdited(false);
          // Prefill the same default name the server would pick, avoiding a
          // collision with an existing library workflow (e.g. saving the same
          // base a second time -> `X (variant 2)`).
          setName(
            nextVariantName(
              baseRef.name,
              (workflows.data ?? []).map((workflow) => workflow.name),
            ),
          );
          setOpen(true);
        }}
      >
        {save.isPending ? 'Saving…' : 'Save as new workflow'}
      </button>
      {open && (
        <Modal
          title="Save as new workflow"
          onClose={closeModal}
          footer={
            <>
              <button type="button" className="button" onClick={closeModal}>
                Cancel
              </button>
              <button
                type="button"
                className="button primary"
                disabled={save.isPending}
                onClick={() => {
                  save.mutate(
                    variantSavePayload(variant.id, name, {
                      nameEdited,
                      workflowsLoaded: workflows.data !== undefined,
                    }),
                    {
                      onSuccess: () => {
                        setOpen(false);
                        setSaveError(null);
                      },
                      onError: (err) => setSaveError(errorMessage(err)),
                    },
                  );
                }}
              >
                {save.isPending ? 'Saving…' : 'Save'}
              </button>
            </>
          }
        >
          <p className="small">
            {`Will create a new workflow r1. ${baseRef.name} r${baseRef.revision} stays unchanged.`}
          </p>
          <label className="small">
            Workflow name
            <input
              type="text"
              value={name}
              aria-label="New workflow name"
              onChange={(event) => {
                setName(event.target.value);
                setNameEdited(true);
              }}
            />
          </label>
          <ErrorBanner message={saveError} />
        </Modal>
      )}
    </>
  );
}

/**
 * "Save as new workflow" button for a project page. Reads the conversation's
 * variants: draft -> button + confirm modal; saved -> disabled "Saved as …";
 * conversation deleted / variant discarded -> disabled with the reason.
 */
export function SaveVariantButton({
  conversationId,
  variantId,
  baseRef,
}: {
  conversationId: string;
  variantId: string;
  baseRef: { name: string; revision: number };
}) {
  const query = useConversationVariants(conversationId);
  if (query.isLoading) {
    return (
      <button type="button" className="button small" disabled>
        Save as new workflow
      </button>
    );
  }
  const variant =
    query.isError ? undefined : query.data?.variants.find((item) => item.id === variantId);
  if (!variant) {
    return (
      <span title={DELETED_REASON}>
        <button
          type="button"
          className="button small"
          disabled
          title={DELETED_REASON}
          aria-label={`Save as new workflow — ${DELETED_REASON}`}
        >
          Save as new workflow
        </button>
        <span className="muted small" style={{ marginLeft: 8 }}>
          {DELETED_REASON}
        </span>
      </span>
    );
  }
  return <SaveVariantControl conversationId={conversationId} variant={variant} baseRef={baseRef} />;
}

/** Conversation panel section: one card per variant of this conversation. */
export function VariantSection({ conversationId }: { conversationId: string }) {
  const query = useConversationVariants(conversationId);
  const variants = query.data?.variants ?? [];
  if (variants.length === 0) return null;
  return (
    <div className="variant-card-list">
      {variants.map((variant) => (
        <div key={variant.id} className="variant-card card">
          <div className="variant-card-head">
            <VariantBadge base={variant.base} />
            {variant.gate_affected && (
              <span
                className="badge variant-gate-warning"
                title={GATE_WARNING_EXPLANATION}
                aria-label={`Gate / pass changed — ${GATE_WARNING_EXPLANATION}`}
              >
                Gate / pass changed
              </span>
            )}
          </div>
          <div className="small">{variant.summary}</div>
          <div className="variant-card-actions">
            <SaveVariantControl
              conversationId={conversationId}
              variant={variant}
              baseRef={{ name: variant.base.name, revision: variant.base.revision }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
