import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { InboxItem, ProjectStatus } from '@brook/contracts';
import { BoardPage } from '../src/pages/board/BoardPage';
import { BoardGroups } from '../src/pages/board/BoardGroups';
import {
  BOARD_BUCKET_ORDER,
  buildRow,
  groupRows,
  type BoardBucket,
} from '../src/pages/board/boardDerive';
import type { ProjectAgentSummary, ProjectSummary } from '../src/types';
import type { InboxAggregate } from '../src/types';

const NOW = Date.parse('2027-01-01T09:30:00.000Z');

function agent(id: string, overrides: Partial<ProjectAgentSummary> = {}): ProjectAgentSummary {
  return { id, title: `Agent ${id}`, status: 'not_run', round: 1, phase: null, ...overrides };
}

function project(
  id: string,
  name: string,
  status: ProjectStatus,
  overrides: Partial<ProjectSummary> = {},
): ProjectSummary {
  return {
    id,
    name,
    path: `/data/projects/${id}`,
    owner: { id: 'owner', display_name: 'Owner' },
    status,
    source: {
      segments: [
        {
          key: 'main',
          workflow: { id: 'wf_main', name: 'Delivery', revision: 1 },
        },
      ],
    },
    createdAt: '2027-01-01T08:00:00.000Z',
    startedAt: null,
    pausedAt: null,
    revision: 1,
    corrupt: false,
    agents: [],
    runningAgents: [],
    failedAgents: [],
    ...overrides,
  };
}

function inboxItem(
  id: string,
  projectId: string,
  kind: InboxItem['kind'],
  overrides: Partial<InboxItem> = {},
): InboxItem {
  return {
    id,
    projectId,
    projectName: `Project ${projectId}`,
    agentId: 'a1',
    agentTitle: 'Planner',
    kind,
    round: 1,
    createdAt: '2027-01-01T08:30:00.000Z',
    ...overrides,
  };
}

const INBOX_OK: InboxAggregate = {
  schema: 'inbox/v1',
  generated_at: '2027-01-01T09:00:00.000Z',
  items: [inboxItem('i1', 'prj_pay', 'agent_question')],
};

const PROJECTS: ProjectSummary[] = [
  project('prj_pay', 'payroll-sync', 'running', {
    startedAt: '2027-01-01T08:10:00.000Z',
    agents: [
      agent('a1', { status: 'passed' }),
      agent('a2', { status: 'running', title: 'Planner', round: 2, phase: 'ai_drafting' }),
    ],
    runningAgents: [agent('a2', { status: 'running', title: 'Planner', round: 2, phase: 'ai_drafting' })],
  }),
  project('prj_run', 'api-worker', 'running', {
    startedAt: '2027-01-01T08:20:00.000Z',
    runningAgents: [agent('r1', { status: 'running', title: 'Coder', round: 1, phase: 'ai_drafting' })],
  }),
  project('prj_pause', 'paused-batch', 'paused', {
    pausedAt: '2027-01-01T09:00:00.000Z',
  }),
  project('prj_fail', 'failed-build', 'failed'),
  project('prj_not', 'not-started', 'not_run'),
  project('prj_pass', 'passed-etl', 'passed'),
];

interface SeedOptions {
  projects?: ProjectSummary[] | null;
  inbox?: InboxAggregate | null;
  projectsError?: string;
  inboxError?: string;
  projectsPending?: boolean;
  inboxPending?: boolean;
  projectsHasData?: boolean;
}

