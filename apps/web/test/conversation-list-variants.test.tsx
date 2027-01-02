import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '@brook/contracts';
import { ConversationList } from '../src/pages/conversations/ConversationList';
import { groupConversationsByRecency } from '../src/pages/conversations/conversationSearch';

const NOW = Date.parse('2026-12-31T12:00:00.000Z');

const TARGET = {
  kind: 'workflow' as const,
  id: 'quick-feature',
  name: 'quick-feature',
  revision: 5,
};

function conversation(
  id: string,
  overrides: Partial<ConversationSummary> = {},
): ConversationSummary {
  return {
    id,
    title: `Conversation ${id}`,
    runtime: 'fake',
    target: TARGET,
    projects: [],
    created_at: '2026-12-31T09:00:00.000Z',
    updated_at: '2026-12-31T11:00:00.000Z',
    message_count: 0,
    running: false,
    ...overrides,
  };
}

function renderFeed(conversations: ConversationSummary[]): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
  });
  return renderToStaticMarkup(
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
          groups={groupConversationsByRecency(conversations, NOW)}
        />
      </QueryClientProvider>
    </StaticRouter>,
  );
}

/** The rendered target line of one feed item, as raw text. */
function targetTextOf(html: string, conversationId: string): string {
  const itemStart = html.indexOf(`href="/conversations/${conversationId}"`);
  expect(itemStart).toBeGreaterThan(-1);
  const start = html.indexOf('conversations-list-target', itemStart);
  expect(start).toBeGreaterThan(-1);
  const open = html.indexOf('>', start);
  const close = html.indexOf('</span>', open);
  return html.slice(open + 1, close);
}

describe('ConversationList variant suffix (AC-35)', () => {
  it('appends the temporary variant badge copy for one variant', () => {
    const row = conversation('conv-variants0001', {
      variants: [
        {
          id: 'var-1234abcd',
          base: { id: 'quick-feature', name: 'quick-feature', revision: 5 },
          status: 'draft',
        },
      ],
    });
    const html = renderFeed([row]);
    expect(targetTextOf(html, row.id)).toBe(
      'Workflow · quick-feature · temporary variant (based on quick-feature r5)',
    );
  });

  it('lists every variant when the conversation has more than one', () => {
    const row = conversation('conv-variants0002', {
      variants: [
        {
          id: 'var-1234abcd',
          base: { id: 'quick-feature', name: 'quick-feature', revision: 5 },
          status: 'draft',
        },
        {
          id: 'var-5678efgh',
          base: { id: 'bugfix', name: 'bugfix', revision: 11 },
          status: 'saved',
        },
      ],
    });
    const html = renderFeed([row]);
    expect(targetTextOf(html, row.id)).toBe(
      'Workflow · quick-feature · 2 temporary variants (based on quick-feature r5, bugfix r11)',
    );
  });

  it('keeps an unbound conversation readable when it has variants', () => {
    const row = conversation('conv-variants0003', {
      target: null,
      variants: [
        {
          id: 'var-1234abcd',
          base: { id: 'quick-feature', name: 'quick-feature', revision: 5 },
          status: 'draft',
        },
      ],
    });
    const html = renderFeed([row]);
    expect(targetTextOf(html, row.id)).toBe(
      'Unbound · temporary variant (based on quick-feature r5)',
    );
  });

  it('renders the target line verbatim when the conversation has no variants (AC-34)', () => {
    const omitted = conversation('conv-variants0004');
    const empty = conversation('conv-variants0005', { variants: [] });
    const unbound = conversation('conv-variants0006', { target: null });
    const html = renderFeed([omitted, empty, unbound]);
    expect(targetTextOf(html, omitted.id)).toBe('Workflow · quick-feature');
    expect(targetTextOf(html, empty.id)).toBe('Workflow · quick-feature');
    expect(targetTextOf(html, unbound.id)).toBe('Unbound');
    expect(html).not.toContain('temporary variant');
  });
});
