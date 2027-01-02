import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const APP_DATA = path.resolve('tmp/e2e-app-data/workspaces/ws_default');

async function createConversationViaApi(
  request: APIRequestContext,
  extra: Record<string, unknown> = {},
): Promise<{ id: string }> {
  const response = await request.post('/api/conversations', {
    data: { runtime: 'fake', model: 'fake-chat', ...extra },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as { id: string };
}

async function appendUserMessage(conversationId: string, text: string): Promise<void> {
  const file = path.join(APP_DATA, 'conversations', conversationId, 'messages.jsonl');
  const message = { role: 'user', text, at: new Date().toISOString() };
  await fs.appendFile(file, `${JSON.stringify(message)}\n`, 'utf8');
}

async function appendMessages(conversationId: string, count: number): Promise<void> {
  const file = path.join(APP_DATA, 'conversations', conversationId, 'messages.jsonl');
  const lines: string[] = [];
  for (let index = 0; index < count; index += 1) {
    lines.push(
      JSON.stringify({
        role: index % 2 === 0 ? 'user' : 'assistant',
        text: `Message ${index}`,
        at: new Date().toISOString(),
      }),
    );
  }
  await fs.appendFile(file, `${lines.join('\n')}\n`, 'utf8');
}

/**
 * Fill a conversation's transcript with a distinctive label so the shell tests
 * never collide with the "Message N" titles a generic transcript seeds.
 */
async function appendMobileTranscript(conversationId: string, turns: number): Promise<void> {
  const file = path.join(APP_DATA, 'conversations', conversationId, 'messages.jsonl');
  const lines: string[] = [];
  for (let index = 0; index < turns; index += 1) {
    lines.push(
      JSON.stringify({
        role: index % 2 === 0 ? 'user' : 'assistant',
        text: `mobile shell transcript ${index}: ${'scroll check '.repeat(6)}`,
        at: new Date().toISOString(),
      }),
    );
  }
  await fs.appendFile(file, `${lines.join('\n')}\n`, 'utf8');
}

async function openMore(page: Page) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'More' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('the shell renders a persistent left rail without the old top bar or footer', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await page.goto(`/conversations/${conversation.id}`);

  await expect(page.locator('#main-nav')).toHaveCount(0);
  await expect(page.locator('.topbar')).toHaveCount(0);
  await expect(page.locator('.app-footer')).toHaveCount(0);
  await expect(page.locator('.nav-toggle')).toHaveCount(0);
  await expect(page.locator('.nav-scrim')).toHaveCount(0);

  await expect(page.getByRole('heading', { name: 'Conversations', level: 1 })).toHaveCount(1);
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Conversation list' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Sidebar' })).toBeVisible();
  await expect(page.locator('section[aria-label="Related projects"]')).toBeVisible();

  const brand = page.locator('.shell-brand').first();
  await expect(brand).toHaveAttribute('href', '/conversations');

  const railBox = await page.getByRole('complementary', { name: 'Conversations' }).boundingBox();
  const mainBox = await page.locator('main').boundingBox();
  const sideBox = await page.getByRole('complementary', { name: 'Sidebar' }).boundingBox();
  expect(railBox).not.toBeNull();
  expect(mainBox).not.toBeNull();
  expect(sideBox).not.toBeNull();
  expect(railBox!.x + railBox!.width).toBeLessThanOrEqual(mainBox!.x + 1);
  expect(mainBox!.x + mainBox!.width).toBeLessThanOrEqual(sideBox!.x + 1);
});

test('the left rail stays available on every route and links back to a conversation', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await appendUserMessage(conversation.id, 'Layout rail check');
  await page.goto('/projects');

  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  const rail = page.getByRole('complementary', { name: 'Conversations' });
  await expect(rail).toBeVisible();
  const item = rail.locator(`.conversations-list-item[href="/conversations/${conversation.id}"]`);
  await expect(item).toBeVisible();
  await item.click();
  await expect(page).toHaveURL(new RegExp(`/conversations/${conversation.id}$`));
  await expect(item).toHaveAttribute('aria-current', 'page');
});

