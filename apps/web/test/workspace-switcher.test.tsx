import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoreMenu } from '../src/shell/MoreMenu';
import { loadWorkspaceState } from '../src/workspace';

const WORKSPACES = [
  {
    id: 'ws_default',
    name: '默认工作区',
    status: 'active',
    createdAt: '2027-01-01T00:00:00.000Z',
    current: true,
  },
  {
    id: 'ws_b',
    name: 'Workspace B',
    status: 'active',
    createdAt: '2027-01-02T00:00:00.000Z',
    current: false,
  },
];

async function seedState(workspaces = WORKSPACES): Promise<void> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          workspace: workspaces.find((workspace) => workspace.current) ?? workspaces[0],
          workspaces,
        }),
    })),
  );
  await loadWorkspaceState(true);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderMenu(modal: boolean): string {
  return renderToStaticMarkup(
    <StaticRouter location="/conversations">
      <MoreMenu
        open
        modal={modal}
        inboxCount={0}
        onClose={() => undefined}
        triggerRef={{ current: null }}
      />
    </StaticRouter>,
  );
}

describe('More panel workspace switcher at the panel footer', () => {
  it('shows the current workspace and count in the footer for both layouts', async () => {
    await seedState();
    for (const modal of [false, true]) {
      const html = renderMenu(modal);
      const footerIndex = html.indexOf('shell-more-footer');
      expect(footerIndex).toBeGreaterThan(-1);
      // The switcher sits inside the footer, after the destination groups.
      const switcherIndex = html.indexOf('shell-workspace-switcher');
      expect(switcherIndex).toBeGreaterThan(footerIndex);
      expect(switcherIndex).toBeGreaterThan(html.indexOf('/settings'));
      expect(html).toContain('Current workspace');
      expect(html).toContain('默认工作区');
      expect(html).toContain('(2)');
      // Reset layout is gone.
      expect(html).not.toContain('Reset layout');
      // The existing navigation groups and href order are untouched.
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
    }
  });

  it('is a disclosure: the trigger controls a list that stays mounted while collapsed', async () => {
    await seedState();
    const html = renderMenu(false);
    expect(html).toMatch(
      /<button[^>]*class="shell-workspace-trigger"[^>]*aria-expanded="false"[^>]*aria-controls="shell-workspace-list"/,
    );
    // aria-controls target exists in the DOM and is hidden while collapsed.
    expect(html).toMatch(/id="shell-workspace-list"[^>]*hidden=""/);
  });

  it('lists workspaces with the current one disabled and the management item last', async () => {
    await seedState();
    const html = renderMenu(false);
    const currentOption = html.indexOf('默认工作区');
    const otherOption = html.indexOf('Workspace B');
    const manageItem = html.indexOf('Manage workspaces…');
    expect(currentOption).toBeGreaterThan(-1);
    expect(otherOption).toBeGreaterThan(currentOption);
    expect(manageItem).toBeGreaterThan(otherOption);
    // The current workspace is marked Current and cannot be clicked.
    expect(html).toMatch(
      /<button[^>]*class="shell-workspace-option"[^>]*aria-current="true"[^>]*disabled=""[^>]*>/,
    );
    expect(html).toContain('>Current</span>');
    // Other workspaces stay clickable.
    expect(html).toMatch(/<button[^>]*class="shell-workspace-option"(?![^>]*disabled)[^>]*>/);
    // The management item is a button (not a link), so the More panel keeps its twelve hrefs.
    expect(html).toMatch(/<button[^>]*class="shell-workspace-option shell-workspace-manage"[^>]*>/);
    expect(html).not.toContain('href="/workspaces"');
  });

  it('keeps workspace creation out of the More panel', async () => {
    await seedState();
    const html = renderMenu(false);
    expect(html).not.toContain('New workspace');
    expect(html).not.toContain('New workspace name');
    expect(html).not.toContain('Copy assets from');
    expect(html).not.toContain('>Create<');
  });

  it('the switcher lives inside the dialog so the modal keeps Esc and focus handling', async () => {
    await seedState();
    const html = renderMenu(true);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('shell-workspace-switcher');
  });

  it('renders a placeholder when no workspace list is loaded yet', async () => {
    await seedState([]);
    const html = renderMenu(false);
    expect(html).toContain('Current workspace');
    expect(html).toContain('—');
    expect(html).toContain('(0)');
    // The management entry stays available even when the list is empty.
    expect(html).toContain('Manage workspaces…');
  });
});
