import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { InboxItem } from '@brook/contracts';
import { InboxPage } from '../src/pages/InboxPage';
import type { InboxAggregate } from '../src/types';

function actionItem(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: 'prj1:mr-create:action:mr:owner/repo#11',
    projectId: 'prj1',
    projectName: 'Demo Project',
    agentId: 'mr-create',
    agentTitle: 'Create MR',
    kind: 'owner_action_required',
    round: 1,
    title: 'MR #11 等待你审查合并',
    summary: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
    url: 'https://github.com/owner/repo/pull/11',
    createdAt: '2027-01-01T08:30:00.000Z',
    ...overrides,
  };
}

function renderInbox(item: InboxItem): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const inbox: InboxAggregate = {
    schema: 'inbox/v1',
    generated_at: '2027-01-01T09:00:00.000Z',
    items: [item],
  };
  client.setQueryData(['inbox', 'all'], inbox);
  return renderToStaticMarkup(
    <StaticRouter location="/inbox">
      <QueryClientProvider client={client}>
        <InboxPage />
      </QueryClientProvider>
    </StaticRouter>,
  );
}

describe('InboxPage owner_action_required item (AC-7)', () => {
  it('shows the new kind label, title, summary and an external link', () => {
    const html = renderInbox(actionItem());
    expect(html).toContain('Action needed');
    expect(html).toContain('MR #11 等待你审查合并');
    expect(html).toContain('MR #11 已创建，等待你在 GitHub 上审查并合并。');
    expect(html).toContain('href="https://github.com/owner/repo/pull/11"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).toContain(
      'aria-label="Open MR #11 等待你审查合并 (opens in a new tab)"',
    );
    expect(html).toContain('title="Open MR #11 等待你审查合并 (opens in a new tab)"');
    expect(html).toContain('/projects/prj1/agents/mr-create');
  });

  it('truncates the owner request summary to 240 characters like question previews', () => {
    const longSummary = 'S'.repeat(300);
    const html = renderInbox(actionItem({ summary: longSummary }));
    expect(html).toContain(`${'S'.repeat(240)}…`);
    expect(html).not.toContain('S'.repeat(241));
  });

  it('omits the external link when the URL is not http/https', () => {
    const html = renderInbox(actionItem({ url: 'javascript:alert(1)' }));
    expect(html).toContain('Action needed');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('Open link');
  });
});