test('the More panel lists the twelve destinations in three groups and highlights the current route', async ({
  page,
}) => {
  await page.goto('/mcp');
  await expect(page.getByRole('heading', { name: 'MCP servers', level: 1 })).toBeVisible();
  const dialog = await openMore(page);

  const hrefs = await dialog.locator('a[href]').evaluateAll((links) =>
    links.map((link) => link.getAttribute('href')),
  );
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
  await expect(dialog.getByRole('heading', { name: 'Workspace' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Library' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'System' })).toBeVisible();

  await expect(dialog.getByRole('link', { name: 'MCP', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  for (const name of [
    'Board',
    'Projects',
    'Triggers',
    'Inbox',
    'Workers',
    'Blueprints',
    'Workflows',
    'Agents',
    'Skills',
    'Context',
    'Settings',
  ]) {
    await expect(dialog.getByRole('link', { name, exact: true })).not.toHaveAttribute(
      'aria-current',
      'page',
    );
  }
});

test('clicking a More destination navigates, closes the panel and resets aria-expanded', async ({
  page,
}) => {
  await page.goto('/conversations');
  const moreButton = page.getByRole('button', { name: 'More', exact: true });
  await expect(moreButton).toHaveAttribute('aria-expanded', 'false');
  const dialog = await openMore(page);
  await expect(moreButton).toHaveAttribute('aria-expanded', 'true');
  await dialog.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'More' })).toHaveCount(0);
  await expect(moreButton).toHaveAttribute('aria-expanded', 'false');
});

test('the More panel stays mounted, closes on Escape and returns focus to the More button', async ({
  page,
}) => {
  await page.goto('/conversations');
  const moreButton = page.getByRole('button', { name: 'More', exact: true });
  const panel = page.locator('#shell-more-panel');
  await expect(panel).toHaveCount(1);
  await expect(panel).toBeHidden();
  await expect(moreButton).toHaveAttribute('aria-controls', 'shell-more-panel');

  await moreButton.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'More' });
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toHaveAttribute('aria-modal', 'true');
  expect(
    await page.evaluate(() => {
      const panelEl = document.getElementById('shell-more-panel');
      return panelEl?.contains(document.activeElement) ?? false;
    }),
  ).toBe(true);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(moreButton).toBeFocused();
  expect(await page.locator('[inert]').count()).toBe(0);
});

test('the More panel is tall enough to show every destination without inner scrolling', async ({
  page,
}) => {
  await page.goto('/conversations');
  const dialog = await openMore(page);

  // The 10 destinations and the workspace switcher footer must all be reachable
  // by looking at the panel, not by scrolling it.
  const metrics = await page.evaluate(() => {
    const panel = document.getElementById('shell-more-panel')!;
    const rect = panel.getBoundingClientRect();
    return {
      scrollHeight: panel.scrollHeight,
      clientHeight: panel.clientHeight,
      top: rect.top,
      bottom: rect.bottom,
      viewportHeight: window.innerHeight,
    };
  });
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight);
  expect(metrics.top).toBeGreaterThanOrEqual(8);
  expect(metrics.bottom).toBeLessThanOrEqual(metrics.viewportHeight);

  await expect(dialog.getByRole('link', { name: 'Settings', exact: true })).toBeInViewport();
  await expect(dialog.locator('.shell-more-footer .shell-workspace-switcher')).toBeInViewport();
});

test('the right sidebar defaults to expanded at 1440 and persists collapse', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await page.goto(`/conversations/${conversation.id}`);
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem('brook.conversations.sidebar.collapsed')),
  ).toBe('1');

  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute(
    'aria-controls',
    'shell-right-panel',
  );
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem('brook.conversations.sidebar.collapsed')),
  ).toBe('0');
});

