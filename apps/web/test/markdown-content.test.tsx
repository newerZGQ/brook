import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import remarkGfm from 'remark-gfm';
import { describe, expect, it } from 'vitest';
import type { ConversationDetail } from '@brook/contracts';
import { MarkdownContent } from '../src/markdown-content';
import { remarkProjectLinks } from '../src/remark-project-links';
import { ConversationMessages } from '../src/pages/conversations/ConversationMessages';

function render(node: ReactNode): string {
  return renderToStaticMarkup(<StaticRouter location="/">{node}</StaticRouter>);
}

const ASSISTANT_MARKDOWN = [
  '## 新建的库资产',
  '',
  '**粗体** summary',
  '',
  '- item one',
  '- item two',
  '',
  '```js',
  'const x = 1;',
  '```',
  '',
  '| 列 | 值 |',
  '| --- | --- |',
  '| a | 1 |',
].join('\n');

describe('MarkdownContent (AC-1 / SYM-1)', () => {
  it('renders headings, bold, lists, fenced code and GFM tables instead of raw syntax', () => {
    const html = render(<MarkdownContent text={ASSISTANT_MARKDOWN} />);
    expect(html).toContain('<h2>新建的库资产</h2>');
    expect(html).toContain('<strong>粗体</strong>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<li>item one</li>');
    expect(html).toContain('<pre><code class="language-js">');
    expect(html).toContain('<table>');
    expect(html).toContain('<thead>');
    expect(html).toContain('<tbody>');
    expect(html).not.toContain('## 新建的库资产');
    expect(html).not.toContain('**粗体**');
    expect(html).not.toContain('```');
    expect(html).not.toContain('| --- |');
  });

  it('drops raw HTML and unsafe links (skipHtml + rehype-sanitize)', () => {
    const html = render(
      <MarkdownContent
        text={'<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n[click](javascript:alert(1))'}
      />,
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('javascript:');
  });
});

describe('MarkdownContent GFM tables (AC-2 / SYM-2)', () => {
  it('renders a pipe table with right-aligned column and no literal separator', () => {
    const text = '| Path | Bytes | SHA-256 |\n| --- | ---: | --- |\n| a.md | 1 | x |\n';
    const html = render(<MarkdownContent text={text} />);
    expect(html).toContain('<div class="markdown-table-wrap"><table>');
    expect(html).toContain('<thead>');
    expect(html).toContain('<th>Path</th>');
    expect(html).toContain('<th style="text-align:right">Bytes</th>');
    expect(html).toContain('<th>SHA-256</th>');
    expect(html).toContain('<tbody>');
    expect(html).toContain('<td>a.md</td>');
    expect(html).toContain('<td style="text-align:right">1</td>');
    expect(html).not.toContain('| --- |');
    expect(html).not.toContain('|---:|');
  });
});

describe('MarkdownContent project links (AC-4)', () => {
  it('links plain-text and inline-code /projects/<id> paths', () => {
    const html = render(
      <MarkdownContent
        text={'Open /projects/prj_abc123 or `/projects/prj_abc123` now.'}
        remarkPlugins={[remarkGfm, remarkProjectLinks]}
      />,
    );
    expect(html.match(/<a href="\/projects\/prj_abc123">/g)).toHaveLength(2);
    expect(html).toContain('<a href="/projects/prj_abc123"><code>/projects/prj_abc123</code></a>');
  });

  it('does not link /projects paths inside fenced code blocks', () => {
    const html = render(
      <MarkdownContent
        text={'```\n/projects/prj_abc123\n```'}
        remarkPlugins={[remarkGfm, remarkProjectLinks]}
      />,
    );
    expect(html).not.toContain('<a href="/projects/prj_abc123">');
    expect(html).toContain('<pre><code>/projects/prj_abc123');
  });
});

function makeConversation(messages: ConversationDetail['messages']): ConversationDetail {
  return {
    id: 'conv-test',
    title: 'Test conversation',
    runtime: 'fake',
    model: 'fake-chat',
    target: null,
    projects: [],
    created_at: '2026-12-31T00:00:00.000Z',
    updated_at: '2026-12-31T00:00:00.000Z',
    message_count: messages.length,
    running: false,
    messages,
    open_recommendation: null,
    unanswered: false,
  };
}

describe('ConversationMessages (AC-1 / SYM-1)', () => {
  it('renders assistant messages as Markdown and keeps user messages plain text', () => {
    const html = render(
      <ConversationMessages
        conversation={makeConversation([
          { role: 'user', text: 'Please show **raw** user text', at: '2026-12-31T00:00:00.000Z' },
          { role: 'assistant', text: ASSISTANT_MARKDOWN, at: '2026-12-31T00:00:01.000Z' },
        ])}
      />,
    );
    const assistant = html.slice(html.indexOf('agent-message-assistant'));
    expect(assistant).toContain('agent-message-markdown');
    expect(assistant).toContain('<h2>新建的库资产</h2>');
    expect(assistant).toContain('<strong>粗体</strong>');
    expect(assistant).toContain('<table>');
    expect(assistant).not.toContain('| --- |');
    expect(html).toContain('Please show **raw** user text');
  });
});
