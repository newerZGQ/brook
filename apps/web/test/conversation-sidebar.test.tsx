import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ConversationSidebar } from '../src/pages/conversations/ConversationSidebar';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** 取出样式表里、选择器列表包含 `selector` 的规则声明体。 */
function declarationsFor(selector: string): string[] {
  const bodies: string[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css)) !== null) {
    const selectors = match[1].split(',').map((part) => part.trim().replace(/\s+/g, ' '));
    if (selectors.includes(selector)) bodies.push(match[2]);
  }
  return bodies;
}

function renderCollapsed(): string {
  return renderToStaticMarkup(
    <ConversationSidebar collapsed onCollapsedChange={() => undefined} />,
  );
}

function renderExpanded(overlayOpen = false): string {
  return renderToStaticMarkup(
    <ConversationSidebar
      collapsed={false}
      overlayOpen={overlayOpen}
      onCloseOverlay={overlayOpen ? () => undefined : undefined}
      onCollapsedChange={() => undefined}
    />,
  );
}

describe('收起态右侧边栏的展开按钮不再被拉伸到整屏高 (AC-1)', () => {
  it('收起条改为顶部对齐、水平居中，按钮保留自身高度', () => {
    const bodies = declarationsFor('.conversations-sidebar.collapsed');
    expect(bodies).toHaveLength(1);
    const body = bodies[0].replace(/\s+/g, ' ');
    expect(body).toMatch(/display:\s*flex/);
    expect(body).toMatch(/align-items:\s*flex-start/);
    expect(body).toMatch(/justify-content:\s*center/);
    // 不把唯一子元素藏掉，也不改回纵向拉伸。
    expect(body).not.toMatch(/align-items:\s*stretch/);
    expect(body).not.toMatch(/display:\s*none/);
    expect(body).not.toMatch(/opacity:\s*0/);
    expect(body).not.toMatch(/pointer-events:\s*none/);
  });

  it('44px 收起列与侧栏基础形态保持不变', () => {
    expect(css).toMatch(/--shell-right-collapsed-w:\s*44px/);
    expect(css).toMatch(
      /grid-template-columns:\s*var\(--shell-rail-w\)\s+minmax\(0,\s*1fr\)\s+var\(--shell-right-collapsed-w\)/,
    );
    const base = declarationsFor('.conversations-sidebar')
      .map((body) => body.replace(/\s+/g, ' '))
      .find((body) => /height:\s*100%/.test(body));
    expect(base).toBeTruthy();
    const baseDeclarations = base ?? '';
    expect(baseDeclarations).toMatch(/overflow-y:\s*auto/);
    expect(baseDeclarations).toMatch(/border-left:\s*1px solid var\(--border\)/);
  });

  it('展开按钮是可见、可聚焦的图标按钮，不再用整屏拉伸的文字按钮', () => {
    const html = renderCollapsed();
    expect(html).toContain('class="icon-button"');
    expect(html).not.toContain('sidebar-expand');
    expect(html).not.toContain('class="button small');
    expect(html).not.toContain('‹');
    expect(html).not.toContain('display:none');
    expect(html).not.toContain('disabled');
    expect(html).not.toContain('tabindex="-1"');
  });
});

describe('收起/展开按钮统一为 .icon-button + chevron 图标 (AC-2)', () => {
  it('收起态的展开按钮保留可访问语义并渲染 chevron 图标', () => {
    const html = renderCollapsed();
    expect(html).toContain('class="conversations-sidebar collapsed"');
    expect(html).toContain('aria-label="Expand sidebar"');
    expect(html).toContain('title="Expand sidebar"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="shell-right-panel"');
    expect(html).toContain('type="button"');
    expect(html).toContain('<svg');
    expect(html).toContain('aria-hidden="true"');
    expect(html.match(/<svg/g) ?? []).toHaveLength(1);
  });

  it('展开态的收起按钮是 .icon-button + 向右 chevron，语义不变', () => {
    const html = renderExpanded();
    expect(html).toContain('class="icon-button"');
    expect(html).not.toContain('›');
    expect(html).toContain('aria-label="Collapse sidebar"');
    expect(html).toContain('title="Collapse sidebar"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-controls="shell-right-panel"');
    expect(html).toContain('type="button"');
    expect(html.match(/<svg/g) ?? []).toHaveLength(1);
  });

  it('两个 chevron 的箭头方向相反', () => {
    const collapsedSvg = renderCollapsed().match(/<svg[\s\S]*?<\/svg>/)?.[0];
    const expandedSvg = renderExpanded().match(/<svg[\s\S]*?<\/svg>/)?.[0];
    expect(collapsedSvg).toBeTruthy();
    expect(expandedSvg).toBeTruthy();
    expect(collapsedSvg).not.toBe(expandedSvg);
  });

  it('窄屏抽屉的 Close sidebar 按钮保持原样', () => {
    const html = renderExpanded(true);
    expect(html).toContain('aria-label="Close sidebar"');
    expect(html).toContain('>×<');
    expect(html).not.toContain('aria-label="Collapse sidebar"');
  });
});

describe('删除已无引用的 .sidebar-expand 规则 (AC-3)', () => {
  it('样式表与 TSX 中都不再出现 sidebar-expand', () => {
    expect(css).not.toContain('sidebar-expand');
    expect(renderCollapsed()).not.toContain('sidebar-expand');
    expect(renderExpanded()).not.toContain('sidebar-expand');
    expect(renderExpanded(true)).not.toContain('sidebar-expand');
  });
});