test('the collapsed sidebar expand button keeps its own height at the top of the rail', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/conversations/${conversation.id}`);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();

  const expandButton = page.getByRole('button', { name: 'Expand sidebar' });
  await expect(expandButton).toBeVisible();
  await expect(expandButton).toHaveAttribute('aria-expanded', 'false');
  await expect(expandButton).toHaveAttribute('aria-controls', 'shell-right-panel');
  await expect(expandButton).toHaveAttribute('title', 'Expand sidebar');

  const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
  const buttonBox = await expandButton.boundingBox();
  const sidebarBox = await sidebar.boundingBox();
  expect(buttonBox).not.toBeNull();
  expect(sidebarBox).not.toBeNull();
  if (!buttonBox || !sidebarBox) return;

  // The button keeps its own height instead of stretching to the sidebar/viewport height.
  expect(buttonBox.height).toBeLessThan(64);
  expect(buttonBox.height).toBeLessThan(sidebarBox.height / 2);
  // Pinned to the top of the 44px collapsed rail and horizontally centered in it.
  expect(buttonBox.y - sidebarBox.y).toBeLessThan(24);
  expect(
    Math.abs(buttonBox.x + buttonBox.width / 2 - (sidebarBox.x + sidebarBox.width / 2)),
  ).toBeLessThanOrEqual(2);
});

test('the More panel closes on an outside click and restores focus', async ({ page }) => {
  await page.goto('/conversations');
  const moreButton = page.getByRole('button', { name: 'More', exact: true });
  const dialog = await openMore(page);
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await expect(dialog).toHaveCount(0);
  await expect(moreButton).toBeFocused();
});

test('the left rail collapses into an icon rail and persists', async ({ page, request }) => {
  const conversation = await createConversationViaApi(request);
  await page.goto(`/conversations/${conversation.id}`);
  await page.getByRole('button', { name: 'Collapse conversations' }).click();

  const rail = page.locator('.shell-rail');
  const box = await rail.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeLessThanOrEqual(64);
  await expect(page.getByRole('button', { name: 'New conversation' })).toHaveAttribute(
    'title',
    'New conversation',
  );
  await expect(page.getByRole('button', { name: 'More', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand conversations' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('brook.shell.leftRail.collapsed'))).toBe(
    '1',
  );

  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand conversations' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand conversations' }).click();
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toBeVisible();

  // The More panel keeps working from the collapsed rail.
  await page.getByRole('button', { name: 'Collapse conversations' }).click();
  const dialog = await openMore(page);
  await expect(dialog.getByRole('link', { name: 'MCP', exact: true })).toBeVisible();
});

test('the conversation list groups entries by recency and only renders non-empty groups', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await page.goto(`/conversations/${conversation.id}`);
  const nav = page.getByRole('navigation', { name: 'Conversation list' });
  await expect(nav.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Older' })).toHaveCount(0);
});

test('the More panel filters destinations and does not track recent visits', async ({ page }) => {
  await page.goto('/conversations');
  const dialog = await openMore(page);
  const filter = dialog.getByLabel('Filter navigation');
  await filter.fill('mcp');
  await expect(dialog.getByRole('link', { name: 'MCP', exact: true })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Projects', exact: true })).toHaveCount(0);
  await filter.fill('zzzz');
  await expect(dialog.getByText('No destinations match.')).toBeVisible();
  await filter.fill('');

  await dialog.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  const settingsDialog = await openMore(page);
  await settingsDialog.getByRole('link', { name: 'MCP', exact: true }).click();
  await expect(page).toHaveURL(/\/mcp$/);

  const mcpDialog = await openMore(page);
  await expect(mcpDialog.getByRole('region', { name: 'Recent destinations' })).toHaveCount(0);
  await expect(mcpDialog.getByRole('heading', { name: 'Recent' })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('brook.shell.more.recent'))).toBeNull();

  // Reset layout was replaced by the workspace switcher in the panel footer.
  await expect(mcpDialog.getByRole('button', { name: 'Reset layout' })).toHaveCount(0);
  await expect(
    mcpDialog.getByRole('button', { name: /Current workspace/ }),
  ).toBeVisible();
  await expect(mcpDialog.getByRole('link', { name: 'MCP', exact: true })).toBeVisible();
});

test('the More panel ignores a legacy recent record and renders no Recent section', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'brook.shell.more.recent',
      JSON.stringify(['/mcp', '/settings']),
    );
  });
  await page.goto('/conversations');
  const dialog = await openMore(page);
  await expect(dialog.getByRole('region', { name: 'Recent destinations' })).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: 'Recent' })).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: 'Workspace' })).toBeVisible();
});

test('the right sidebar is only rendered on conversation routes', async ({ page }) => {
  await page.goto('/projects');
  await expect(page.getByRole('complementary', { name: 'Sidebar' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toHaveCount(0);

  await page.goto('/conversations');
  await expect(
    page.getByText('Select a conversation to see its related projects.'),
  ).toBeVisible();
});

test('at 900px the right sidebar defaults to collapsed and expands without horizontal scrolling', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await page.setViewportSize({ width: 900, height: 1000 });
  await page.goto(`/conversations/${conversation.id}`);
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
});

test('at 720px both sidebars become mutually exclusive drawers', async ({ page, request }) => {
  const conversation = await createConversationViaApi(request);
  await page.setViewportSize({ width: 720, height: 1000 });
  await page.goto(`/conversations/${conversation.id}`);

  const mainBox = await page.locator('main').boundingBox();
  expect(mainBox).not.toBeNull();
  expect(Math.abs(mainBox!.width - 720)).toBeLessThanOrEqual(2);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);

  await expect(page.getByRole('complementary', { name: 'Conversations' })).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Sidebar' })).toHaveCount(0);

  const listButton = page.getByRole('button', { name: 'Conversation list' });
  const sidebarButton = page.getByRole('button', { name: 'Sidebar', exact: true });
  await expect(listButton).toBeVisible();
  await expect(sidebarButton).toBeVisible();
  await expect(listButton).toHaveAttribute('aria-expanded', 'false');

  await listButton.click();
  await expect(listButton).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('dialog', { name: 'Conversations' })).toBeVisible();
  await expect(page.locator('.shell-drawer-scrim')).toHaveCount(1);

  await sidebarButton.click();
  await expect(listButton).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebarButton).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Conversations' })).toHaveCount(0);
  await expect(page.locator('.shell-drawer-scrim')).toHaveCount(1);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Sidebar' })).toHaveCount(0);
  await expect(sidebarButton).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebarButton).toBeFocused();

  await listButton.click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Conversations' })).toHaveCount(0);
  await expect(listButton).toBeFocused();

  await listButton.click();
  await expect(page.getByRole('dialog', { name: 'Conversations' })).toBeVisible();
  await page.locator('.shell-drawer-scrim').click({ position: { x: 700, y: 500 } });
  await expect(page.getByRole('dialog', { name: 'Conversations' })).toHaveCount(0);
  await expect(listButton).toBeFocused();
});

test('at 390px the narrow toolbar sits flush against the top of the viewport on every route', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const toolbar = page.locator('.shell-toolbar');

  for (const path of ['/projects', '/mcp', '/conversations']) {
    await page.goto(path);
    await expect(toolbar).toBeVisible();
    const box = await toolbar.boundingBox();
    expect(box).not.toBeNull();
    // No blank strip above the toolbar: it starts at y = 0 on every route, not only on
    // the conversation routes where `.shell-middle.is-conversation` removes the padding.
    expect(box!.y).toBe(0);
  }
});

test('at 390px the narrow toolbar stays sticky at the top while the route content scrolls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 420 });
  await page.goto('/projects');
  const toolbar = page.locator('.shell-toolbar');
  const toolbarBox = await toolbar.boundingBox();
  expect(toolbarBox).not.toBeNull();
  expect(toolbarBox!.y).toBe(0);

  const outletBox = await page.locator('.shell-outlet').boundingBox();
  expect(outletBox).not.toBeNull();
  // The route content starts below the toolbar instead of being pushed down by a blank band.
  expect(outletBox!.y).toBeGreaterThanOrEqual(toolbarBox!.y + toolbarBox!.height);

  await page.evaluate(() => {
    const outlet = document.querySelector('.shell-outlet');
    if (!outlet) throw new Error('missing .shell-outlet');
    const spacer = document.createElement('div');
    spacer.style.height = '2000px';
    outlet.appendChild(spacer);
    const middle = document.querySelector('.shell-middle');
    if (middle) middle.scrollTop = 400;
  });
  await expect
    .poll(async () => page.evaluate(() => document.querySelector('.shell-middle')?.scrollTop ?? 0))
    .toBeGreaterThan(0);

  const scrolledBox = await toolbar.boundingBox();
  expect(scrolledBox).not.toBeNull();
  expect(scrolledBox!.y).toBe(0);
});

test('at 390px the conversation list drawer opens under the flush toolbar without covering its header', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/projects');
  const toolbar = page.locator('.shell-toolbar');
  const listButton = page.getByRole('button', { name: 'Conversation list' });
  await listButton.click();
  const dialog = page.getByRole('dialog', { name: 'Conversations' });
  await expect(dialog).toBeVisible();

  const toolbarBox = await toolbar.boundingBox();
  const brandBox = await dialog.locator('.shell-brand').boundingBox();
  expect(toolbarBox).not.toBeNull();
  expect(brandBox).not.toBeNull();
  expect(toolbarBox!.y).toBe(0);
  // The drawer header content starts below the toolbar, so the toolbar neither leaves a
  // blank strip above itself nor covers the conversation list's brand row.
  expect(brandBox!.y).toBeGreaterThanOrEqual(toolbarBox!.y + toolbarBox!.height);
});

test('More is a modal sheet at 720px and restores focus to its toolbar trigger', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 1000 });
  await page.goto('/conversations');
  const moreButton = page.getByRole('button', { name: 'More', exact: true });
  await moreButton.click();
  const dialog = page.getByRole('dialog', { name: 'More' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(moreButton).toBeFocused();
});

test('at 720px the toolbar is icon-only and centers the open conversation title', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await appendUserMessage(conversation.id, 'Icon toolbar check');
  await page.setViewportSize({ width: 720, height: 1000 });
  await page.goto(`/conversations/${conversation.id}`);

  const toolbar = page.locator('.shell-toolbar');
  const listButton = page.getByRole('button', { name: 'Conversation list' });
  const sidebarButton = page.getByRole('button', { name: 'Sidebar', exact: true });
  const moreButton = page.getByRole('button', { name: 'More', exact: true });

  // Each trigger keeps its accessible name but shows only an icon.
  for (const button of [listButton, sidebarButton, moreButton]) {
    await expect(button).toBeVisible();
    await expect(button).toHaveText('');
    await expect(button.locator('svg')).toHaveCount(1);
  }

  // The open conversation title sits in the middle of the bar.
  const title = toolbar.locator('.shell-toolbar-title');
  await expect(title).toHaveText('Icon toolbar check');
  const toolbarBox = await toolbar.boundingBox();
  const titleBox = await title.boundingBox();
  expect(toolbarBox).not.toBeNull();
  expect(titleBox).not.toBeNull();
  expect(
    Math.abs(
      titleBox!.x + titleBox!.width / 2 - (toolbarBox!.x + toolbarBox!.width / 2),
    ),
  ).toBeLessThanOrEqual(2);

  // Neither the panel head nor the page heading repeats the title any more, so
  // the transcript starts right under the bar.
  await expect(page.getByRole('heading', { name: 'Icon toolbar check' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Conversations', level: 1 })).toHaveCount(0);
  const messages = await page.locator('.agent-messages').boundingBox();
  expect(messages).not.toBeNull();
  expect(messages!.y - (toolbarBox!.y + toolbarBox!.height)).toBeLessThanOrEqual(32);
});

test('at 390px the conversation page never lets the document scroll or overscroll the toolbar away', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await appendMobileTranscript(conversation.id, 40);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/conversations/${conversation.id}`);

  const toolbar = page.locator('.shell-toolbar');
  await expect(toolbar).toBeVisible();

  // The shell owns the viewport: the document itself cannot scroll or overscroll,
  // and the transcript keeps its drag instead of handing it to the page — a page
  // bounce on a phone carries the toolbar up with it.
  const ownership = await page.evaluate(() => {
    const read = (selector: string, property: 'overflow' | 'overscrollBehavior') =>
      window.getComputedStyle(document.querySelector(selector)!)[property];
    return {
      htmlOverflow: read('html', 'overflow'),
      htmlOverscroll: read('html', 'overscrollBehavior'),
      bodyOverflow: read('body', 'overflow'),
      bodyOverscroll: read('body', 'overscrollBehavior'),
      transcriptOverscroll: read('.agent-messages', 'overscrollBehavior'),
    };
  });
  expect(ownership).toEqual({
    htmlOverflow: 'hidden',
    htmlOverscroll: 'none',
    bodyOverflow: 'hidden',
    bodyOverscroll: 'none',
    transcriptOverscroll: 'contain',
  });

  // Dragging the transcript past its end (wheel first, then a direct document
  // scroll attempt) leaves the document at the top and the toolbar at y = 0.
  await page.locator('.agent-messages').hover();
  await page.mouse.wheel(0, 4000);
  await page.mouse.wheel(0, 4000);
  await page.evaluate(() => window.scrollTo(0, 240));
  const after = await page.evaluate(() => ({
    scrollY: window.scrollY,
    documentScrollable: document.documentElement.scrollHeight > window.innerHeight + 1,
    transcriptScrolled: (document.querySelector('.agent-messages')?.scrollTop ?? 0) > 0,
  }));
  expect(after.scrollY).toBe(0);
  expect(after.documentScrollable).toBe(false);
  expect(after.transcriptScrolled).toBe(true);

  const box = await toolbar.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBe(0);
});

