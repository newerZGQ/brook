import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspacesPage } from '../src/pages/WorkspacesPage';
import { deleteWorkspace, loadWorkspaceState, workspaceState } from '../src/workspace';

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

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    text: async () => JSON.stringify(data),
  } as unknown as Response;
}

async function seedState(): Promise<void> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => jsonResponse({ workspace: WORKSPACES[0], workspaces: WORKSPACES })),
  );
  await loadWorkspaceState(true);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderPage(): string {
  return renderToStaticMarkup(
    <StaticRouter location="/workspaces">
      <WorkspacesPage />
    </StaticRouter>,
  );
}

describe('WorkspacesPage', () => {
  it('renders the create form with the name field and asset source options', async () => {
    await seedState();
    const html = renderPage();
    expect(html).toContain('<h1>Workspaces</h1>');
    expect(html).toContain('Create workspace');
    expect(html).toContain('placeholder="Workspace name"');
    expect(html).toContain('Empty workspace');
    expect(html).toContain('Copy assets from 默认工作区');
    expect(html).toContain('Copy assets from Workspace B');
    expect(html).toContain('Create workspace');
  });

  it('keeps Create workspace disabled until a valid name is entered', async () => {
    await seedState();
    const html = renderPage();
    // Empty name (1–60 characters required): the submit button starts disabled
    // and the validation alert is only shown after the field was touched.
    expect(html).toMatch(/<button[^>]*class="button primary"[^>]*disabled=""[^>]*>Create workspace</);
    expect(html).not.toContain('Name must be 1–60 characters');
  });

  it('lists every workspace and blocks deleting the current workspace', async () => {
    await seedState();
    const html = renderPage();
    expect(html).toContain('默认工作区');
    expect(html).toContain('Workspace B');
    expect(html).toContain('<code>ws_default</code>');
    expect(html).toContain('<code>ws_b</code>');
    expect(html).toContain('Current');
    expect(html).toContain('The current workspace cannot be deleted.');
    // The current workspace delete button is disabled; the other one is enabled.
    expect(html).toMatch(
      /<button[^>]*aria-label="Delete workspace 默认工作区"[^>]*disabled=""/,
    );
    expect(html).toMatch(
      /<button[^>]*aria-label="Delete workspace Workspace B"(?![^>]*disabled)[^>]*>/,
    );
    expect(html).not.toContain('Reset layout');
  });

  it('client deleteWorkspace sends DELETE and refreshes the workspace list', async () => {
    await seedState();
    const fetchMock = vi.fn(async () =>
      jsonResponse({ current: 'ws_default', workspaces: [WORKSPACES[0]] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await deleteWorkspace('ws_b');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/deployment/workspaces/ws_b');
    expect(init.method).toBe('DELETE');
    expect(init.body).toBe('{}');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(workspaceState().workspaces.map((item) => item.id)).toEqual(['ws_default']);
    expect(workspaceState().workspace?.id).toBe('ws_default');
  });

  it('client deleteWorkspace surfaces the server error and keeps the list unchanged', async () => {
    await seedState();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { error: { code: 'bad_request', message: 'cannot delete the current workspace' } },
          400,
        ),
      ),
    );
    await expect(deleteWorkspace('ws_default')).rejects.toThrow(
      /cannot delete the current workspace/,
    );
    expect(workspaceState().workspaces.map((item) => item.id)).toEqual(['ws_default', 'ws_b']);
  });
});
