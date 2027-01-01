import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it } from 'vitest';
import { TriggerDetailPage } from '../src/pages/TriggerDetailPage';
import { nextMenuFocusIndex } from '../src/OverflowMenu';
import type { TriggerActivityPage, TriggerDetailView } from '../src/types';

const TRIGGER_ID = 'daily-review';

function makeTrigger(overrides: Partial<TriggerDetailView> = {}): TriggerDetailView {
  return {
    id: TRIGGER_ID,
    name: 'Daily review',
    description: 'Every morning',
    kind: 'schedule',
    target: { type: 'workflow', id: 'requirements-development', name: 'Payments PRD' },
    enabled: true,
    revision: 2,
    next_fire_at: '2030-01-03T01:00:00.000Z',
    timezone: 'Asia/Shanghai',
    schedule_summary: 'Every day at 09:00 (Asia/Shanghai)',
    receives_events: false,
    last_activity: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    kind_config: {
      schedule: {
        preset: 'daily',
        time: '09:00',
        timezone: 'Asia/Shanghai',
        overlap: 'skip',
        max_runs_per_hour: null,
      },
    },
    pending_scheduled_at: null,
    ...overrides,
  };
}

function makeActivity(overrides: Partial<TriggerActivityPage> = {}): TriggerActivityPage {
  return {
    activity: [],
    total: 0,
    limit: 50,
    offset: 0,
    has_more: false,
    ...overrides,
  };
}

function renderDetail(options: {
  trigger?: TriggerDetailView;
  errorStatus?: number;
  loading?: boolean;
  activity?: TriggerActivityPage;
  activityError?: Error;
} = {}): string {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryOnMount: false, gcTime: Infinity, staleTime: Infinity },
    },
  });
  if (options.errorStatus) {
    const query = client.getQueryCache().build(client, { queryKey: ['trigger', TRIGGER_ID] });
    const error = Object.assign(new Error('trigger not found'), { status: options.errorStatus });
    query.setState({
      status: 'error',
      error,
      fetchStatus: 'idle',
      errorUpdatedAt: Date.now(),
    });
  } else if (!options.loading) {
    client.setQueryData(['trigger', TRIGGER_ID], options.trigger ?? makeTrigger());
    const activityQuery = client.getQueryCache().build(client, {
      queryKey: ['trigger-activity', TRIGGER_ID, 'all', 50, 0],
    });
    if (options.activityError) {
      activityQuery.setState({
        status: 'error',
        error: options.activityError,
        fetchStatus: 'idle',
        errorUpdatedAt: Date.now(),
      });
    } else {
      client.setQueryData(
        ['trigger-activity', TRIGGER_ID, 'all', 50, 0],
        options.activity ?? makeActivity(),
      );
    }
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <StaticRouter location={`/triggers/${TRIGGER_ID}`}>
        <Routes>
          <Route path="/triggers/:triggerId" element={<TriggerDetailPage />} />
        </Routes>
      </StaticRouter>
    </QueryClientProvider>,
  );
}