test('at 390px the shell follows the visible viewport so the toolbar survives the soft keyboard', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await appendMobileTranscript(conversation.id, 40);
  await page.setViewportSize({ width: 390, height: 844 });

  // Fake the phone keyboard: only the visual viewport shrinks, the layout
  // viewport (and `100dvh`) stays 844px — what iOS Safari does and what Chrome
  // does without `interactive-widget`.
  await page.addInitScript(() => {
    let height: number | null = null;
    const listeners = new Set<() => void>();
    const viewport = {
      get height() {
        return height ?? window.innerHeight;
      },
      get scale() {
        return 1;
      },
      addEventListener(type: string, listener: () => void) {
        if (type === 'resize') listeners.add(listener);
      },
      removeEventListener(_type: string, listener: () => void) {
        listeners.delete(listener);
      },
    };
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => viewport });
    (window as unknown as { __showKeyboard(next: number | null): void }).__showKeyboard = (next) => {
      height = next;
      for (const listener of listeners) listener();
    };
  });

  await page.goto(`/conversations/${conversation.id}`);
  const meta = await page.locator('meta[name="viewport"]').getAttribute('content');
  expect(meta).toContain('interactive-widget=resizes-content');

  const shellHeight = () => page.locator('.app-shell').evaluate((element) => element.getBoundingClientRect().height);
  await expect.poll(shellHeight).toBe(844);

  // Typing on a phone: the keyboard covers the bottom half of the screen.
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('typing on a phone');
  await page.evaluate(() =>
    (window as unknown as { __showKeyboard(next: number | null): void }).__showKeyboard(480),
  );
  await expect.poll(shellHeight).toBe(480);

  const geometry = await page.evaluate(() => {
    const toolbarBox = document.querySelector('.shell-toolbar')!.getBoundingClientRect();
    const composerBox = document.querySelector('.agent-composer')!.getBoundingClientRect();
    return {
      visibleHeight: window.visualViewport!.height,
      toolbarTop: toolbarBox.top,
      toolbarBottom: toolbarBox.bottom,
      composerBottom: composerBox.bottom,
    };
  });
  // The title bar is fully inside the area the owner can see and the composer is
  // above the keyboard instead of under it.
  expect(geometry.toolbarTop).toBe(0);
  expect(geometry.toolbarBottom).toBeLessThanOrEqual(geometry.visibleHeight);
  expect(geometry.composerBottom).toBeLessThanOrEqual(geometry.visibleHeight + 1);
  await expect(page.locator('.shell-toolbar-title')).toBeVisible();
  await expect(composer).toBeFocused();

  // The keyboard closes: the shell takes the whole viewport again.
  await page.evaluate(() =>
    (window as unknown as { __showKeyboard(next: number | null): void }).__showKeyboard(null),
  );
  await expect.poll(shellHeight).toBe(844);
});

