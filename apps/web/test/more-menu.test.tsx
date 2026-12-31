import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it } from 'vitest';
import { MoreMenu } from '../src/shell/MoreMenu';

describe('MoreMenu', () => {
  it('renders the destination groups without a Recent section', () => {
    const html = renderToStaticMarkup(
      <StaticRouter location="/conversations">
        <MoreMenu
          open
          modal={false}
          inboxCount={0}
          onClose={() => undefined}
          onResetLayout={() => undefined}
          triggerRef={{ current: null }}
        />
      </StaticRouter>,
    );
    expect(html).not.toContain('Recent');
    expect(html).not.toContain('shell-more-recent');
    expect(html).toContain('Workspace');
    expect(html).toContain('Library');
    expect(html).toContain('System');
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
  });
});
