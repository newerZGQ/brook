import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it } from 'vitest';
import { MoreMenu } from '../src/shell/MoreMenu';

function renderMenu(): string {
  return renderToStaticMarkup(
    <StaticRouter location="/conversations">
      <MoreMenu
        open
        modal={false}
        inboxCount={0}
        onClose={() => undefined}
        triggerRef={{ current: null }}
      />
    </StaticRouter>,
  );
}

describe('MoreMenu', () => {
  it('renders the destination groups without a Recent section', () => {
    const html = renderMenu();
    expect(html).not.toContain('Recent');
    expect(html).not.toContain('shell-more-recent');
    expect(html).toContain('Workspace');
    expect(html).toContain('Library');
    expect(html).toContain('System');
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
    expect(hrefs).toEqual([
      '/board',
      '/projects',
      '/triggers',
      '/inbox',
      '/workers',
      '/blueprints',
      '/workflows',
      '/agents',
      '/skills',
      '/mcp',
      '/context',
      '/settings',
    ]);
  });

  it('keeps the footer border but drops the Reset layout button', () => {
    const html = renderMenu();
    expect(html).toContain('shell-more-footer');
    expect(html).not.toContain('Reset layout');
    expect(html).not.toContain('onResetLayout');
  });

  it('does not mark the filter input as the initial focus target', () => {
    const html = renderMenu();
    expect(html).toContain('aria-label="Filter navigation"');
    expect(html).not.toContain('data-panel-autofocus');
    // The panel container accepts programmatic focus instead, so opening More
    // never puts the caret in the filter input (no on-screen keyboard).
    expect(html).toMatch(/id="shell-more-panel"[^>]*tabindex="-1"|tabindex="-1"[^>]*id="shell-more-panel"/);
  });
});
