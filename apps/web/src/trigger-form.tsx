import { useMemo } from 'react';
import type { GithubTriggerConfig, ScheduleTriggerConfig } from './types';
import type { SchedulePreviewState } from './hooks';
import { Field } from './components';
import { CloseIcon, PlusIcon } from './icons';
import {
  OVERLAP_LABELS,
  SCHEDULE_PRESET_LABELS,
  WEEKDAY_OPTIONS,
  filterFieldLabel,
  filterOperatorLabel,
  formatNextRun,
  githubEventLabel,
} from './trigger-format';
import { GITHUB_EVENT_ACTIONS, GITHUB_EVENT_LABELS } from './trigger-format';

export function systemTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function timeZoneOptions(systemZone: string): string[] {
  let zones: string[];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  const set = new Set<string>([systemZone, 'UTC', ...zones]);
  return [...set];
}

export interface ScheduleFieldsetProps {
  value: ScheduleTriggerConfig;
  onChange: (next: ScheduleTriggerConfig) => void;
  preview: SchedulePreviewState;
  fieldErrors: Record<string, string>;
}

/** `Schedule` configuration block (IX-9) with the server-computed `Next run` preview. */
export function ScheduleFieldset({ value, onChange, preview, fieldErrors }: ScheduleFieldsetProps) {
  const systemZone = systemTimeZone();
  const zones = useMemo(() => timeZoneOptions(systemZone), [systemZone]);
  const update = (patch: Partial<ScheduleTriggerConfig>) => onChange({ ...value, ...patch });

  const neverRuns = preview.data?.never_runs === true;
  const previewField = preview.fieldError?.field ?? '';
  const localErrors = { ...fieldErrors };

  let nextRunText: string;
  if (preview.fieldError) {
    nextRunText = 'Next run: —';
    if (previewField.endsWith('.cron')) localErrors.cron = preview.fieldError.message;
    else if (previewField.endsWith('.time')) localErrors.time = preview.fieldError.message;
    else if (previewField.endsWith('.minute')) localErrors.minute = preview.fieldError.message;
    else if (previewField.endsWith('.weekday')) localErrors.weekday = preview.fieldError.message;
    else if (previewField.endsWith('.timezone')) localErrors.timezone = preview.fieldError.message;
  } else if (neverRuns) {
    nextRunText = 'Next run: no upcoming run';
    localErrors.cron = 'This expression never runs.';
  } else if (preview.unavailable) {
    nextRunText = 'Next run is shown after you save.';
  } else if (preview.data?.next_fire_at) {
    nextRunText = `Next run: ${formatNextRun({
      kind: 'schedule',
      enabled: true,
      nextFireAt: preview.data.next_fire_at,
      timezone: value.timezone,
    })}`;
  } else {
    nextRunText = 'Next run: —';
  }

  return (
    <div className="trigger-fieldset">
      <Field label="Frequency">
        <select
          value={value.preset}
          onChange={(event) =>
            update({ preset: event.target.value as ScheduleTriggerConfig['preset'] })
          }
        >
          {Object.entries(SCHEDULE_PRESET_LABELS).map(([preset, label]) => (
            <option key={preset} value={preset}>
              {label}
            </option>
          ))}
        </select>
      </Field>

      {value.preset === 'hourly' && (
        <>
          <Field label="At minute">
            <select
              aria-label="At minute"
              value={value.minute ?? 0}
              onChange={(event) => update({ minute: Number(event.target.value) })}
            >
              {Array.from({ length: 60 }, (_, minute) => (
                <option key={minute} value={minute}>
                  {minute}
                </option>
              ))}
            </select>
          </Field>
          {localErrors.minute && <p className="field-error">{localErrors.minute}</p>}
        </>
      )}

      {value.preset === 'weekly' && (
        <Field label="Day of week">
          <select
            aria-label="Day of week"
            value={value.weekday ?? 1}
            onChange={(event) => update({ weekday: Number(event.target.value) })}
          >
            {WEEKDAY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
      )}

      {(value.preset === 'daily' || value.preset === 'weekly') && (
        <>
          <Field label="At time">
            <input
              type="time"
              aria-label="At time"
              value={value.time ?? ''}
              onChange={(event) => update({ time: event.target.value })}
            />
          </Field>
          {localErrors.time && <p className="field-error">{localErrors.time}</p>}
        </>
      )}

      {value.preset === 'weekly' && localErrors.weekday && (
        <p className="field-error">{localErrors.weekday}</p>
      )}

      {value.preset === 'custom' && (
        <>
          <Field label="Cron expression" hint="Five fields: minute hour day-of-month month day-of-week.">
            <input
              type="text"
              aria-label="Cron expression"
              placeholder="0 9 * * 1-5"
              spellCheck={false}
              autoCapitalize="off"
              value={value.cron ?? ''}
              onChange={(event) => update({ cron: event.target.value })}
            />
          </Field>
          {localErrors.cron && <p className="field-error">{localErrors.cron}</p>}
        </>
      )}

      <Field label="Time zone" hint="Schedules use this time zone, including daylight saving changes.">
        <select
          aria-label="Time zone"
          value={value.timezone}
          onChange={(event) => update({ timezone: event.target.value })}
        >
          <option value={systemZone}>{`System time zone (${systemZone})`}</option>
          {zones
            .filter((zone) => zone !== systemZone)
            .map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
        </select>
      </Field>
      {localErrors.timezone && <p className="field-error">{localErrors.timezone}</p>}

      <p className="next-run-preview" role="status" aria-live="polite">
        {nextRunText}
      </p>

      <details className="advanced-scheduling">
        <summary>Advanced scheduling</summary>
        <Field
          label="If a run is still active"
          hint={
            value.overlap === 'parallel'
              ? 'Parallel runs create separate projects.'
              : "Skipped runs are recorded in the trigger's activity."
          }
        >
          <select
            aria-label="If a run is still active"
            value={value.overlap}
            onChange={(event) =>
              update({ overlap: event.target.value as ScheduleTriggerConfig['overlap'] })
            }
          >
            {Object.entries(OVERLAP_LABELS).map(([overlap, label]) => (
              <option key={overlap} value={overlap}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Max runs per hour" hint="Leave empty for no limit.">
          <input
            type="number"
            aria-label="Max runs per hour"
            min={1}
            value={value.max_runs_per_hour ?? ''}
            onChange={(event) =>
              update({
                max_runs_per_hour:
                  event.target.value === '' ? null : Number(event.target.value),
              })
            }
          />
        </Field>
      </details>

      <div className="banner info">
        <span>Triggered projects still wait for your approvals.</span>
      </div>
    </div>
  );
}

const FILTER_FIELDS = [
  'author',
  'title',
  'body',
  'base_branch',
  'head_branch',
  'labels',
  'is_draft',
  'is_merged',
] as const;

const FILTER_OPERATORS = [
  'equals',
  'contains',
  'starts_with',
  'one_of',
  'not_one_of',
  'matches_regex',
] as const;

type FilterRow = GithubTriggerConfig['filters'][number];
type FilterField = FilterRow['field'];

/** `Is draft` / `Is merged` take `'true'` / `'false'`, never free text (IA-44). */
export function isBooleanFilterField(field: FilterField): boolean {
  return field === 'is_draft' || field === 'is_merged';
}

/**
 * The value a row keeps when its `Field` changes, so the `Value` control and
 * the submitted value never disagree (CR-2): boolean fields land on
 * `'true'` / `'false'`, text fields drop a leftover boolean value.
 */
export function valueAfterFieldChange(field: FilterField, value: string): string {
  if (isBooleanFilterField(field)) return value === 'true' ? 'true' : 'false';
  return value === 'true' || value === 'false' ? '' : value;
}

export function changeFilterField(row: FilterRow, field: FilterField): FilterRow {
  return { ...row, field, value: valueAfterFieldChange(field, row.value) };
}

/** A row as submitted: a boolean field always carries `'true'` or `'false'`. */
export function filterRowForSubmit(row: FilterRow): FilterRow {
  if (!isBooleanFilterField(row.field)) return row;
  return { ...row, value: row.value === 'true' ? 'true' : 'false' };
}

export function filtersForSubmit(filters: FilterRow[]): FilterRow[] {
  return filters.map(filterRowForSubmit);
}

/** A freshly added row: a text field starts empty, matching its input. */
export function newFilterRow(): FilterRow {
  return { field: 'title', operator: 'equals', value: '' };
}

const NO_MATCH_COPY: Record<GithubTriggerConfig['event'], string> = {
  pull_request: 'Every pull request matches.',
  issues: 'Every issue matches.',
  release: 'Every release matches.',
};

/** Empty-list hint, varied by the selected Event (IA-41). */
export function noFiltersCopy(event: GithubTriggerConfig['event']): string {
  return `No filters. ${NO_MATCH_COPY[event] ?? NO_MATCH_COPY.pull_request}`;
}

export interface FiltersEditorProps {
  filters: GithubTriggerConfig['filters'];
  event: GithubTriggerConfig['event'];
  onChange: (filters: GithubTriggerConfig['filters']) => void;
  fieldErrors: Record<string, string>;
}

/**
 * Repeatable filter rows. Removed rows are only draft state, so the control is
 * a close icon (never the object-delete trash can).
 */
export function FiltersEditor({ filters, event: selectedEvent, onChange, fieldErrors }: FiltersEditorProps) {
  const updateRow = (index: number, patch: Partial<FilterRow>) => {
    onChange(
      filters.map((filter, at) => {
        if (at !== index) return filter;
        if (patch.field !== undefined && patch.field !== filter.field) {
          return changeFilterField({ ...filter, ...patch }, patch.field);
        }
        return { ...filter, ...patch };
      }),
    );
  };
  const removeRow = (index: number) => {
    onChange(filters.filter((_, at) => at !== index));
  };
  const addRow = () => {
    onChange([...filters, newFilterRow()]);
  };

  return (
    <fieldset className="filters-fieldset">
      <legend>Filters</legend>
      <p className="field-hint">All filters must match.</p>
      {filters.length === 0 && <p className="muted small">{noFiltersCopy(selectedEvent)}</p>}
      {filters.map((filter, index) => {
        const position = index + 1;
        const booleanField = isBooleanFilterField(filter.field);
        return (
          <div className="filter-row" key={index}>
            <div className="filter-row-controls">
              <select
                aria-label={`Filter ${position} field`}
                value={filter.field}
                onChange={(event) =>
                  updateRow(index, {
                    field: event.target.value as FilterField,
                  })
                }
              >
                {FILTER_FIELDS.map((field) => (
                  <option key={field} value={field}>
                    {filterFieldLabel(field)}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Filter ${position} operator`}
                value={filter.operator}
                onChange={(event) =>
                  updateRow(index, {
                    operator: event.target.value as (typeof FILTER_OPERATORS)[number],
                  })
                }
              >
                {FILTER_OPERATORS.map((operator) => (
                  <option key={operator} value={operator}>
                    {filterOperatorLabel(operator)}
                  </option>
                ))}
              </select>
              {booleanField ? (
                <select
                  aria-label={`Filter ${position} value`}
                  value={filter.value === 'true' ? 'true' : 'false'}
                  onChange={(event) => updateRow(index, { value: event.target.value })}
                >
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              ) : (
                <input
                  type="text"
                  aria-label={`Filter ${position} value`}
                  value={filter.value}
                  onChange={(event) => updateRow(index, { value: event.target.value })}
                />
              )}
              <button
                type="button"
                className="icon-button"
                aria-label="Remove filter"
                title="Remove filter"
                onClick={() => removeRow(index)}
              >
                <CloseIcon />
              </button>
            </div>
            {filter.operator === 'matches_regex' && (
              <p className="field-hint">
                matches regex matches the whole value. Use .*text.* to match anywhere.
              </p>
            )}
            {fieldErrors[`filters[${index}].value`] && (
              <p className="field-error">{fieldErrors[`filters[${index}].value`]}</p>
            )}
          </div>
        );
      })}
      <button type="button" className="button ghost small" onClick={addRow}>
        <PlusIcon />
        Add filter
      </button>
    </fieldset>
  );
}

export interface GitHubEventFieldsetProps {
  value: GithubTriggerConfig;
  onChange: (next: GithubTriggerConfig) => void;
  fieldErrors: Record<string, string>;
  receivesEvents: boolean | null;
}

/** `GitHub event` configuration block (IX-10). */
export function GitHubEventFieldset({
  value,
  onChange,
  fieldErrors,
  receivesEvents,
}: GitHubEventFieldsetProps) {
  const update = (patch: Partial<GithubTriggerConfig>) => onChange({ ...value, ...patch });
  const actions = GITHUB_EVENT_ACTIONS[value.event] ?? [];

  return (
    <div className="trigger-fieldset">
      {receivesEvents === false && (
        <div className="banner warning">
          <span>
            GitHub events are not connected. Trigger cannot receive events until this is fixed.
          </span>
        </div>
      )}

      <Field label="Repository" hint="The repository the event must come from.">
        <input
          type="text"
          aria-label="Repository"
          placeholder="owner/repo"
          value={value.repository}
          onChange={(event) => update({ repository: event.target.value })}
        />
      </Field>
      {fieldErrors.repository && <p className="field-error">{fieldErrors.repository}</p>}

      <Field label="Event">
        <select
          aria-label="Event"
          value={value.event}
          onChange={(event) => {
            const nextEvent = event.target.value as GithubTriggerConfig['event'];
            const nextActions = GITHUB_EVENT_ACTIONS[nextEvent] ?? [];
            update({
              event: nextEvent,
              action: value.action && nextActions.includes(value.action) ? value.action : null,
            });
          }}
        >
          {Object.entries(GITHUB_EVENT_LABELS).map(([event, label]) => (
            <option key={event} value={event}>
              {label}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Action">
        <select
          aria-label="Action"
          value={value.action ?? ''}
          onChange={(event) => update({ action: event.target.value === '' ? null : event.target.value })}
        >
          <option value="">Any action</option>
          {actions.map((action) => (
            <option key={action} value={action}>
              {action}
            </option>
          ))}
        </select>
      </Field>

      <FiltersEditor
        filters={value.filters}
        event={value.event}
        onChange={(filters) => update({ filters })}
        fieldErrors={fieldErrors}
      />

      <div className="banner info">
        <span>Event content is passed to the workflow as untrusted input.</span>
      </div>
      <p className="muted small">{`Event: ${githubEventLabel(value.event)}`}</p>
    </div>
  );
}