describe('TriggerDetailPage', () => {
  it('renders the header, the Configuration card and the empty Activity state', () => {
    const html = renderDetail();
    expect(html).toContain('<h1>Daily review</h1>');
    expect(html).toContain('aria-label="Back to triggers"');
    expect(html).toContain('Back to triggers');
    expect(html).toContain('Run now');
    expect(html).toContain('aria-label="More actions for Daily review"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('Configuration');
    expect(html).toContain('Trigger type');
    expect(html).toContain('Target');
    expect(html).toContain('Payments PRD');
    expect(html).toContain('Status');
    expect(html).toContain('Enabled');
    expect(html).toContain('Runs automatically.');
    expect(html).toContain('Every day at 09:00 (Asia/Shanghai)');
    expect(html).toContain('Asia/Shanghai');
    expect(html).toContain('Next run');
    expect(html).toContain('Updated');
    expect(html).toContain('No activity yet');
    expect(html).toContain('Nothing has fired yet. Use Run now to test this trigger without waiting.');
    // The breadcrumb returns to the list.
    expect(html).toContain('href="/triggers"');
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it('shows the paused state with a dash next run', () => {
    const html = renderDetail({
      trigger: makeTrigger({ enabled: false, next_fire_at: null }),
    });
    expect(html).toContain('Paused');
    expect(html).toContain('Paused triggers do not fire.');
    expect(html).toContain('Next run');
    expect(html).toContain('—');
  });

  it('renders the GitHub configuration row', () => {
    const html = renderDetail({
      trigger: makeTrigger({
        kind: 'github',
        timezone: null,
        schedule_summary: null,
        next_fire_at: null,
        kind_config: {
          github: {
            repository: 'acme/payments',
            event: 'pull_request',
            action: null,
            filters: [{ field: 'base_branch', operator: 'equals', value: 'main' }],
            overlap: 'skip',
            max_runs_per_hour: null,
          },
        },
      }),
    });
    expect(html).toContain('acme/payments · Pull request · Any action');
    expect(html).toContain('Filters: 1');
    expect(html).toContain('Not receiving events');
  });

  it('renders activity rows with outcome labels, reasons and project links', () => {
    const html = renderDetail({
      activity: makeActivity({
        total: 4,
        has_more: true,
        activity: [
          {
            id: 'tga_1',
            trigger_id: TRIGGER_ID,
            at: '2026-01-02T01:00:05.000Z',
            outcome: 'created',
            reason: 'Scheduled run · 2026-01-02 09:00 (Asia/Shanghai)',
            project_id: 'prj_1',
            source: 'schedule',
            dedupe_key: 'd',
            scheduled_at: 'd',
            delivery_id: null,
            payload_path: null,
            project_status: 'running',
          },
          {
            id: 'tga_2',
            trigger_id: TRIGGER_ID,
            at: '2026-01-01T01:00:05.000Z',
            outcome: 'failed',
            reason: 'boom',
            project_id: null,
            source: 'schedule',
            dedupe_key: null,
            scheduled_at: null,
            delivery_id: null,
            payload_path: null,
            project_status: null,
          },
          {
            id: 'tga_3',
            trigger_id: TRIGGER_ID,
            at: '2026-01-01T00:00:05.000Z',
            outcome: 'skipped',
            reason: 'Previous run is still active: prj_1 is running.',
            project_id: null,
            source: 'schedule',
            dedupe_key: null,
            scheduled_at: null,
            delivery_id: null,
            payload_path: null,
            project_status: null,
          },
          {
            id: 'tga_4',
            trigger_id: TRIGGER_ID,
            at: '2025-12-31T00:00:05.000Z',
            outcome: 'brand_new_outcome',
            reason: 'Verbose reason that is never truncated',
            project_id: null,
            source: 'schedule',
            dedupe_key: null,
            scheduled_at: null,
            delivery_id: null,
            payload_path: null,
            project_status: null,
          },
        ],
      }),
    });
    expect(html).toContain('Created project');
    expect(html).toContain('Failed: boom');
    expect(html).toContain('Skipped — previous run still active');
    expect(html).toContain('brand_new_outcome');
    expect(html).toContain('Verbose reason that is never truncated');
    expect(html).toContain('Open project');
    expect(html).toContain('href="/projects/prj_1"');
    expect(html).toContain('class="activity-reason"');
    expect(html).toContain('data-label="When"');
    expect(html).toContain('data-label="Outcome"');
    expect(html).toContain('data-label="Reason"');
    expect(html).toContain('data-label="Project"');
    expect(html).toContain('Show');
    expect(html).toContain('View all');
  });

  it('keeps the Configuration card when only the activity request fails', () => {
    const html = renderDetail({ activityError: new Error('activity unavailable') });
    expect(html).toContain('Configuration');
    expect(html).toContain('activity unavailable');
    expect(html).toContain('Try again');
    expect(html).not.toContain('No activity yet');
  });

  it('renders the loading state without cards', () => {
    const html = renderDetail({ loading: true });
    expect(html).toContain('Loading trigger…');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('Configuration');
  });

  it('renders the not-found state with a single way back', () => {
    const html = renderDetail({ errorStatus: 404 });
    expect(html).toContain('Trigger not found');
    expect(html).toContain('This trigger may have been deleted.');
    expect(html).toContain('Back to triggers');
    expect(html).toContain('href="/triggers"');
    expect(html).not.toContain('Configuration');
  });

  it('shows an alert banner for other failures and no cards', () => {
    const html = renderDetail({ errorStatus: 500 });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Try again');
    expect(html).toContain('Dismiss');
    expect(html).not.toContain('Configuration');
  });
});

describe('OverflowMenu keyboard order', () => {
  it('skips disabled items for arrow keys and Home/End (CR-6)', () => {
    const items = [
      { disabled: false },
      { disabled: true },
      { disabled: false },
      { disabled: true },
    ];
    expect(nextMenuFocusIndex(items, 0, 'next')).toBe(2);
    expect(nextMenuFocusIndex(items, 2, 'next')).toBe(0);
    expect(nextMenuFocusIndex(items, 0, 'prev')).toBe(2);
    expect(nextMenuFocusIndex(items, 2, 'prev')).toBe(0);
    expect(nextMenuFocusIndex(items, 2, 'first')).toBe(0);
    expect(nextMenuFocusIndex(items, 0, 'last')).toBe(2);
    // The menu opens on the first item that can actually take focus.
    expect(nextMenuFocusIndex([{ disabled: true }, { disabled: false }], 0, 'first')).toBe(1);
    // Nothing focusable: the current index is left alone.
    expect(nextMenuFocusIndex([{ disabled: true }, { disabled: true }], 0, 'next')).toBe(0);
  });
});
