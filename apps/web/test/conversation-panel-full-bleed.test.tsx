import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it } from 'vitest';
import { ConversationsPage } from '../src/pages/conversations/ConversationsPage';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);
// Only the plain mobile block, not combined queries such as
// `@media (max-width: 760px), (pointer: coarse)`.
const MOBILE_MEDIA_PATTERN = /@media \(max-width: 760px\)\s*\{/g;

/** 从样式表里取出所有纯 `@media (max-width: 760px)` 块的位置与块体（花括号配对，支持嵌套）。 */
function mobileMediaRanges(): Array<{ start: number; end: number; body: string }> {
  const ranges: Array<{ start: number; end: number; body: string }> = [];
  const pattern = new RegExp(MOBILE_MEDIA_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css)) !== null) {
    const open = css.indexOf('{', match.index);
    let depth = 0;
    for (let cursor = open; cursor < css.length; cursor += 1) {
      if (css[cursor] === '{') depth += 1;
      else if (css[cursor] === '}') {
        depth -= 1;
        if (depth === 0) {
          ranges.push({ start: match.index, end: cursor + 1, body: css.slice(open + 1, cursor) });
          pattern.lastIndex = cursor + 1;
          break;
        }
      }
    }
  }
  return ranges;
}

/** 从样式表里取出所有纯 `@media (max-width: 760px)` 的块体。 */
function mobileMediaBlocks(): string[] {
  return mobileMediaRanges().map((range) => range.body);
}

/** 去掉所有纯 `@media (max-width: 760px)` 块后剩下的样式（桌面基础规则与其他媒体查询）。 */
function outsideMobileMedia(): string {
  let rest = '';
  let cursor = 0;
  for (const range of mobileMediaRanges()) {
    rest += css.slice(cursor, range.start);
    cursor = range.end;
  }
  return rest + css.slice(cursor);
}

/** 取出某段样式里、选择器列表包含 `selector` 的规则声明。 */
function declarationsFor(source: string, selector: string): string[] {
  const bodies: string[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const selectors = match[1].split(',').map((part) => part.trim().replace(/\s+/g, ' '));
    if (selectors.includes(selector)) bodies.push(match[2]);
  }
  return bodies;
}

/** 把会话页挂在一个真正带 outlet context 的路由下渲染（服务端渲染，窄屏判断回落为宽屏）。 */
function renderConversationsPage(path: string): string {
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

describe('会话详情页手机端占满屏幕宽度（去掉外部气泡）', () => {
  it('760px 块内会话详情去掉页面左右留白', () => {
    const page = mobileMediaBlocks().flatMap((block) =>
      declarationsFor(block, '.conversations-page.is-detail'),
    );
    expect(page).toHaveLength(1);
    expect(page[0]).toMatch(/padding:\s*0/);
  });

  it('760px 块内会话详情的面板卡片去掉边框、圆角、阴影和外边距', () => {
    const panel = mobileMediaBlocks().flatMap((block) =>
      declarationsFor(block, '.conversations-page.is-detail .conversation-panel.card'),
    );
    expect(panel).toHaveLength(1);
    expect(panel[0]).toMatch(/border:\s*0/);
    expect(panel[0]).toMatch(/border-radius:\s*0/);
    expect(panel[0]).toMatch(/box-shadow:\s*none/);
    expect(panel[0]).toMatch(/margin:\s*0/);
    // 只收紧内边距，不把内容贴到屏幕边缘。
    expect(panel[0]).toMatch(/padding:\s*\d+px/);
  });

  it('桌面端仍然是带留白的卡片：基础规则不变且 760px 块外没有 is-detail 规则', () => {
    const outside = outsideMobileMedia();
    expect(declarationsFor(outside, '.conversations-page')).toEqual(
      expect.arrayContaining([expect.stringMatching(/padding:\s*16px 20px 0/)]),
    );
    expect(outside).not.toContain('.conversations-page.is-detail');
    const card = declarationsFor(outside, '.card');
    expect(card.some((body) => /border:\s*1px solid var\(--border\)/.test(body))).toBe(true);
    expect(card.some((body) => /box-shadow:\s*var\(--shadow\)/.test(body))).toBe(true);
  });
});

describe('is-detail 只在打开具体会话时出现', () => {
  it('会话详情路由的容器带 is-detail 类', () => {
    const html = renderConversationsPage('/conversations/conv_full_bleed');
    expect(html).toContain('class="conversations-page is-detail"');
  });

  it('没有打开会话时容器不带 is-detail，列表/空态仍用带留白的卡片', () => {
    const html = renderConversationsPage('/conversations');
    expect(html).toContain('class="conversations-page"');
    expect(html).not.toContain('is-detail');
  });
});
