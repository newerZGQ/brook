import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it } from 'vitest';
import { TriggerEditorPage, syncDraftOnServerChange } from '../src/pages/TriggerEditorPage';
import { Field } from '../src/components';
import {
  GitHubEventFieldset,
  ScheduleFieldset,
  changeFilterField,
  filtersForSubmit,
  isBooleanFilterField,
  newFilterRow,
  noFiltersCopy,
  systemTimeZone,
  valueAfterFieldChange,
} from '../src/trigger-form';
import type {
  GithubTriggerConfig,
  ScheduleTriggerConfig,
  TriggerDetailView,
} from '../src/types';

const TRIGGER_ID = 'daily-review';

function scheduleConfig(overrides: Partial<ScheduleTriggerConfig> = {}): ScheduleTriggerConfig {
  return {
    preset: 'daily',
    time: '09:00',
    timezone: systemTimeZone(),
    overlap: 'skip',
    max_runs_per_hour: null,
    ...overrides,
  };
}

function githubConfig(overrides: Partial<GithubTriggerConfig> = {}): GithubTriggerConfig {
  return {
    repository: '',
    event: 'pull_request',
    action: null,
    filters: [],
    overlap: 'skip',
    max_runs_per_hour: null,
    ...overrides,
  };
}

const workflow = { id: 'requirements-development', name: 'Payments PRD', description: '' };
const blueprint = { id: 'q1-release', name: 'Q1 release', description: '' };

function renderEditor(options: {
  mode?: 'new' | 'edit';
  workflows?: unknown[];
  blueprints?: unknown[];
  trigger?: TriggerDetailView;
} = {}): string {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryOnMount: false, gcTime: Infinity, staleTime: Infinity },
    },
  });
  client.setQueryData(['workflows'], options.workflows ?? [workflow]);
  client.setQueryData(['blueprints'], options.blueprints ?? [blueprint]);
  client.setQueryData(['triggers'], { triggers: [], meta: { receives_events: false } });
  if (options.trigger) client.setQueryData(['trigger', TRIGGER_ID], options.trigger);
  const mode = options.mode ?? 'new';
  const location = mode === 'edit' ? `/triggers/${TRIGGER_ID}/edit` : '/triggers/new';
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <StaticRouter location={location}>
        <Routes>
          <Route path="/triggers/new" element={<TriggerEditorPage mode="new" />} />
          <Route path="/triggers/:triggerId/edit" element={<TriggerEditorPage mode="edit" />} />
        </Routes>
      </StaticRouter>
    </QueryClientProvider>,
  );
}

