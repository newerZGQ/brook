import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { errorMessage, fieldErrorOf, isRevisionConflict } from '../api';
import {
  ChoiceGroup,
  ChoiceOption,
  ErrorBanner,
  Field,
  FormSection,
  Loading,
  PageHeader,
} from '../components';
import { BackIcon } from '../icons';
import {
  useBlueprints,
  useCreateTrigger,
  useSchedulePreview,
  useTrigger,
  useTriggers,
  useUpdateTrigger,
  useWorkflows,
} from '../hooks';
import {
  GitHubEventFieldset,
  ScheduleFieldset,
  filtersForSubmit,
  systemTimeZone,
} from '../trigger-form';
import type {
  GithubTriggerConfig,
  ScheduleTriggerConfig,
  TriggerCreateBody,
  TriggerUpdateBody,
} from '../types';

const REPOSITORY_PATTERN = /^[\w.-]+\/[\w.-]+$/;

function defaultSchedule(): ScheduleTriggerConfig {
  return {
    preset: 'daily',
    time: '09:00',
    timezone: systemTimeZone(),
    overlap: 'skip',
    max_runs_per_hour: null,
  };
}

function defaultGithub(): GithubTriggerConfig {
  return {
    repository: '',
    event: 'pull_request',
    action: null,
    filters: [],
    overlap: 'skip',
    max_runs_per_hour: null,
  };
}

function mapServerField(field: string): string {
  const scheduleMatch = /^kind_config\.schedule\.(.+)$/.exec(field);
  if (scheduleMatch) return scheduleMatch[1]!;
  const githubMatch = /^kind_config\.github\.(.+)$/.exec(field);
  if (githubMatch) return githubMatch[1]!;
  if (field === 'target.id') return 'target';
  if (field === 'kind_config') return 'kind_config';
  return field;
}

export type DraftSync = 'idle' | 'prefill' | 'mark-stale';

/**
 * What to do when the server copy of the edited trigger changes (CR-11):
 * prefill on first load or while the draft is untouched, but never overwrite
 * unsaved input — keep the draft and let the user click `Reload` (IA-21).
 */
export function syncDraftOnServerChange(input: {
  triggerKey: string | null;
  prefilledKey: string | null;
  draftDirty: boolean;
  staleKey: string | null;
}): DraftSync {
  if (input.triggerKey === null || input.triggerKey === input.prefilledKey) return 'idle';
  if (!input.draftDirty) return 'prefill';
  return input.staleKey === input.triggerKey ? 'idle' : 'mark-stale';
}