test('the search box filters the loaded conversation list without new requests', async ({
  page,
  request,
}) => {
  const target = await createConversationViaApi(request);
  await appendUserMessage(target.id, 'Zeta layout search');
  const other = await createConversationViaApi(request);
  await appendUserMessage(other.id, 'Omega other item');

  await page.goto(`/conversations/${target.id}`);
  const search = page.getByRole('searchbox', { name: 'Search conversations' });
  await expect(search).toBeVisible();

  let conversationRequests = 0;
  page.on('request', (req) => {
    if (req.method() === 'GET' && new URL(req.url()).pathname === '/api/conversations') {
      conversationRequests += 1;
    }
  });

  await search.fill('zeta');
  const rail = page.getByRole('complementary', { name: 'Conversations' });
  await expect(rail.getByText('Zeta layout search')).toBeVisible();
  await expect(rail.getByText('Omega other item')).toHaveCount(0);
  await page.waitForTimeout(200);
  expect(conversationRequests).toBe(0);

  // Filtering out the active conversation must not change the URL or the panel.
  await search.fill('omega');
  await expect(page).toHaveURL(new RegExp(`/conversations/${target.id}$`));
  await expect(page.getByRole('heading', { name: 'Zeta layout search' })).toBeVisible();

  await search.fill('no-such-conversation-zzz');
  await expect(rail.getByText('No conversations match')).toBeVisible();
  await expect(page.getByRole('button', { name: 'More', exact: true })).toBeVisible();

  await search.fill('');
  await expect(rail.getByText('Zeta layout search')).toBeVisible();
  await expect(rail.getByText('Omega other item')).toBeVisible();
  await expect(
    rail.locator(`.conversations-list-item[href="/conversations/${target.id}"]`),
  ).toHaveAttribute('aria-current', 'page');
});

