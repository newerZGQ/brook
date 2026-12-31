import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '@brook/contracts';
import { ConversationList } from '../src/pages/conversations/ConversationList';
import { groupConversationsByRecency } from '../src/pages/conversations/conversationSearch';
import type { ProjectSummary } from '../src/types';

const NOW = Date.parse('2026-12-31T12:00:00.000Z');

function project(
  id: string,
  name: string,
  status: ProjectSummary['status'],
): ProjectSummary {
  return {
    id,
    name,
    status,
    path: `/data/projects/${id}`,
    owner: { id: 'owner', display_name: 'Owner' },
    source: { segments: [] },
    createdAt: '2026-12-31T08:00:00.000Z',
    startedAt: null,
    revision: 0,
    corrupt: false,
    agents: [],
    runningAgents: [],
    failedAgents: [],
  };
}

const PROJECTS = {
  alpha: project('prj_a', 'Alpha', 'not_run'),
  beta: project('prj_b', 'Beta', 'running'),
  gamma: project('prj_c', 'Gamma', 'passed'),
  delta: project('prj_d', 'Delta', 'failed'),
  zeta: project('prj_z', 'Zeta', 'running'),
};

function conversation(
  id: string,
  overrides: Partial<ConversationSummary> = {},
): ConversationSummary {
  return {
    id,
    title: `Conversation ${id}`,
    runtime: 'fake',
    target: null,
    projects: [],
    created_at: '2026-12-31T09:00:00.000Z',
    updated_at: '2026-12-31T11:00:00.000Z',
    message_count: 0,
    running: false,
    ...overrides,
  };
}

/** Render the feed with `/api/projects` prefilled (or forced into an error state). */
function renderFeed(
  conversations: ConversationSummary[],
  options: { projects?: ProjectSummary[]; projectsError?: string; groups?: boolean } = {},
): { html: string; client: QueryClient } {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
  });
  if (options.projectsError !== undefined) {
    const query = client.getQueryCache().build(client, { queryKey: ['projects'] });
    query.setState({
      status: 'error',
      error: new Error(options.projectsError),
      fetchStatus: 'idle',
      errorUpdatedAt: NOW,
    });
  } else if (options.projects) {
    client.setQueryData(['projects'], options.projects);
  }
  const groups = options.groups === false ? undefined : groupConversationsByRecency(conversations, NOW);
  const html = renderToStaticMarkup(
    <StaticRouter location="/conversations">
      <QueryClientProvider client={client}>
        <ConversationList
          conversations={conversations}
          activeId={conversations[0]?.id}
          isLoading={false}
          isError={false}
          error={null}
          onNew={() => {}}
          creating={false}
          createError={null}
          onDismissCreateError={() => {}}
          groups={groups}
        />
      </QueryClientProvider>
    </StaticRouter>,
  );
  return { html, client };
}

/** The rendered `<span>` of a feed item's meta row, as raw markup. */
function metaOf(html: string, conversationId: string): string {
  const itemStart = html.indexOf(`href="/conversations/${conversationId}"`);
  expect(itemStart).toBeGreaterThan(-1);
  const metaStart = html.indexOf('conversations-list-meta', itemStart);
  const metaEnd = html.indexOf('conversations-list-target', metaStart);
  return html.slice(metaStart, metaEnd);
}

