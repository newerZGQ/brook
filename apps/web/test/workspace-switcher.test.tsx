import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it } from 'vitest';
import { MoreMenu } from '../src/shell/MoreMenu';

function renderMenu(modal: boolean): string {
  return renderToStaticMarkup(
    <StaticRouter location="/conversations">
      <MoreMenu
        open
        modal={modal}
        inboxCount={0}
        onClose={() => undefined}
        onResetLayout={() => undefined}
        triggerRef={{ current: null }}
      />
    </StaticRouter>,
  );
}

describe('More panel workspace switcher (FR-11)', () => {
  it('AC-38 / AC-41: shows the current workspace row and the switch entry in both layouts', () => {
    for (const modal of [false, true]) {
      const html = renderMenu(modal);
      expect(html).toContain('Current workspace');
      expect(html).toContain('Switch workspace…');
      // The existing navigation group headings stay untouched.
      expect(html).toContain('Workspace');
      expect(html).toContain('Library');
      expect(html).toContain('System');
      // No new navigation links were injected into the destination list.
      const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
      expect(hrefs).toEqual([
        '/projects',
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
    }
  });

  it('AC-42: the switcher lives inside the dialog so the modal keeps Esc and focus handling', () => {
    const html = renderMenu(true);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('shell-workspace-switcher');
    expect(html).toContain('aria-label="Current workspace"');
  });
});