test('the Inbox pending count appears on More and on the Inbox row', async ({ page }) => {
  const items = [1, 2, 3].map((index) => ({
    id: `item-${index}`,
    projectId: 'prj_x',
    projectName: 'Demo',
    agentId: 'agent_x',
    agentTitle: `Agent ${index}`,
    kind: index === 1 ? 'review_due' : index === 2 ? 'agent_question' : 'draft_ready',
    round: 1,
    createdAt: new Date().toISOString(),
  }));
  await page.route('**/api/inbox', (route) => {
    route.fulfill({
      json: { schema: 'inbox/v1', generated_at: new Date().toISOString(), items },
    });
  });
  await page.goto('/conversations');
  const moreButton = page.getByRole('button', { name: 'More', exact: true });
  await expect(moreButton).toContainText('3');
  await expect(moreButton).toHaveAttribute('aria-describedby', 'shell-more-inbox-count');
  await expect(page.locator('#shell-more-inbox-count')).toHaveText('3 pending');
  const dialog = await openMore(page);
  await expect(dialog.getByRole('link', { name: /Inbox/ })).toContainText('3');
});

test('no Inbox badge is shown for zero items or a failing /api/inbox', async ({ page }) => {
  await page.route('**/api/inbox', (route) => {
    route.fulfill({ json: { schema: 'inbox/v1', generated_at: new Date().toISOString(), items: [] } });
  });
  await page.goto('/conversations');
  await expect(page.getByRole('button', { name: 'More', exact: true })).not.toContainText('3');
  await expect(page.locator('.shell-more-count')).toHaveCount(0);

  await page.unroute('**/api/inbox');
  await page.route('**/api/inbox', (route) => route.fulfill({ status: 500, json: { error: 'boom' } }));
  await page.reload();
  await expect(page.locator('.shell-more-count')).toHaveCount(0);
  await expect(page.locator('.banner.error')).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toBeVisible();
});