describe('ConversationList related-project running hint (AC-1 / AC-2 / AC-3)', () => {
  it('shows an icon-only badge for one running related project (AC-1)', () => {
    const target = conversation('conv-list0001', { projects: ['prj_b'] });
    const { html } = renderFeed([target], { projects: Object.values(PROJECTS) });
    const meta = metaOf(html, target.id);
    expect(meta).toContain('title="1 related project is running: Beta"');
    expect(meta).toContain('aria-label="1 related project is running: Beta"');
    expect(meta).toContain(
      'class="badge status-running conversations-list-running conversations-list-project-running"',
    );
    // The badge draws an icon and no running copy: the meta row stays short.
    expect(meta).toContain('conversations-list-running-icon');
    expect(meta).not.toContain('running project<');
    expect(meta).not.toContain('conversations-list-running-count');
    // Only the related-project indicator is shown: the conversation is not running.
    expect(meta).not.toContain('conversations-list-session-running');
  });

  it('counts every running related project and lists their names (AC-2)', () => {
    const target = conversation('conv-list0002', { projects: ['prj_b', 'prj_a', 'prj_z'] });
    const { html } = renderFeed([target], { projects: Object.values(PROJECTS) });
    const meta = metaOf(html, target.id);
    expect(meta).toContain('aria-label="2 related projects are running: Beta, Zeta"');
    // More than one running project is still readable at a glance as an icon + count.
    expect(meta).toContain(
      '<span class="conversations-list-running-count" aria-hidden="true">2</span>',
    );
  });

  it('keeps the conversation running icon apart from the related-project icon', () => {
    const target = conversation('conv-list0003', { projects: ['prj_b'], running: true });
    const { html } = renderFeed([target], { projects: Object.values(PROJECTS) });
    const meta = metaOf(html, target.id);
    expect(meta).toContain(
      'class="badge status-running conversations-list-running conversations-list-session-running"',
    );
    expect(meta).toContain('aria-label="This conversation is running"');
    expect(meta).toContain('conversations-list-running-icon-spin');
    expect(meta).toContain(
      'class="badge status-running conversations-list-running conversations-list-project-running"',
    );
    expect(meta).toContain('aria-label="1 related project is running: Beta"');
    // Both indicators are icon-only: no running copy in the meta row.
    expect(meta).not.toMatch(/>running</);
    expect(meta).not.toContain('running project<');
  });

  it('shows no hint when the related projects are not running (AC-3)', () => {
    const target = conversation('conv-list0004', { projects: ['prj_a', 'prj_c', 'prj_d'] });
    const { html } = renderFeed([target], { projects: Object.values(PROJECTS) });
    expect(metaOf(html, target.id)).not.toContain('conversations-list-project-running');
    expect(html).not.toContain('related project is running');
  });

  it('shows no hint when the conversation has no related project (AC-3)', () => {
    const target = conversation('conv-list0005', { projects: [] });
    const { html } = renderFeed([target], { projects: Object.values(PROJECTS) });
    expect(metaOf(html, target.id)).not.toContain('conversations-list-project-running');
  });

  it('ignores related ids that /api/projects no longer knows (AC-5)', () => {
    const target = conversation('conv-list0006', { projects: ['prj_gone', 'prj_b'] });
    const { html } = renderFeed([target], { projects: Object.values(PROJECTS) });
    expect(metaOf(html, target.id)).toContain('aria-label="1 related project is running: Beta"');
    expect(metaOf(html, target.id)).toContain('Beta');
  });

  it('degrades silently when /api/projects fails (AC-5)', () => {
    const target = conversation('conv-list0007', { projects: ['prj_b'] });
    const { html } = renderFeed([target], { projectsError: 'GET /api/projects 500' });
    const meta = metaOf(html, target.id);
    expect(meta).not.toContain('conversations-list-project-running');
    // The feed still renders the conversation and no error banner bubbles up.
    expect(html).toContain('Conversation conv-list0007');
    expect(html).not.toContain('banner error');
    expect(html).not.toContain('GET /api/projects 500');
  });

  it('degrades silently while /api/projects has not resolved yet (AC-5)', () => {
    const target = conversation('conv-list0008', { projects: ['prj_b'] });
    const { html } = renderFeed([target]);
    expect(metaOf(html, target.id)).not.toContain('conversations-list-project-running');
    expect(html).not.toContain('banner error');
  });
});

describe('ConversationList grouping paths (AC-6)', () => {
  const today = conversation('conv-list0009', { projects: ['prj_b'] });
  const older = conversation('conv-list0010', {
    projects: ['prj_b', 'prj_z'],
    updated_at: '2026-01-01T00:00:00.000Z',
  });

  it('renders the hint in every group of the grouped feed', () => {
    const { html } = renderFeed([today, older], {
      projects: Object.values(PROJECTS),
    });
    expect(html).toContain('conversations-group-label');
    expect(metaOf(html, today.id)).toContain('aria-label="1 related project is running: Beta"');
    expect(metaOf(html, older.id)).toContain(
      'aria-label="2 related projects are running: Beta, Zeta"',
    );
  });

  it('renders the same hint on the ungrouped feed', () => {
    const { html } = renderFeed([today, older], {
      projects: Object.values(PROJECTS),
      groups: false,
    });
    expect(html).not.toContain('conversations-group-label');
    expect(metaOf(html, today.id)).toContain('aria-label="1 related project is running: Beta"');
    expect(metaOf(html, older.id)).toContain(
      'aria-label="2 related projects are running: Beta, Zeta"',
    );
  });
});