function createClient(options: SeedOptions): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: Infinity,
        staleTime: Infinity,
        refetchOnMount: false,
        retryOnMount: false,
      },
    },
  });
  if (options.projectsError !== undefined) {
    const query = client.getQueryCache().build(client, { queryKey: ['projects'] });
    query.setState({
      status: 'error',
      error: new Error(options.projectsError),
      fetchStatus: 'idle',
      errorUpdatedAt: NOW,
    });
    if (options.projectsHasData && options.projects) {
      query.setState({ data: options.projects, dataUpdatedAt: NOW });
    }
  } else if (options.projectsPending) {
    const query = client.getQueryCache().build(client, { queryKey: ['projects'] });
    query.setState({ status: 'pending', fetchStatus: 'fetching' });
  } else if (options.projects) {
    client.setQueryData(['projects'], options.projects);
  }

  if (options.inboxError !== undefined) {
    const query = client.getQueryCache().build(client, { queryKey: ['inbox', 'all'] });
    query.setState({
      status: 'error',
      error: new Error(options.inboxError),
      fetchStatus: 'idle',
      errorUpdatedAt: NOW,
    });
  } else if (options.inboxPending) {
    const query = client.getQueryCache().build(client, { queryKey: ['inbox', 'all'] });
    query.setState({ status: 'pending', fetchStatus: 'fetching' });
  } else if (options.inbox) {
    client.setQueryData(['inbox', 'all'], options.inbox);
  }
  return client;
}

function renderBoard(options: SeedOptions = { projects: PROJECTS, inbox: INBOX_OK }): string {
  const client = createClient(options);
  return renderToStaticMarkup(
    <StaticRouter location="/board">
      <QueryClientProvider client={client}>
        <BoardPage />
      </QueryClientProvider>
    </StaticRouter>,
  );
}

/**
 * Renders with a stubbed `window.matchMedia` that only matches the narrow
 * board breakpoint. `renderToStaticMarkup` never runs effects, so the
 * `useState` initializer in `useMediaQuery` is what decides the layout here.
 */