describe('TriggerEditorPage (new)', () => {
  it('renders the fields in focus order with the documented defaults', () => {
    const html = renderEditor();
    expect(html).toContain('<h1>New trigger</h1>');
    const order = ['Name', 'Description', 'Target', 'Trigger type'].map((label) =>
      html.indexOf(`>${label}<`),
    );
    expect(order.every((index) => index > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    for (const preset of [
      ['hourly', 'Every hour'],
      ['daily', 'Every day'],
      ['weekly', 'Every week'],
      ['custom', 'Custom cron'],
    ]) {
      expect(html).toContain(`value="${preset[0]}"`);
      expect(html).toContain(`>${preset[1]}</option>`);
    }
    expect(html).toContain('value="09:00"');
    expect(html).toContain(`System time zone (${systemTimeZone()})`);
    expect(html).toContain('Schedules use this time zone, including daylight saving changes.');
    expect(html).toContain('Only the selected trigger type is saved.');
    expect(html).toContain('Triggered projects still wait for your approvals.');
    expect(html).toContain('Changes apply to future runs only. Projects already created keep their own copy.');
    expect(html).toContain('Create trigger');
    // A new trigger has no name yet, so the primary action starts disabled.
    expect(html).toMatch(/<button type="submit" class="button primary" disabled/);
    expect(html).toContain('Cancel');
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it('disables a target type whose library is empty and explains why', () => {
    const html = renderEditor({ blueprints: [] });
    expect(html).toContain('No blueprints yet.');
    expect(html).toContain('href="/blueprints"');
    expect(html).toMatch(/name="target-type"[^>]*disabled/);
  });

  it('renders the GitHub event fieldset with no webhook URL', () => {
    const html = renderToStaticMarkup(
      <GitHubEventFieldset
        value={githubConfig()}
        onChange={() => undefined}
        fieldErrors={{}}
        receivesEvents={false}
      />,
    );
    expect(html).toContain('GitHub events are not connected. Trigger cannot receive events until this is fixed.');
    expect(html).toContain('Repository');
    expect(html).toContain('Event');
    expect(html).toContain('Action');
    expect(html).toContain('Filters');
    expect(html).toContain('All filters must match.');
    expect(html).toContain('No filters. Every pull request matches.');
    expect(html).toContain('Event content is passed to the workflow as untrusted input.');
    expect(html).toContain('Any action');
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
  });

  it('varies the empty-filters hint by Event (IA-41)', () => {
    const cases = [
      ['pull_request', 'No filters. Every pull request matches.'],
      ['issues', 'No filters. Every issue matches.'],
      ['release', 'No filters. Every release matches.'],
    ] as const;
    for (const [event, copy] of cases) {
      const html = renderToStaticMarkup(
        <GitHubEventFieldset
          value={githubConfig({ event })}
          onChange={() => undefined}
          fieldErrors={{}}
          receivesEvents
        />,
      );
      expect(html, event).toContain(`<p class="muted small">${copy}</p>`);
      expect(noFiltersCopy(event), event).toBe(copy);
    }
  });
});

describe('filter row value normalisation', () => {
  it('gives a switched row a value the control can actually show (CR-2)', () => {
    const row = newFilterRow();
    expect(row).toEqual({ field: 'title', operator: 'equals', value: '' });

    // addRow → switch to Is draft: the select shows `false`, so the state says `false`.
    const draft = changeFilterField(row, 'is_draft');
    expect(draft).toEqual({ field: 'is_draft', operator: 'equals', value: 'false' });
    expect(['true', 'false']).toContain(draft.value);

    // `true` survives a switch between the two boolean fields.
    expect(changeFilterField({ ...draft, value: 'true' }, 'is_merged').value).toBe('true');
    // Switching back to a text field drops the boolean value.
    expect(changeFilterField(draft, 'title')).toMatchObject({ field: 'title', value: '' });
    // Text the user typed is kept when moving between text fields.
    expect(changeFilterField({ field: 'title', operator: 'equals', value: 'main' }, 'body').value).toBe(
      'main',
    );
    expect(valueAfterFieldChange('is_draft', '')).toBe('false');
    expect(valueAfterFieldChange('is_draft', 'true')).toBe('true');
    expect(valueAfterFieldChange('labels', 'true')).toBe('');
    expect(isBooleanFilterField('is_draft')).toBe(true);
    expect(isBooleanFilterField('title')).toBe(false);
  });

  it('submits booleans as true/false and the select renders the same value', () => {
    const rows = [
      changeFilterField(newFilterRow(), 'is_draft'),
      { field: 'is_merged' as const, operator: 'equals' as const, value: '' },
    ];
    const submitted = filtersForSubmit(rows);
    expect(submitted.map((row) => row.value)).toEqual(['false', 'false']);
    for (const row of submitted) {
      expect(['true', 'false']).toContain(row.value);
    }
    // Text rows are never rewritten, even when they happen to read `true`.
    expect(filtersForSubmit([{ field: 'title', operator: 'equals', value: 'true' }])[0]?.value).toBe(
      'true',
    );

    const html = renderToStaticMarkup(
      <GitHubEventFieldset
        value={githubConfig({ repository: 'acme/payments', filters: submitted })}
        onChange={() => undefined}
        fieldErrors={{}}
        receivesEvents
      />,
    );
    expect(html).toContain('<option value="false" selected="">false</option>');
  });
});

describe('draft protection on server change', () => {
  it('prefills first load and Reload, never an unsaved draft (CR-11)', () => {
    expect(
      syncDraftOnServerChange({
        triggerKey: null,
        prefilledKey: null,
        draftDirty: false,
        staleKey: null,
      }),
    ).toBe('idle');
    expect(
      syncDraftOnServerChange({
        triggerKey: 't:1',
        prefilledKey: null,
        draftDirty: false,
        staleKey: null,
      }),
    ).toBe('prefill');
    expect(
      syncDraftOnServerChange({
        triggerKey: 't:1',
        prefilledKey: 't:1',
        draftDirty: true,
        staleKey: null,
      }),
    ).toBe('idle');
    // Another writer bumps the revision while the draft has edits: keep the draft.
    expect(
      syncDraftOnServerChange({
        triggerKey: 't:2',
        prefilledKey: 't:1',
        draftDirty: true,
        staleKey: null,
      }),
    ).toBe('mark-stale');
    // The same revision is flagged once, not on every render.
    expect(
      syncDraftOnServerChange({
        triggerKey: 't:2',
        prefilledKey: 't:1',
        draftDirty: true,
        staleKey: 't:2',
      }),
    ).toBe('idle');
    // Reload clears the draft flag, then the newer revision is prefilled.
    expect(
      syncDraftOnServerChange({
        triggerKey: 't:2',
        prefilledKey: 't:1',
        draftDirty: false,
        staleKey: null,
      }),
    ).toBe('prefill');
  });
});

describe('FiltersEditor through GitHubEventFieldset', () => {
  it('renders one labelled row per filter with the remove control and regex hint', () => {
    const html = renderToStaticMarkup(
      <GitHubEventFieldset
        value={githubConfig({
          repository: 'acme/payments',
          filters: [
            { field: 'base_branch', operator: 'equals', value: 'main' },
            { field: 'title', operator: 'matches_regex', value: '.*refund.*' },
            { field: 'is_draft', operator: 'equals', value: 'false' },
          ],
        })}
        onChange={() => undefined}
        fieldErrors={{}}
        receivesEvents
      />,
    );
    expect(html).toContain('aria-label="Filter 1 field"');
    expect(html).toContain('aria-label="Filter 2 operator"');
    expect(html).toContain('aria-label="Filter 3 value"');
    expect(html).toContain('aria-label="Remove filter"');
    expect(html).toContain('title="Remove filter"');
    expect(html).toContain(
      'matches regex matches the whole value. Use .*text.* to match anywhere.',
    );
    // Is draft / Is merged render a true/false select instead of free text.
    expect(html).toContain('value="true"');
    expect(html).toContain('value="false"');
    expect(html).toContain('>true</option>');
    expect(html).toContain('>false</option>');
    expect(html).toContain('Add filter');
    expect(html).not.toContain('GitHub events are not connected.');
  });
});

describe('ScheduleFieldset preview states', () => {
  const base = scheduleConfig();

  it('shows the absolute, relative and zone preview when the server answered', () => {
    const html = renderToStaticMarkup(
      <ScheduleFieldset
        value={base}
        onChange={() => undefined}
        preview={{
          data: {
            next_fire_at: '2030-01-03T01:00:00.000Z',
            never_runs: false,
            schedule_cron: '0 9 * * *',
            summary: 'Every day at 09:00 (Asia/Shanghai)',
          },
          isFetching: false,
          unavailable: false,
          fieldError: null,
        }}
        fieldErrors={{}}
      />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Next run: ');
    expect(html).toContain('Asia/Shanghai');
    expect(html).toMatch(/\((in \d+[smhd]|\d+[smhd] ago)\)/);
  });

  it('explains a never-runs expression', () => {
    const html = renderToStaticMarkup(
      <ScheduleFieldset
        value={scheduleConfig({ preset: 'custom', cron: '0 0 30 2 *' })}
        onChange={() => undefined}
        preview={{
          data: {
            next_fire_at: null,
            never_runs: true,
            schedule_cron: '0 0 30 2 *',
            summary: '0 0 30 2 * · UTC',
          },
          isFetching: false,
          unavailable: false,
          fieldError: null,
        }}
        fieldErrors={{}}
      />,
    );
    expect(html).toContain('Next run: no upcoming run');
    expect(html).toContain('This expression never runs.');
    expect(html).toContain('Cron expression');
    expect(html).toContain('Five fields: minute hour day-of-month month day-of-week.');
  });

  it('shows the field error and a dash for an invalid expression', () => {
    const html = renderToStaticMarkup(
      <ScheduleFieldset
        value={scheduleConfig({ preset: 'custom', cron: '61 * * * *' })}
        onChange={() => undefined}
        preview={{
          isFetching: false,
          unavailable: false,
          fieldError: {
            field: 'kind_config.schedule.cron',
            reason: 'invalid_cron',
            message: 'Enter a valid 5-field cron expression.',
          },
        }}
        fieldErrors={{}}
      />,
    );
    expect(html).toContain('Next run: —');
    expect(html).toContain('Enter a valid 5-field cron expression.');
  });

  it('falls back to the save-time hint when preview is unavailable', () => {
    const html = renderToStaticMarkup(
      <ScheduleFieldset
        value={base}
        onChange={() => undefined}
        preview={{ isFetching: false, unavailable: true, fieldError: null }}
        fieldErrors={{}}
      />,
    );
    expect(html).toContain('Next run is shown after you save.');
  });

  it('renders the weekly controls and advanced scheduling', () => {
    const html = renderToStaticMarkup(
      <ScheduleFieldset
        value={scheduleConfig({ preset: 'weekly', weekday: 1, time: '08:30' })}
        onChange={() => undefined}
        preview={{ isFetching: false, unavailable: true, fieldError: null }}
        fieldErrors={{}}
      />,
    );
    expect(html).toContain('Day of week');
    expect(html).toContain('>Monday<');
    expect(html).toContain('Advanced scheduling');
    expect(html).toContain('If a run is still active');
    expect(html).toContain('Skip this run');
    expect(html).toContain('Queue one run');
    expect(html).toContain('Run in parallel');
    expect(html).toContain('Max runs per hour');
    expect(html).toContain('Skipped runs are recorded in the trigger');
  });
});

describe('TriggerEditorPage (edit)', () => {
  const trigger: TriggerDetailView = {
    id: TRIGGER_ID,
    name: 'Daily review',
    description: 'Every morning',
    kind: 'schedule',
    target: { type: 'workflow', id: 'requirements-development', name: 'Payments PRD' },
    enabled: true,
    revision: 3,
    next_fire_at: null,
    timezone: 'Asia/Shanghai',
    schedule_summary: 'Every day at 09:00 (Asia/Shanghai)',
    receives_events: false,
    last_activity: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    kind_config: {
      schedule: scheduleConfig({ timezone: 'Asia/Shanghai', time: '08:15' }),
    },
    pending_scheduled_at: null,
  };

  it('prefills the saved values and offers Save trigger', () => {
    const html = renderEditor({ mode: 'edit', trigger });
    expect(html).toContain('<h1>Edit trigger</h1>');
    expect(html).toContain('value="Daily review"');
    expect(html).toContain('Every morning');
    expect(html).toContain('value="08:15"');
    expect(html).toContain('Save trigger');
    expect(html).not.toContain('The saved target no longer exists. Pick another.');
  });

  it('flags a deleted target and keeps saving disabled until one is picked', () => {
    const html = renderEditor({
      mode: 'edit',
      trigger,
      workflows: [{ id: 'some-other-workflow', name: 'Other workflow', description: '' }],
    });
    expect(html).toContain('The saved target no longer exists. Pick another.');
    expect(html).toMatch(/<button type="submit" class="button primary" disabled/);
  });
});

describe('form layout', () => {
  it('titles every section in flow instead of a fieldset legend', () => {
    const html = renderEditor();
    // A `legend` painted on the block border and its grid rows overlapped the
    // first controls, and the schedule/GitHub blocks had no title at all.
    expect(html).not.toContain('<legend');
    expect(html).not.toContain('<fieldset');
    for (const title of ['Trigger details', 'Target', 'When it runs']) {
      expect(html, title).toContain(`<h2>${title}</h2>`);
    }
    // Radio choices keep group semantics without a fieldset.
    expect(html).toContain('role="radiogroup" aria-label="Target type"');
    expect(html).toContain('role="radiogroup" aria-label="Trigger type"');
  });

  it('puts the error under the control and keeps the hint visible below it', () => {
    const html = renderToStaticMarkup(
      <Field label="Name" hint="Unique in the library." error="Enter a name.">
        <input />
      </Field>,
    );
    const error = html.indexOf('<span class="field-error">Enter a name.</span>');
    const hint = html.indexOf('<span class="field-hint">Unique in the library.</span>');
    expect(error).toBeGreaterThan(-1);
    expect(hint).toBeGreaterThan(error);
  });
});
