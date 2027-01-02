import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConversationsPage } from '../src/pages/conversations/ConversationsPage';
import type { ShellBreakpoint } from '../src/shell/useLayoutPreferences';

let breakpoint: ShellBreakpoint = 'wide';

vi.mock('../src/shell/useLayoutPreferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shell/useLayoutPreferences')>();
  return { ...actual, useShellBreakpoint: () => breakpoint };
});

/** 把会话页挂在一个真正带 outlet context 的路由下做服务端渲染。 */
function renderConversationsPage(path: string, width: ShellBreakpoint): string {
  breakpoint = width;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <StaticRouter location={path}>
        <Routes>
          <Route
            path="/conversations"
            element={
              <Outlet context={{ startNewConversation: () => undefined, creatingNew: false }} />
            }
          >
            <Route index element={<ConversationsPage />} />
            <Route path=":conversationId" element={<ConversationsPage />} />
          </Route>
        </Routes>
      </StaticRouter>
    </QueryClientProvider>,
  );
}

function hasPageHeader(html: string): boolean {
  return html.includes('class="page-header"');
}

function hasConversationsHeading(html: string): boolean {
  return html.includes('<h1>Conversations</h1>');
}

describe('会话页页头只在窄屏空态渲染', () => {
  it('wide 断点下会话页不渲染页头与 Conversations h1（详情与空态）', () => {
    for (const path of ['/conversations', '/conversations/conv_header_check']) {
      const html = renderConversationsPage(path, 'wide');
      expect(hasPageHeader(html)).toBe(false);
      expect(hasConversationsHeading(html)).toBe(false);
    }
  });

  it('compact 断点下会话页不渲染页头与 Conversations h1（详情与空态）', () => {
    for (const path of ['/conversations', '/conversations/conv_header_check']) {
      const html = renderConversationsPage(path, 'compact');
      expect(hasPageHeader(html)).toBe(false);
      expect(hasConversationsHeading(html)).toBe(false);
    }
  });

  it('narrow 断点打开会话时仍隐藏页头', () => {
    const html = renderConversationsPage('/conversations/conv_header_check', 'narrow');
    expect(hasPageHeader(html)).toBe(false);
    expect(hasConversationsHeading(html)).toBe(false);
    expect(html).toContain('class="conversations-page is-detail"');
  });

  it('narrow 断点空态保留页头与 Conversations h1（窄屏工具栏标题来源）', () => {
    const html = renderConversationsPage('/conversations', 'narrow');
    expect(hasPageHeader(html)).toBe(true);
    expect(hasConversationsHeading(html)).toBe(true);
    expect(html).toContain('class="conversations-page"');
  });
});