function withNarrowViewport<T>(run: () => T): T {
  const scope = globalThis as { window?: unknown };
  const previous = scope.window;
  scope.window = {
    matchMedia: (query: string) => ({
      matches: query === '(max-width: 760px)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  };
  try {
    return run();
  } finally {
    if (previous === undefined) delete scope.window;
    else scope.window = previous;
  }
}

function renderBoardNarrow(
  options: SeedOptions = { projects: PROJECTS, inbox: INBOX_OK },
): string {
  return withNarrowViewport(() => renderBoard(options));
}

function pageActions(html: string): string {
  const start = html.indexOf('class="page-actions"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('</div>', start);
  return html.slice(start, end);
}

/** `.page-actions` slice, or null when the header renders no actions container. */
function pageActionsOrNull(html: string): string | null {
  const start = html.indexOf('class="page-actions"');
  if (start === -1) return null;
  const end = html.indexOf('</div>', start);
  return html.slice(start, end);
}

function liveBarRight(html: string): string {
  const start = html.indexOf('class="board-livebar-right"');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('</div>', start);
  return html.slice(start, end);
}

function buttonTag(html: string, label: string): string {
  const marker = html.indexOf(`aria-label="${label}"`);
  expect(marker).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<button', marker);
  const end = html.indexOf('>', marker);
  return html.slice(start, end + 1);
}

function rowHtml(html: string, projectId: string): string {
  const marker = html.indexOf(`href="/projects/${projectId}"`);
  expect(marker).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<li', marker);
  const end = html.indexOf('</li>', marker);
  return html.slice(start, end);
}

describe('BoardPage structure (AC-5 / AC-6 / AC-60)', () => {
  it('renders exactly one h1 with the page name and no breadcrumb or back link', () => {
    const html = renderBoard();
    expect(html.match(/<h1[ >]/g) ?? []).toHaveLength(1);
    expect(html).toContain('<h1>Board</h1>');
    expect(html).toContain('Live status of every project.');
    expect(html).not.toContain('breadcrumb');
    expect(html).not.toContain('Back');
  });

  it('renders exactly two icon buttons in the header actions, no text buttons or overflow menu', () => {
    const html = renderBoard();
    const actions = pageActions(html);
    expect(actions.match(/class="icon-button/g) ?? []).toHaveLength(2);
    expect(actions).toContain('aria-label="Refresh"');
    expect(actions).toContain('title="Reload data"');
    expect(actions).toContain('aria-label="Pause live updates"');
    expect(actions).toContain('title="Pause live updates"');
    expect(actions).not.toContain('⋯');
    expect(actions).not.toContain('aria-haspopup');
  });

  it('stays read-only: no business write controls on the page (AC-60)', () => {
    const html = renderBoard();
    for (const word of ['Answer', 'Approve', 'Reject', 'Submit', 'Resume project', 'Pause project', 'Delete']) {
      expect(html).not.toContain(`>${word}<`);
    }
    expect(html).not.toContain('<form');
  });

  it('never renders the forbidden "Updated" wording (AC-32)', () => {
    const html = renderBoard();
    expect(html).not.toContain('Last updated');
    expect(html).not.toContain('Updated');
    expect(html).not.toContain('最近更新');
  });
});

describe('BoardPage narrow layout (≤760px): actions move into the live card', () => {
  it('puts Refresh and Pause in .board-livebar-right and leaves the header without actions', () => {
    const html = renderBoardNarrow();
    // The narrow header renders no actions container at all: the two buttons
    // must not cost a row of their own above the live card.
    expect(pageActionsOrNull(html)).toBeNull();
    const right = liveBarRight(html);
    expect(right).toContain('Reduce motion');
    expect(right).toContain('aria-label="Refresh"');
    expect(right).toContain('title="Reload data"');
    expect(right).toContain('aria-label="Pause live updates"');
    expect(right).toContain('title="Pause live updates"');
    // Reduce motion pill first, then Refresh → Pause/Resume (same order as the header).
    expect(right.indexOf('Reduce motion')).toBeLessThan(right.indexOf('aria-label="Refresh"'));
    expect(right.indexOf('aria-label="Refresh"')).toBeLessThan(
      right.indexOf('aria-label="Pause live updates"'),
    );
    // Both actions are rendered once, and both live inside the live bar.
    expect(html.match(/class="icon-button/g) ?? []).toHaveLength(2);
    expect(right.match(/class="icon-button/g) ?? []).toHaveLength(2);
    expect(html.match(/aria-label="Refresh"/g) ?? []).toHaveLength(1);
    expect(html.match(/aria-label="Pause live updates"/g) ?? []).toHaveLength(1);
    // Pause is enabled once real data is on screen; the live region stays put.
    expect(buttonTag(html, 'Pause live updates')).not.toContain('disabled');
    expect(html.match(/role="status"/g) ?? []).toHaveLength(1);
  });

  it('keeps each action exactly once on the default (wide) render', () => {
    const html = renderBoard();
    expect(html.match(/aria-label="Refresh"/g) ?? []).toHaveLength(1);
    expect(html.match(/aria-label="Pause live updates"/g) ?? []).toHaveLength(1);
    expect(pageActionsOrNull(html)).not.toBeNull();
  });

  it('keeps the actions in the header while the first load is pending', () => {
    const html = renderBoardNarrow({ projectsPending: true, inbox: INBOX_OK });
    expect(html).not.toContain('board-livebar');
    const actions = pageActions(html);
    expect(actions.match(/class="icon-button/g) ?? []).toHaveLength(2);
    expect(actions).toContain('aria-label="Refresh"');
    expect(actions).toContain('aria-label="Pause live updates"');
    expect(html.match(/aria-label="Refresh"/g) ?? []).toHaveLength(1);
    expect(html.match(/aria-label="Pause live updates"/g) ?? []).toHaveLength(1);
    // Freeze still waits for a real snapshot.
    expect(buttonTag(html, 'Pause live updates')).toContain('disabled');
  });

  it('keeps the actions in the header on a fatal /api/projects error', () => {
    const html = renderBoardNarrow({ projectsError: 'GET /api/projects 500', inbox: INBOX_OK });
    expect(html).not.toContain('board-livebar');
    const actions = pageActions(html);
    expect(actions.match(/class="icon-button/g) ?? []).toHaveLength(2);
    expect(actions).toContain('aria-label="Refresh"');
    expect(actions).toContain('aria-label="Pause live updates"');
    expect(html.match(/aria-label="Refresh"/g) ?? []).toHaveLength(1);
    expect(html.match(/aria-label="Pause live updates"/g) ?? []).toHaveLength(1);
    expect(buttonTag(html, 'Pause live updates')).toContain('disabled');
  });
});

describe('BoardPage tiles and groups (AC-8 / AC-17)', () => {
  it('shows the five bucket tiles in the fixed order', () => {
    const html = renderBoard();
    const labels = ['Needs you', 'Running', 'Paused', 'Not started', 'Passed'];
    const positions = labels.map((label) =>
      html.indexOf(`title="Filter: ${label}"`),
    );
    expect(positions.every((position) => position > -1)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(html).toContain('aria-label="Needs you: 2 projects"');
    expect(html).toContain('aria-label="Running: 1 projects"');
    expect(html).toContain('aria-label="Paused: 1 projects"');
    expect(html).toContain('aria-label="Not started: 1 projects"');
    expect(html).toContain('aria-label="Passed: 1 projects"');
    expect(html).toContain('>6 projects<');
  });

  it('orders groups Needs you → Running → Paused → Not started → Passed', () => {
    const html = renderBoard();
    const positions = ['Needs you', 'Running', 'Paused', 'Not started', 'Passed'].map(
      (label) => html.indexOf(`>${label}</h2>`),
    );
    expect(positions.every((position) => position > -1)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    // Groups have stable ids for aria-labelledby.
    expect(html).toContain('class="board-group" aria-labelledby="board-group-needs_you"');
  });

  it('offers Open Inbox only in the Needs you group', () => {
    const html = renderBoard();
    expect(html.match(/board-open-inbox/g) ?? []).toHaveLength(1);
    expect(html).toContain('href="/inbox"');
  });

  it('renders the 0-project empty state with Open Projects (AC-18)', () => {
    const html = renderBoard({ projects: [], inbox: { ...INBOX_OK, items: [] } });
    expect(html).toContain('No projects yet');
    expect(html).toContain('Projects appear here once they are created.');
    expect(html).toContain('Open Projects');
    expect(html).toContain('href="/projects"');
    expect(html).toContain('aria-label="Needs you: 0 projects"');
    // No toolbar with rows to filter.
    expect(html).not.toContain('Filter projects');
  });
});

describe('BoardRow markup (AC-24 / AC-25 / AC-28)', () => {
  it('renders the four fixed slots in every row', () => {
    const html = renderBoard();
    for (const id of ['prj_pay', 'prj_run', 'prj_pause', 'prj_fail', 'prj_not', 'prj_pass']) {
      const row = rowHtml(html, id);
      expect(row, id).toContain('board-slot board-slot-identity');
      expect(row, id).toContain('board-slot board-slot-status');
      expect(row, id).toContain('board-slot board-slot-meta');
      expect(row, id).toContain('board-slot board-slot-trailing');
    }
  });

  it('makes each row exactly one link with no nested button or second anchor', () => {
    const html = renderBoard();
    const row = rowHtml(html, 'prj_pay');
    expect(row.match(/<a /g) ?? []).toHaveLength(1);
    expect(row).not.toContain('<button');
    expect(row).not.toContain('data-panel');
    const anchorStart = row.indexOf('<a ');
    const anchorBodyStart = row.indexOf('>', anchorStart) + 1;
    const anchorEnd = row.indexOf('</a>');
    expect(row.slice(anchorBodyStart, anchorEnd)).not.toContain('<a ');
  });

  it('gives the row identity shape once (StatusIcon) and the badge text only', () => {
    const html = renderBoard();
    const row = rowHtml(html, 'prj_pay');
    const identity = row.slice(
      row.indexOf('board-slot-identity'),
      row.indexOf('board-slot-status'),
    );
    expect(identity).toContain('role="img" aria-label="Running"');
    expect(identity).toContain('payroll-sync');
    expect(identity).toContain('class="badge status-running"');
    // Shape is carried by StatusIcon only: badge has no svg inside.
    const badge = identity.slice(identity.indexOf('class="badge status-running"'));
    expect(badge.slice(0, badge.indexOf('</span>'))).not.toContain('<svg');
  });

  it('attaches the absolute paused time as the status line title (AC-28)', () => {
    const html = renderBoard();
    const pausedRow = rowHtml(html, 'prj_pause');
    expect(pausedRow).toMatch(/class="board-slot board-slot-status" title="[^"]+">Paused /);
    const passedRow = rowHtml(html, 'prj_pass');
    expect(passedRow).not.toMatch(/board-slot-status" title="[^"]+"/);
    expect(passedRow).toContain('All agents passed');
  });

  it('shows the waiting badge with count and kind title in Needs you rows', () => {
    const html = renderBoard();
    const row = rowHtml(html, 'prj_pay');
    expect(row).toContain('1 waiting');
    expect(row).toContain('title="1 waiting for you: Agent question"');
    expect(rowHtml(html, 'prj_pass')).not.toContain('waiting');
  });

  it('degrades the Needs you bucket when the inbox query fails (AC-36)', () => {
    const html = renderBoard({ projects: PROJECTS, inboxError: 'GET /api/inbox 500' });
    expect(html).toContain('aria-label="Needs you: unavailable"');
    expect(html).toContain('>—<');
    expect(html).toContain('Items waiting for you are unavailable.');
    expect(html).toContain('Try again');
    expect(html).toContain('Dismiss');
    // No waiting badge anywhere: pending info is unavailable.
    expect(html).not.toContain(' waiting</span>');
    expect(html).not.toContain('title="1 waiting for you');
    // Only the failed project stays in Needs you.
    expect(html).toContain('Needs you · Failed');
    expect(html).toContain('aria-label="Running: 2 projects"');
  });
});

describe('BoardPage states (AC-33 / AC-34 / AC-35 / AC-45)', () => {
  it('shows only the loading state while the first load is pending (AC-33)', () => {
    const html = renderBoard({ projectsPending: true, inbox: INBOX_OK });
    expect(html).toContain('role="status"');
    expect(html).toContain('Loading board…');
    expect(html).toContain('loading-spinner');
    // No tiles, no empty state, no false unavailable dash.
    expect(html).not.toContain('board-tile');
    expect(html).not.toContain('No projects yet');
    expect(html).not.toContain('Needs you: unavailable');
    // Exactly one live region on the page.
    expect(html.match(/role="status"/g) ?? []).toHaveLength(1);
    expect(html.match(/aria-live="polite"/g) ?? []).toHaveLength(1);
  });

  it('stays in the loading gate while projects arrived but inbox is still pending (D-9)', () => {
    const html = renderBoard({ projects: PROJECTS, inboxPending: true });
    expect(html).toContain('Loading board…');
    expect(html).not.toContain('board-tile');
    expect(html).not.toContain('Needs you: unavailable');
    expect(html.match(/role="status"/g) ?? []).toHaveLength(1);
  });

  it('has exactly one status region once data is rendered (AC-45)', () => {
    const html = renderBoard();
    expect(html.match(/role="status"/g) ?? []).toHaveLength(1);
    expect(html.match(/aria-live="polite"/g) ?? []).toHaveLength(1);
    expect(html).toContain('class="board-livebar"');
    // Rows never carry a live region.
    expect(html).not.toContain('board-row" aria-live');
  });

  it('shows only the error banner when the first load fails (AC-34)', () => {
    const html = renderBoard({ projectsError: 'GET /api/projects 500', inbox: INBOX_OK });
    expect(html).toContain('role="alert"');
    expect(html).toContain('GET /api/projects 500');
    expect(html).toContain('Try again');
    expect(html).not.toContain('Dismiss');
    expect(html).not.toContain('board-tile');
    expect(html).not.toContain('No projects yet');
    expect(html).not.toContain('Loading board…');
    expect(html).not.toContain('board-livebar');
  });

  it('keeps the old data and shows the stale banner when a refetch fails (AC-35)', () => {
    const html = renderBoard({
      projects: PROJECTS,
      projectsError: 'boom',
      projectsHasData: true,
      inbox: INBOX_OK,
    });
    expect(html).toContain('Could not refresh the board. Showing data from');
    expect(html).toContain('Try again');
    expect(html).toContain('Dismiss');
    expect(html).toContain('board-tile');
    expect(html).toContain('payroll-sync');
    expect(html).toContain('Data as of');
  });

  it('disables Pause live updates until a real snapshot exists (CR-1)', () => {
    // First load: nothing on screen yet, so freezing would capture an empty
    // snapshot that would later mask the real rows behind 0/0/0/0/0.
    const loading = renderBoard({ projectsPending: true, inbox: INBOX_OK });
    expect(buttonTag(loading, 'Pause live updates')).toContain('disabled');

    // D-9 superset window: projects arrived but inbox still pending → still gated.
    const inboxPending = renderBoard({ projects: PROJECTS, inboxPending: true });
    expect(buttonTag(inboxPending, 'Pause live updates')).toContain('disabled');

    // IS-7 fatal: /api/projects failed with no data → nothing to freeze.
    const fatal = renderBoard({ projectsError: 'GET /api/projects 500', inbox: INBOX_OK });
    expect(buttonTag(fatal, 'Pause live updates')).toContain('disabled');

    // Once the board has data the control is available again.
    const ready = renderBoard();
    expect(buttonTag(ready, 'Pause live updates')).not.toContain('disabled');
  });
});

describe('View all (AC-59)', () => {
  function buildRows(count: number) {
    const projects = Array.from({ length: count }, (_, index) =>
      project(`prj_${index}`, `project-${index}`, 'passed'),
    );
    return projects.map((item) => buildRow(item, [], true));
  }

  it('names View all with the total project count and renders it at the list end', () => {
    const rows = buildRows(51);
    const groups = groupRows(rows);
    const html = renderToStaticMarkup(
      <StaticRouter location="/board">
        <BoardGroups
          groups={groups}
          inboxAvailable
          projectTotal={60}
          hiddenCount={1}
          onShowAll={() => undefined}
        />
      </StaticRouter>,
    );
    expect(html).toContain('aria-label="View all 60 projects"');
    expect(html).toContain('>View all</button>');
    expect(html.match(/class="board-row"/g) ?? []).toHaveLength(51);
  });

  it('hides View all when nothing is hidden', () => {
    const html = renderToStaticMarkup(
      <StaticRouter location="/board">
        <BoardGroups
          groups={groupRows(buildRows(3))}
          inboxAvailable
          projectTotal={3}
          hiddenCount={0}
          onShowAll={() => undefined}
        />
      </StaticRouter>,
    );
    expect(html).not.toContain('View all');
  });
});

describe('bucket order constant', () => {
  it('matches the fixed display order', () => {
    const expected: BoardBucket[] = ['needs_you', 'running', 'paused', 'not_started', 'passed'];
    expect([...BOARD_BUCKET_ORDER]).toEqual(expected);
  });
});

describe('shared component styles (CR-11 / CR-12)', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

  it('styles the ErrorBanner action group globally, not only inside .board-page', () => {
    // Every page's ErrorBanner renders <span class="banner-actions">; it must not
    // depend on the parent .banner flex row to lay its buttons out.
    expect(css).toMatch(
      /\.banner-actions \{[^}]*display: inline-flex;[^}]*gap: 8px;[^}]*align-items: center;/,
    );
  });

  it('stops the shared Loading spinner under prefers-reduced-motion (CR-12)', () => {
    // <Loading> is shared by ~30 call sites, so the reduced-motion override has to
    // be global rather than scoped to .board-page.
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{[^{}]*\.loading-spinner \{[^{}]*animation: none;/,
    );
  });
});

describe('owner_action_required on the board (AC-7)', () => {
  it('renders the project under Needs you with the new kind label and action glyph', () => {
    const html = renderBoard({
      projects: [project('prj_act', 'action-project', 'running')],
      inbox: {
        schema: 'inbox/v1',
        generated_at: '2027-01-01T09:00:00.000Z',
        items: [
          inboxItem('i-act', 'prj_payload', 'owner_action_required', {
            projectId: 'prj_act',
            projectName: 'action-project',
            agentTitle: 'Create MR',
            title: 'MR #11 等待你审查合并',
            summary: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
            url: 'https://github.com/owner/repo/pull/11',
          }),
        ],
      },
    });
    expect(html).toContain('Action needed');
    expect(html).toContain('Create MR');
    expect(html).toContain('1 waiting');
  });
});
