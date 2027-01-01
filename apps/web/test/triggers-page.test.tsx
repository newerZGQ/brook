import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it } from 'vitest';
import { TriggersPage } from '../src/pages/TriggersPage';
import type { TriggerSummaryView } from '../src/types';

function makeTrigger(overrides: Partial<TriggerSummaryView> = {}): TriggerSummaryView {
  return {
    id: 'daily-review',
    name: 'Daily review',
    description: '',
    kind: 'schedule',
    target: { type: 'workflow', id: 'requirements-development', name: 'Payments PRD' },
    enabled: true,
    revision: 1,
    next_fire_at: '2030-01-03T01:00:00.000Z',
    timezone: 'Asia/Shanghai',
    schedule_summary: 'Every day at 09:00 (Asia/Shanghai)',
    receives_events: false,
    last_activity: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function renderPage(options: {
  triggers?: TriggerSummaryView[] | null;
  error?: Error;
  loading?: boolean;
} = {}): string {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryOnMount: false, gcTime: Infinity, staleTime: Infinity },
    },
  });
  if (options.error) {
    const query = queryClient.getQueryCache().build(queryClient, { queryKey: ['triggers'] });
    query.setState({
      status: 'error',
      error: options.error,
      fetchStatus: 'idle',
      // A settled fetch (update count > 0) keeps the SSR observer from
      // optimistically treating the query as "loading on mount".
      dataUpdatedAt: Date.now(),
      dataUpdateCount: 1,
      errorUpdatedAt: Date.now(),
    });
  } else if (!options.loading) {
    queryClient.setQueryData(['triggers'], {
      triggers: options.triggers ?? [],
      meta: { receives_events: false },
    });
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <StaticRouter location="/triggers">
        <Routes>
          <Route path="/triggers" element={<TriggersPage />} />
        </Routes>
      </StaticRouter>
    </QueryClientProvider>,
  );
}

describe('TriggersPage', () => {
  it('renders the empty state with a single primary action and no card list', () => {
    const html = renderPage({ triggers: [] });
    expect(html).toContain('No triggers yet');
    expect(html).toContain('Triggers start a project automatically');
    expect(html).toContain('New trigger');
    expect(html).not.toContain('card-list');
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('Start a project from a schedule or a GitHub event.');
  });

  it('shows a loading state while the list is pending', () => {
    const html = renderPage({ loading: true });
    expect(html).toContain('Loading triggers…');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('No triggers yet');
  });

  it('renders a card per trigger with at most two visible actions', () => {
    const html = renderPage({
      triggers: [
        makeTrigger({
          last_activity: {
            id: 'tga_1',
            at: '2026-01-02T01:00:05.000Z',
            outcome: 'created',
            reason: 'Scheduled run',
            project_id: 'prj_1',
            project_status: 'running',
            source: 'schedule',
          },
        }),
      ],
    });
    expect(html).toContain('class="card-list"');
    expect(html).toContain('href="/triggers/daily-review"');
    expect(html).toContain('Enabled');
    expect(html).toContain('Target:');
    expect(html).toContain('Payments PRD');
    // Next run: absolute time + relative time + IANA zone, all as visible text.
    expect(html).toContain('Next run:');
    expect(html).toContain('Asia/Shanghai');
    expect(html).toMatch(/\((in \d+[smhd]|\d+[smhd] ago)\)/);
    expect(html).toContain('Last activity: Created project');
    // Card actions: the text link plus the overflow trigger.
    expect(html).toContain('Edit trigger');
    expect(html).toContain('aria-label="More actions for Daily review"');
    expect(html).toContain('aria-haspopup="menu"');
    // Visible card buttons exclude the collapsed menu items.
    const cardHtml = html.slice(html.indexOf('class="card trigger-card"'));
    const visible = cardHtml.slice(0, cardHtml.indexOf('overflow-menu-list'));
    expect((visible.match(/<button/g) ?? []).length).toBeLessThanOrEqual(2);
  });

  it('shows Paused with a dash next run and Waiting for events for github triggers', () => {
    const paused = renderPage({
      triggers: [makeTrigger({ enabled: false, next_fire_at: null })],
    });
    expect(paused).toContain('Paused');
    expect(paused).toContain('Next run: —');

    const github = renderPage({
      triggers: [
        makeTrigger({
          id: 'pr-review',
          name: 'PR review',
          kind: 'github',
          timezone: null,
          schedule_summary: null,
          next_fire_at: null,
        }),
      ],
    });
    expect(github).toContain('Not receiving events');
    expect(github).not.toContain('Next run:');
  });

  it('renders an alert banner on failure and never the empty state', () => {
    const html = renderPage({ error: new Error('boom') });
    expect(html).toContain('role="alert"');
    expect(html).toContain('boom');
    expect(html).toContain('Try again');
    expect(html).toContain('Dismiss');
    expect(html).not.toContain('No triggers yet');
  });

  it('lists the overflow actions including the danger delete entry last', () => {
    const html = renderPage({ triggers: [makeTrigger()] });
    expect(html).toContain('role="menu"');
    expect(html).toContain('Run now');
    expect(html).toContain('Pause trigger');
    expect(html).not.toContain('Enable trigger');
    expect(html).toContain('Delete trigger');
    expect(html.indexOf('Delete trigger')).toBeGreaterThan(html.indexOf('Pause trigger'));
    expect(html).toContain('overflow-menu-item danger');
  });
});