/** `/triggers/new` and `/triggers/:triggerId/edit` (IX-3 / IX-9 / IX-10). */
export function TriggerEditorPage({ mode }: { mode: 'new' | 'edit' }) {
  const { triggerId = '' } = useParams<{ triggerId: string }>();
  const navigate = useNavigate();
  const workflowsQuery = useWorkflows();
  const blueprintsQuery = useBlueprints();
  const triggersQuery = useTriggers();
  const triggerQuery = useTrigger(mode === 'edit' ? triggerId : '');
  const createTrigger = useCreateTrigger();
  const updateTrigger = useUpdateTrigger(triggerId);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [targetType, setTargetType] = useState<'workflow' | 'blueprint'>('workflow');
  const [targetId, setTargetId] = useState('');
  const [kind, setKind] = useState<'schedule' | 'github'>('schedule');
  const [schedule, setSchedule] = useState<ScheduleTriggerConfig>(defaultSchedule);
  const [github, setGithub] = useState<GithubTriggerConfig>(defaultGithub);
  const [revision, setRevision] = useState<number | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [dismissedLoadError, setDismissedLoadError] = useState(false);
  const [prefilledKey, setPrefilledKey] = useState<string | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  const [staleKey, setStaleKey] = useState<string | null>(null);
  const [staleDismissed, setStaleDismissed] = useState(false);
  const [targetInitialized, setTargetInitialized] = useState(false);

  const workflows = workflowsQuery.data ?? [];
  const blueprints = blueprintsQuery.data ?? [];
  const editing = mode === 'edit';
  const trigger = triggerQuery.data;
  const saving = createTrigger.isPending || updateTrigger.isPending;

  // Default the target picker to the built-in workflow (or the first entry).
  if (!editing && !targetInitialized && (workflows.length > 0 || blueprints.length > 0)) {
    setTargetInitialized(true);
    const preferred =
      workflows.find((workflow) => workflow.id === 'requirements-development') ?? workflows[0];
    if (preferred) {
      setTargetType('workflow');
      setTargetId(preferred.id);
    } else if (blueprints[0]) {
      setTargetType('blueprint');
      setTargetId(blueprints[0].id);
    }
  }

  // Prefill from the server value on first load and after an explicit Reload.
  // A newer revision arriving while the draft has unsaved edits never
  // overwrites the form: it shows the conflict banner with a `Reload` action.
  const triggerKey = editing && trigger ? `${trigger.id}:${trigger.revision}` : null;
  const draftSync = syncDraftOnServerChange({ triggerKey, prefilledKey, draftDirty, staleKey });
  if (draftSync === 'prefill' && trigger) {
    setPrefilledKey(triggerKey);
    setStaleKey(null);
    setStaleDismissed(false);
    setConflict(false);
    setName(trigger.name);
    setDescription(trigger.description);
    setTargetType(trigger.target.type);
    setTargetId(trigger.target.id);
    setKind(trigger.kind);
    if (trigger.kind_config.schedule) setSchedule(trigger.kind_config.schedule);
    if (trigger.kind_config.github) setGithub(trigger.kind_config.github);
    setRevision(trigger.revision);
  } else if (draftSync === 'mark-stale') {
    setStaleKey(triggerKey);
    setStaleDismissed(false);
  }
  const staleBanner = staleKey !== null && !staleDismissed;

  const targetsLoading = workflowsQuery.isPending || blueprintsQuery.isPending;
  const targetValid =
    targetType === 'workflow'
      ? workflows.some((workflow) => workflow.id === targetId)
      : blueprints.some((blueprint) => blueprint.id === targetId);
  const targetMissing = editing && !targetsLoading && trigger !== undefined && !targetValid;

  const preview = useSchedulePreview(kind === 'schedule' ? schedule : null);

  const reloadFromServer = () => {
    setConflict(false);
    setStaleKey(null);
    setStaleDismissed(false);
    setDraftDirty(false);
    setSubmitError(null);
    setFieldErrors({});
    void triggerQuery.refetch();
  };

  const markDraftDirty = () => setDraftDirty(true);

  const repositoryValid = REPOSITORY_PATTERN.test(github.repository.trim());
  const canSubmit =
    name.trim() !== '' &&
    targetValid &&
    !(kind === 'github' && !repositoryValid) &&
    !(
      kind === 'schedule' &&
      (preview.data?.never_runs === true || preview.fieldError !== null)
    ) &&
    !saving;

  const validateLocally = (): boolean => {
    const errors: Record<string, string> = {};
    if (name.trim() === '') errors.name = 'Enter a name.';
    if (!targetValid) errors.target = 'The saved target no longer exists. Pick another.';
    if (kind === 'github' && !repositoryValid) {
      errors.repository = 'Enter a repository as owner/repo.';
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const submit = () => {
    if (saving) return;
    if (!validateLocally()) return;
    setSubmitError(null);
    setConflict(false);
    const payload = {
      name: name.trim(),
      description,
      kind,
      kind_config:
        kind === 'schedule'
          ? { schedule }
          : { github: { ...github, filters: filtersForSubmit(github.filters) } },
      target: { type: targetType, id: targetId },
    };
    const onSuccess = (view: { id: string }) => {
      navigate(`/triggers/${view.id}`, {
        state: { flash: editing ? 'Trigger saved.' : 'Trigger created.' },
      });
    };
    const onError = (err: unknown) => {
      if (isRevisionConflict(err)) {
        setConflict(true);
        return;
      }
      const fieldError = fieldErrorOf(err);
      if (fieldError) {
        const field = mapServerField(fieldError.field);
        if (field === 'target') {
          setFieldErrors((current) => ({ ...current, target: fieldError.message }));
          return;
        }
        setFieldErrors((current) => ({ ...current, [field]: fieldError.message }));
        return;
      }
      const status = (err as { status?: number }).status;
      if (status === 409) {
        setFieldErrors((current) => ({
          ...current,
          name: `A trigger named “${name.trim()}” already exists.`,
        }));
        return;
      }
      setSubmitError(errorMessage(err));
    };

    if (editing) {
      updateTrigger.mutate(
        { ...(payload as TriggerUpdateBody), revision: revision ?? 0 },
        { onSuccess, onError },
      );
    } else {
      createTrigger.mutate(payload as TriggerCreateBody, { onSuccess, onError });
    }
  };

  const cancel = () => {
    navigate(editing ? `/triggers/${triggerId}` : '/triggers');
  };

  const loadError = editing && triggerQuery.isError;
  const loadMessage = loadError ? errorMessage(triggerQuery.error) : null;

  return (
    <div className="trigger-page">
      <PageHeader
        breadcrumb={
          <Link
            to={editing ? `/triggers/${triggerId}` : '/triggers'}
            aria-label="Back to triggers"
            title="Back to triggers"
          >
            <BackIcon /> Triggers
          </Link>
        }
        title={editing ? 'Edit trigger' : 'New trigger'}
      />

      {(conflict || staleBanner) && (
        <ErrorBanner
          message="This trigger changed elsewhere. Reload to get the latest version."
          onDismiss={() => {
            setConflict(false);
            setStaleDismissed(true);
          }}
          action={
            <button type="button" className="link-button" onClick={reloadFromServer}>
              Reload
            </button>
          }
        />
      )}
      {submitError && (
        <ErrorBanner message={submitError} onRetry={submit} onDismiss={() => setSubmitError(null)} />
      )}
      {loadMessage && !dismissedLoadError && (
        <ErrorBanner
          message={loadMessage}
          onRetry={() => void triggerQuery.refetch()}
          onDismiss={() => setDismissedLoadError(true)}
        />
      )}

      {editing && triggerQuery.isPending ? (
        <Loading label="Loading trigger…" />
      ) : (
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <FormSection
            title="Trigger details"
            description="How this trigger is named and described in the trigger library."
          >
            <Field
              label="Name"
              hint="Shown in the trigger list and on projects it starts. Names must be unique in the trigger library."
              error={fieldErrors.name}
            >
              <input
                type="text"
                value={name}
                autoFocus={!editing}
                aria-invalid={fieldErrors.name ? true : undefined}
                onChange={(event) => {
                  markDraftDirty();
                  const next = event.target.value;
                  setName(next);
                  if (next.trim() === '' && name !== '') {
                    // Clearing a name you typed is an error; an untouched empty
                    // field stays quiet until the owner edits or submits it.
                    setFieldErrors((current) => ({ ...current, name: 'Enter a name.' }));
                  } else if (fieldErrors.name) {
                    setFieldErrors(({ name: _drop, ...rest }) => rest);
                  }
                }}
              />
            </Field>

            <Field label="Description">
              <textarea
                aria-label="Description"
                rows={2}
                value={description}
                onChange={(event) => {
                  markDraftDirty();
                  setDescription(event.target.value);
                }}
              />
            </Field>
          </FormSection>

          <FormSection
            title="Target"
            description="The target is copied into each project when the trigger fires."
          >
            <ChoiceGroup label="Target type">
              <ChoiceOption
                name="target-type"
                checked={targetType === 'blueprint'}
                disabled={blueprints.length === 0}
                onChange={() => {
                  markDraftDirty();
                  setTargetType('blueprint');
                  setTargetId(blueprints[0]?.id ?? '');
                }}
              >
                Blueprint
              </ChoiceOption>
              <ChoiceOption
                name="target-type"
                checked={targetType === 'workflow'}
                disabled={workflows.length === 0}
                onChange={() => {
                  markDraftDirty();
                  setTargetType('workflow');
                  setTargetId(
                    workflows.find((workflow) => workflow.id === 'requirements-development')?.id ??
                      workflows[0]?.id ??
                      '',
                  );
                }}
              >
                Single workflow
              </ChoiceOption>
            </ChoiceGroup>
            {blueprints.length === 0 && (
              <p className="field-hint">
                No blueprints yet. <Link to="/blueprints">Open blueprints</Link>
              </p>
            )}
            {workflows.length === 0 && (
              <p className="field-hint">
                No workflows yet. <Link to="/workflows">Open workflows</Link>
              </p>
            )}
            {targetType === 'workflow' ? (
              <Field
                label="Workflow"
                error={
                  targetMissing ? 'The saved target no longer exists. Pick another.' : undefined
                }
              >
                <select
                  aria-label="Workflow"
                  value={targetId}
                  onChange={(event) => {
                    markDraftDirty();
                    setTargetId(event.target.value);
                    setFieldErrors(({ target: _drop, ...rest }) => rest);
                  }}
                >
                  {workflows.map((workflow) => (
                    <option key={workflow.id} value={workflow.id}>
                      {workflow.name}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <Field
                label="Blueprint"
                error={
                  targetMissing ? 'The saved target no longer exists. Pick another.' : undefined
                }
              >
                <select
                  aria-label="Blueprint"
                  value={targetId}
                  onChange={(event) => {
                    markDraftDirty();
                    setTargetId(event.target.value);
                    setFieldErrors(({ target: _drop, ...rest }) => rest);
                  }}
                >
                  {blueprints.map((blueprint) => (
                    <option key={blueprint.id} value={blueprint.id}>
                      {blueprint.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <p className="field-hint">
              Changes apply to future runs only. Projects already created keep their own copy.
            </p>
          </FormSection>

          <FormSection
            title="When it runs"
            description="Pick how runs start, then fill in the settings for that trigger type."
          >
            <ChoiceGroup label="Trigger type" hint="Only the selected trigger type is saved.">
              <ChoiceOption
                name="trigger-kind"
                checked={kind === 'schedule'}
                onChange={() => {
                  markDraftDirty();
                  setKind('schedule');
                }}
              >
                Schedule
              </ChoiceOption>
              <ChoiceOption
                name="trigger-kind"
                checked={kind === 'github'}
                onChange={() => {
                  markDraftDirty();
                  setKind('github');
                }}
              >
                GitHub event
              </ChoiceOption>
            </ChoiceGroup>

            {kind === 'schedule' ? (
              <ScheduleFieldset
                value={schedule}
                onChange={(next) => {
                  markDraftDirty();
                  setSchedule(next);
                }}
                preview={preview}
                fieldErrors={fieldErrors}
              />
            ) : (
              <GitHubEventFieldset
                value={github}
                onChange={(next) => {
                  markDraftDirty();
                  setGithub(next);
                }}
                fieldErrors={fieldErrors}
                receivesEvents={
                  editing
                    ? trigger?.receives_events ?? null
                    : triggersQuery.data?.meta.receives_events ?? null
                }
              />
            )}
            {fieldErrors.kind_config && <p className="field-error">{fieldErrors.kind_config}</p>}
          </FormSection>

          <div className="banner info">
            <span>Triggered projects still wait for your approvals.</span>
          </div>

          <div className="button-row" role="group" aria-label="Trigger actions">
            <button type="button" className="button ghost" onClick={cancel} disabled={saving}>
              Cancel
            </button>
            <button
              type="submit"
              className="button primary"
              disabled={!canSubmit}
              aria-busy={saving ? true : undefined}
            >
              {saving ? 'Saving…' : editing ? 'Save trigger' : 'Create trigger'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