test('keyboard shortcuts focus search and toggle the rails, but not while typing', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/conversations/${conversation.id}`);
  await expect(page.getByRole('searchbox', { name: 'Search conversations' })).toBeVisible();
  // Let the shell's mount effects (global listeners) settle before pressing shortcuts.
  await page.waitForTimeout(100);

  await page.keyboard.press('Control+K');
  await expect(page.getByRole('searchbox', { name: 'Search conversations' })).toBeFocused();

  // After focussing the search box the focus is in an editable element, so blur first.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Control+B');
  await expect(page.getByRole('button', { name: 'Expand conversations' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('brook.shell.leftRail.collapsed'))).toBe('1');
  await page.keyboard.press('Control+B');
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toBeVisible();

  await page.keyboard.press('Control+\\');
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await page.keyboard.press('Control+\\');
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

  // Non-conversation routes ignore Ctrl+\.
  await page.goto('/projects');
  await page.keyboard.press('Control+\\');
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toHaveCount(0);

  // Inside the composer, Ctrl+B / Ctrl+\ must not toggle the layout.
  await page.goto(`/conversations/${conversation.id}`);
  const composer = page.getByLabel('Message');
  await composer.click();
  await page.keyboard.press('Control+B');
  await page.keyboard.press('Control+\\');
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  await expect(composer).toBeFocused();
});

test('the workspace switcher at the bottom of More switches workspaces and manages them', async ({
  page,
}) => {
  await page.goto('/conversations');
  const dialog = await openMore(page);
  const trigger = dialog.getByRole('button', { name: /Current workspace/ });
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toHaveAttribute('aria-controls', 'shell-workspace-list');
  // Reset layout no longer exists.
  await expect(dialog.getByRole('button', { name: 'Reset layout' })).toHaveCount(0);

  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const list = dialog.locator('#shell-workspace-list');
  await expect(list).toBeVisible();
  // The current workspace is marked Current and is not clickable.
  await expect(list.locator('.shell-workspace-current-badge')).toHaveText('Current');
  // The last item opens the workspace management page.
  await list.getByRole('button', { name: 'Manage workspaces…' }).click();
  await expect(page).toHaveURL(/\/workspaces$/);
  await expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'More' })).toHaveCount(0);

  // Create a workspace on the management page; it becomes the current workspace.
  const createButton = page.getByRole('button', { name: 'Create workspace' });
  await expect(createButton).toBeDisabled();
  await page.getByPlaceholder('Workspace name').fill('   ');
  await expect(page.getByRole('alert')).toContainText('Name must be 1–60 characters');
  await expect(createButton).toBeDisabled();
  await page.getByPlaceholder('Workspace name').fill('E2E extra workspace');
  await expect(createButton).toBeEnabled();
  await createButton.click();
  await expect(page.getByText('Created workspace E2E extra workspace.')).toBeVisible();
  await expect(page.getByText('It is now the current workspace.')).toBeVisible();

  // Switch back to the default workspace from the More panel list.
  const afterCreateDialog = await openMore(page);
  const afterCreateTrigger = afterCreateDialog.getByRole('button', {
    name: /Current workspace/,
  });
  await expect(afterCreateTrigger).toContainText('E2E extra workspace');
  await expect(afterCreateTrigger).toContainText('(2)');
  await afterCreateTrigger.click();
  const afterCreateList = afterCreateDialog.locator('#shell-workspace-list');
  await afterCreateList.getByRole('button', { name: '默认工作区' }).click();
  await expect(page).toHaveURL(/\/conversations$/);
  await expect(afterCreateDialog).toHaveCount(0);
  await expect(page.locator('.shell-workspace-badge')).toContainText('默认工作区');

  // Delete the extra workspace from the management page (it is not current now).
  const manageDialog = await openMore(page);
  await manageDialog.getByRole('button', { name: /Current workspace/ }).click();
  await manageDialog.getByRole('button', { name: 'Manage workspaces…' }).click();
  await expect(page).toHaveURL(/\/workspaces$/);
  await expect(page.getByRole('button', { name: 'Delete workspace 默认工作区' })).toBeDisabled();
  await page.getByRole('button', { name: 'Delete workspace E2E extra workspace' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete workspace' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('E2E extra workspace');
  await confirm.getByRole('button', { name: 'Delete workspace', exact: true }).click();
  await expect(page.getByText('Deleted workspace E2E extra workspace')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Delete workspace E2E extra workspace' }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete workspace 默认工作区' })).toBeVisible();
});

test('unavailable or invalid storage falls back to the breakpoint defaults', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);

  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('localStorage is unavailable');
      },
    });
  });
  await page.goto(`/conversations/${conversation.id}`);
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toBeVisible();
});

test('an invalid stored flag is treated as no record', async ({ page, request }) => {
  const conversation = await createConversationViaApi(request);
  await page.addInitScript(() => {
    window.localStorage.setItem('brook.conversations.sidebar.collapsed', 'yes');
  });
  await page.goto(`/conversations/${conversation.id}`);
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
});

test('a long conversation scrolls its messages while the composer stays in view', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await appendMessages(conversation.id, 60);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/conversations/${conversation.id}`);

  const composer = page.getByLabel('Message');
  await expect(composer).toBeInViewport();
  const messages = page.locator('.agent-messages').first();
  await expect(messages).toBeVisible();
  expect(
    await messages.evaluate((element) => element.scrollHeight > element.clientHeight),
  ).toBe(true);
  await messages.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(composer).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollHeight <= window.innerHeight + 1,
    ),
  ).toBe(true);
});

test('a failed New conversation shows a dismissible error in the left rail without navigating', async ({
  page,
}) => {
  await page.goto('/conversations');
  await page.route('**/api/conversations', (route) => {
    if (route.request().method() === 'POST') {
      route.fulfill({ status: 500, json: { error: 'cannot create conversation' } });
    } else {
      route.continue();
    }
  });
  const rail = page.getByRole('complementary', { name: 'Conversations' });
  await rail.getByRole('button', { name: 'New conversation' }).click();
  await expect(rail.getByRole('alert')).toBeVisible();
  await expect(rail.getByRole('alert')).toContainText('Request failed');
  await expect(page).toHaveURL(/\/conversations$/);
  await rail.getByRole('button', { name: 'Dismiss' }).click();
  await expect(rail.getByRole('alert')).toHaveCount(0);
});
