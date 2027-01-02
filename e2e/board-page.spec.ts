import { expect, test, type Page } from '@playwright/test';
import { boardFixture, inboxPayload, type BoardInboxItem, type BoardProject } from './fixtures/board';

async function mockBoard(
  page: Page,
  fixture: { projects: BoardProject[]; items: BoardInboxItem[] } = boardFixture(),
): Promise<void> {
  await page.route('**/api/projects', (route) =>
    route.fulfill({ json: { projects: fixture.projects } }),
  );
  await page.route('**/api/inbox', (route) =>
    route.fulfill({ json: inboxPayload(fixture.items) }),
  );
}

test('Board is reachable from the More panel and keeps a single page identity', async ({
  page,
}) => {
  await page.goto('/conversations');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  const panel = page.locator('#shell-more-panel');
  await expect(panel).toBeVisible();
  await panel.getByRole('link', { name: 'Board', exact: true }).click();

  await expect(page).toHaveURL(/\/board$/);
  await expect(page.getByRole('heading', { name: 'Board', level: 1 })).toBeVisible();
  await expect(panel).toBeHidden();
  await expect(page.locator('#shell-more-panel a[href="/board"]')).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('the board is a read-only overview with two header actions and no write controls', async ({
  page,
}) => {
  await mockBoard(page);
  await page.goto('/board');
  await expect(page.locator('.board-tile')).toHaveCount(5);

  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('.breadcrumb')).toHaveCount(0);
  const actions = page.locator('.page-actions');
  await expect(actions.locator('.icon-button')).toHaveCount(2);
  await expect(actions.locator('button[aria-label="Refresh"]')).toBeVisible();
  await expect(actions.locator('button[aria-label="Pause live updates"]')).toBeVisible();

  const bodyText = await page.locator('body').innerText();
  for (const word of ['Answer', 'Approve', 'Reject', 'Submit', 'Resume project', 'Pause project', 'Delete']) {
    expect(bodyText, word).not.toMatch(new RegExp(`(^|\\n)${word}(\\n|$)`));
  }
  expect(bodyText).not.toContain('Last updated');
  expect(bodyText).not.toContain('Updated');
});

test('the narrow More sheet reaches Board in two taps', async ({ page }) => {
  await mockBoard(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/conversations');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'More' })
    .getByRole('link', { name: 'Board', exact: true })
    .click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(page.locator('.shell-toolbar-title')).toHaveText('Board');
});

test('summary tiles count the five buckets and always sum to the project total', async ({
  page,
}) => {
  await mockBoard(page);
  await page.goto('/board');
  const tiles = page.locator('.board-tile');
  await expect(tiles).toHaveCount(5);
  await expect(tiles.locator('.board-tile-label')).toHaveText([
    'Needs you',
    'Running',
    'Paused',
    'Not started',
    'Passed',
  ]);
  const counts = (await tiles.locator('.board-tile-count').allTextContents()).map(Number);
  expect(counts).toEqual([2, 2, 1, 1, 1]);
  expect(counts.reduce((total, count) => total + count, 0)).toBe(7);
  await expect(page.locator('.board-tile[data-bucket="needs_you"]')).toHaveAttribute(
    'aria-label',
    'Needs you: 2 projects',
  );
  await expect(page.locator('.board-tile[data-bucket="needs_you"]')).toHaveAttribute(
    'title',
    'Filter: Needs you',
  );
});

test('status filter and search intersect without issuing new requests', async ({ page }) => {
  await mockBoard(page);
  await page.goto('/board');
  await expect(page.locator('.board-row')).toHaveCount(7);

  let projectRequests = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/projects') projectRequests += 1;
  });

  // Filter by Running.
  await page.locator('.board-tile[data-bucket="running"]').click();
  await expect(page.locator('.board-tile[data-bucket="running"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.board-count')).toHaveText('Showing 2 of 7 projects');
  await expect(page.getByRole('button', { name: 'Clear filter' })).toBeVisible();
  await expect(page.locator('.board-group')).toHaveCount(1);

  // Search narrows the filtered set; still no network call.
  const before = projectRequests;
  await page.getByRole('textbox', { name: 'Filter projects' }).fill('pay');
  await expect(page.locator('.board-count')).toHaveText('Showing 1 of 7 projects');
  await expect(page.locator('.board-row-name')).toHaveText(['payments-api']);
  await expect(page.getByRole('button', { name: 'Clear search' })).toBeVisible();
  expect(projectRequests).toBe(before);

  // Clicking the same tile again cancels the bucket filter.
  await page.locator('.board-tile[data-bucket="running"]').click();
  await expect(page.locator('.board-tile[data-bucket="running"]')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(page.getByRole('button', { name: 'Clear filter' })).toHaveCount(0);
  await expect(page.locator('.board-count')).toHaveText('Showing 2 of 7 projects');
  await page.locator('.board-tile[data-bucket="running"]').click();
  await expect(page.locator('.board-tile[data-bucket="running"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Empty intersection.
  await page.getByRole('button', { name: 'Clear filter' }).click();
  await expect(page.locator('.board-count')).toHaveText('Showing 2 of 7 projects');
  await page.locator('.board-tile[data-bucket="paused"]').click();
  await expect(page.locator('.empty-state')).toContainText('No projects match');
  await expect(page.locator('.empty-state')).toContainText(
    'Try another status or clear the search.',
  );
  await expect(page.locator('.board-view-all')).toHaveCount(0);

  // Clear filters restores all groups.
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.locator('.board-group')).toHaveCount(5);
  await expect(page.locator('.board-count')).toHaveText('7 projects');
  await expect(page.getByRole('textbox', { name: 'Filter projects' })).toHaveValue('');
});

test('Clear search empties the field and returns focus to it; tiles toggle with the keyboard', async ({
  page,
}) => {
  await mockBoard(page);
  await page.goto('/board');
  await expect(page.locator('.board-row')).toHaveCount(7);

  const input = page.getByRole('textbox', { name: 'Filter projects' });
  await input.fill('pay');
  await expect(page.locator('.board-row')).toHaveCount(2);
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await expect(page.locator('.board-row')).toHaveCount(7);

  const running = page.locator('.board-tile[data-bucket="running"]');
  await running.focus();
  await page.keyboard.press('Enter');
  await expect(running).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(running).toHaveAttribute('aria-pressed', 'false');
});

test('first load shows a loading status instead of zero counts', async ({ page }) => {
  const fixture = boardFixture();
  await page.route('**/api/projects', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await route.fulfill({ json: { projects: fixture.projects } });
  });
  await page.route('**/api/inbox', (route) =>
    route.fulfill({ json: inboxPayload(fixture.items) }),
  );

  await page.goto('/board');
  await expect(page.getByText('Loading board…')).toBeVisible();
  await expect(page.locator('.board-tile')).toHaveCount(0);
  await expect(page.locator('.empty-state')).toHaveCount(0);
  await expect(page.locator('[role="status"]')).toHaveCount(1);
  await expect(page.locator('[aria-label="Needs you: unavailable"]')).toHaveCount(0);
  await expect(page.locator('.board-livebar')).toHaveCount(0);

  // The board renders once the first fetch resolves.
  await expect(page.locator('.board-tile')).toHaveCount(5, { timeout: 15_000 });
});

test('Pause live updates stays disabled until the first snapshot has real data', async ({
  page,
}) => {
  const fixture = boardFixture();
  await page.route('**/api/projects', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fulfill({ json: { projects: fixture.projects } });
  });
  await page.route('**/api/inbox', (route) =>
    route.fulfill({ json: inboxPayload(fixture.items) }),
  );

  await page.goto('/board');
  const pause = page.getByRole('button', { name: 'Pause live updates' });
  await expect(page.getByText('Loading board…')).toBeVisible();
  // Nothing on screen yet → there is no snapshot to freeze (CR-1).
  await expect(pause).toBeDisabled();

  await expect(page.locator('.board-row')).toHaveCount(7, { timeout: 15_000 });
  await expect(pause).toBeEnabled();

  // Freezing after data arrived keeps the real snapshot: never 0/0/0/0/0.
  await pause.click();
  await expect(page.getByRole('button', { name: 'Resume live updates' })).toBeVisible();
  await expect(page.locator('.board-tile-count')).toHaveText(['2', '2', '1', '1', '1']);
  await expect(page.locator('.empty-state')).toHaveCount(0);
  await expect(page.locator('.board-row')).toHaveCount(7);
});

test('a failing projects fetch shows the retry banner and no tiles or empty state', async ({
  page,
}) => {
  let attempts = 0;
  await page.route('**/api/projects', (route) => {
    attempts += 1;
    return route.fulfill({
      status: 500,
      json: { error: { message: 'projects exploded', code: 'boom' } },
    });
  });
  await page.route('**/api/inbox', (route) =>
    route.fulfill({ json: inboxPayload([]) }),
  );

  await page.goto('/board');
  await expect(page.getByRole('alert')).toContainText('projects exploded');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(page.locator('.board-tile')).toHaveCount(0);
  await expect(page.locator('.empty-state')).toHaveCount(0);
  await expect(page.getByText('Loading board…')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Dismiss' })).toHaveCount(0);

  const before = attempts;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => attempts).toBeGreaterThan(before);
});

test('an inbox failure degrades waiting counts without emptying the board', async ({ page }) => {
  const fixture = boardFixture();
  await page.route('**/api/projects', (route) =>
    route.fulfill({ json: { projects: fixture.projects } }),
  );
  await page.route('**/api/inbox', (route) =>
    route.fulfill({
      status: 500,
      json: { error: { message: 'inbox exploded', code: 'boom' } },
    }),
  );

  await page.goto('/board');
  const needsYou = page.locator('.board-tile[data-bucket="needs_you"]');
  await expect(needsYou).toHaveAttribute('aria-label', 'Needs you: unavailable');
  await expect(needsYou.locator('.board-tile-count')).toHaveText('—');
  await expect(page.getByRole('alert')).toContainText('Items waiting for you are unavailable.');
  await expect(page.locator('.board-waiting')).toHaveCount(0);
  // payroll-sync no longer counts as waiting, so it rejoins the Running bucket.
  await expect(page.locator('.board-tile[data-bucket="running"] .board-tile-count')).toHaveText('3');
  await expect(
    page.locator('.board-group[aria-labelledby="board-group-needs_you"] .board-row-name'),
  ).toHaveText(['failed-build']);
});

test('a dropped stream shows the connection state and keeps the last data', async ({ page }) => {
  await mockBoard(page);
  await page.route('**/api/stream', (route) => route.abort());

  await page.goto('/board');
  await expect(page.locator('.board-row')).toHaveCount(7);
  const badge = page.locator('.board-conn');
  await expect(badge).toHaveAttribute('aria-label', /Connection: (reconnecting|offline)/);
  await expect(page.getByRole('alert')).toContainText('Live updates are unavailable.');
  await expect(page.getByText('Loading board…')).toHaveCount(0);
  // Last data is kept while disconnected.
  await expect(page.locator('.board-row')).toHaveCount(7);

  // Recovery: stop failing the stream and retry from the banner.
  await page.unroute('**/api/stream');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(badge).toHaveAttribute('aria-label', 'Connection: live');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('an empty board shows zero tiles and the No projects yet empty state', async ({ page }) => {
  await page.route('**/api/projects', (route) => route.fulfill({ json: { projects: [] } }));
  await page.route('**/api/inbox', (route) => route.fulfill({ json: inboxPayload([]) }));

  await page.goto('/board');
  await expect(page.locator('.board-tile-count')).toHaveText(['0', '0', '0', '0', '0']);
  await expect(page.locator('.empty-state')).toContainText('No projects yet');
  await expect(page.locator('.empty-state')).toContainText(
    'Projects appear here once they are created.',
  );
  await expect(page.getByRole('link', { name: 'Open Projects' })).toHaveAttribute(
    'href',
    '/projects',
  );
});

test('the board reflows without horizontal scroll at 1440/900/720/390', async ({ page }) => {
  await mockBoard(page);
  for (const width of [1440, 900, 720, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/board');
    await expect(page.locator('.board-tile')).toHaveCount(5);
    const noOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    );
    expect(noOverflow, `width ${width}`).toBe(true);
  }
});

test('the 390×844 first screen keeps the title, connection badge, tiles and first row', async ({
  page,
}) => {
  await mockBoard(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/board');
  await expect(page.locator('.board-tile')).toHaveCount(5);

  await expect(page.locator('.shell-toolbar-title')).toHaveText('Board');
  await expect(page.locator('.board-page h1')).toHaveCount(1);
  const h1Box = await page.locator('.board-page h1').boundingBox();
  expect(h1Box === null || h1Box.width <= 1).toBe(true);

  await expect(page.locator('.board-conn')).toBeVisible();
  await expect(page.locator('.board-last-event')).toContainText(/Last event|No events yet/);
  const tileTops = await page
    .locator('.board-tile')
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top));
  expect(tileTops.filter((top) => top < 844).length).toBeGreaterThanOrEqual(3);
  await expect(page.locator('.board-group-head h2').first()).toBeVisible();
  await expect(page.locator('.board-row').first()).toBeVisible();
});

test('prefers-reduced-motion stops the board animations and disables the toggle', async ({
  page,
}) => {
  await mockBoard(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/board');
  await expect(page.locator('.board-tile')).toHaveCount(5);

  const toggle = page.getByRole('button', { name: 'Reduce motion' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAttribute('title', 'Your system already reduces motion');

  const animations = await page.evaluate(() => {
    const root = document.querySelector('.board-page') as HTMLElement;
    const glyph = document.querySelector('.board-tile-running .board-glyph') as HTMLElement;
    return {
      scan: getComputedStyle(root, '::before').animationName,
      tile: getComputedStyle(glyph).animationName,
      rowIcon: getComputedStyle(
        document.querySelector('.board-row[data-bucket="running"] .board-status-icon') as HTMLElement,
      ).animationName,
    };
  });
  expect(animations.scan).toBe('none');
  expect(animations.tile).toBe('none');
  expect(animations.rowIcon).toBe('none');
});

test('the shared Loading spinner stops under prefers-reduced-motion outside /board (CR-12)', async ({
  page,
}) => {
  // <Loading> is shared by every page: keep /api/projects pending so /projects
  // stays on the loading state, then read the spinner's computed animation.
  await page.route('**/api/projects', () => {
    // Never fulfil: the request stays pending for the duration of the test.
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/projects');

  const spinner = page.locator('.loading-spinner');
  await expect(spinner).toHaveCount(1);
  await expect(spinner).toBeVisible();
  const reduced = await spinner.evaluate((node) => getComputedStyle(node).animationName);
  expect(reduced).toBe('none');

  // The override only kicks in for the preference: otherwise the spinner still spins.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const running = await spinner.evaluate((node) => getComputedStyle(node).animationName);
  expect(running).toBe('loading-spin');
});

test('the shared ErrorBanner actions are laid out globally, not only inside /board (CR-11)', async ({
  page,
}) => {
  await page.goto('/conversations');
  const styles = await page.evaluate(() => {
    const node = document.createElement('span');
    node.className = 'banner-actions';
    document.body.appendChild(node);
    const computed = getComputedStyle(node);
    const result = {
      display: computed.display,
      gap: computed.gap,
      alignItems: computed.alignItems,
    };
    node.remove();
    return result;
  });
  expect(styles).toEqual({ display: 'inline-flex', gap: '8px', alignItems: 'center' });
});

test('the Reduce motion switch persists across reloads', async ({ page }) => {
  await mockBoard(page);
  await page.goto('/board');
  await expect(page.locator('.board-tile')).toHaveCount(5);

  const toggle = page.getByRole('button', { name: 'Reduce motion' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.board-page')).toHaveAttribute('data-motion', 'reduced');
  expect(await page.evaluate(() => localStorage.getItem('brook.board.reduceMotion'))).toBe('1');
  const tileAnimation = await page.evaluate(
    () =>
      getComputedStyle(
        document.querySelector('.board-tile-running .board-glyph') as HTMLElement,
      ).animationName,
  );
  expect(tileAnimation).toBe('none');

  await page.reload();
  await expect(page.locator('.board-tile')).toHaveCount(5);
  await expect(page.locator('.board-page')).toHaveAttribute('data-motion', 'reduced');
  await expect(page.getByRole('button', { name: 'Reduce motion' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('Pause live updates freezes the snapshot and Refresh updates it without resuming', async ({
  page,
}) => {
  await mockBoard(page);
  await page.goto('/board');
  await expect(page.locator('.board-row')).toHaveCount(7);

  await page.getByRole('button', { name: 'Pause live updates' }).click();
  const resume = page.getByRole('button', { name: 'Resume live updates' });
  await expect(resume).toBeVisible();
  await expect(page.locator('.board-data-asof')).toContainText('Updates paused · data as of');

  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(resume).toBeVisible();

  await resume.click();
  await expect(page.getByRole('button', { name: 'Pause live updates' })).toBeVisible();
});

test('the board adds no polling, no new endpoint and no second EventSource', async ({ page }) => {
  const fixture = boardFixture();
  // Empty conversations → the pre-existing conditional poller stays idle.
  await page.route('**/api/conversations', (route) =>
    route.fulfill({ json: { conversations: [] } }),
  );
  await page.route('**/api/projects', (route) =>
    route.fulfill({ json: { projects: fixture.projects } }),
  );
  await page.route('**/api/inbox', (route) =>
    route.fulfill({ json: inboxPayload(fixture.items) }),
  );

  const paths: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) paths.push(url.pathname);
  });

  await page.goto('/board');
  await expect(page.locator('.board-row')).toHaveCount(7);
  const projectCallsAfterLoad = paths.filter((path) => path === '/api/projects').length;
  await page.waitForTimeout(2500);
  const extraProjectCalls =
    paths.filter((path) => path === '/api/projects').length - projectCallsAfterLoad;
  expect(extraProjectCalls).toBeLessThanOrEqual(1);
  expect(paths.filter((path) => path === '/api/stream').length).toBeLessThanOrEqual(1);

  // Only the two pre-existing queries, the one global stream, the shell's
  // conversations feed and the workspace bootstrap call appear.
  const allowed = ['/api/projects', '/api/inbox', '/api/stream', '/api/conversations'];
  const unknown = [...new Set(paths)].filter(
    (path) =>
      !allowed.includes(path) &&
      !path.startsWith('/api/workspaces') &&
      !path.startsWith('/api/deployment'),
  );
  expect(unknown).toEqual([]);
});

test('the four row slots stay aligned across rows regardless of waiting badges', async ({
  page,
}) => {
  await mockBoard(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/board');
  await expect(page.locator('.board-row')).toHaveCount(7);

  for (const selector of ['.board-slot-identity', '.board-slot-status', '.board-slot-meta']) {
    const lefts = await page
      .locator(selector)
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().left));
    expect(lefts.length).toBe(7);
    expect(Math.max(...lefts) - Math.min(...lefts), selector).toBeLessThanOrEqual(2);
  }
  await expect(page.locator('.board-waiting')).toHaveCount(1);
});

test('every interactive control on the 390px board meets the 44px touch target', async ({
  page,
}) => {
  await mockBoard(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/board');
  await expect(page.locator('.board-row')).toHaveCount(7);

  // Trigger the filtered empty state so its Clear filters action is measured too.
  await page.getByRole('textbox', { name: 'Filter projects' }).fill('no-such-project');
  await expect(page.locator('.empty-state')).toContainText('No projects match');

  const measure = () =>
    page.locator('.board-page button, .board-page a[href]').evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          label: `${node.tagName} ${(node.textContent ?? '').trim().slice(0, 24)}`,
          width: rect.width,
          height: rect.height,
        };
      }),
    );

  const boxes = await measure();
  expect(boxes.length).toBeGreaterThan(5);
  for (const box of boxes) {
    expect(box.height, box.label).toBeGreaterThanOrEqual(43.5);
    expect(box.width, box.label).toBeGreaterThanOrEqual(43.5);
  }

  // Empty board: the Open Projects action obeys the same target size.
  await page.unroute('**/api/projects');
  await page.route('**/api/projects', (route) => route.fulfill({ json: { projects: [] } }));
  await page.reload();
  await expect(page.locator('.empty-state')).toContainText('No projects yet');
  const emptyBoxes = await measure();
  for (const box of emptyBoxes) {
    expect(box.height, box.label).toBeGreaterThanOrEqual(43.5);
    expect(box.width, box.label).toBeGreaterThanOrEqual(43.5);
  }
});

test('on a 390px board the two page actions live in the live card, not the header', async ({
  page,
}) => {
  await mockBoard(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/board');
  await expect(page.locator('.board-row')).toHaveCount(7);

  // No actions-only row above the live card: the narrow header renders none.
  await expect(page.locator('.page-actions')).toHaveCount(0);

  const right = page.locator('.board-livebar-right');
  const refresh = right.getByRole('button', { name: 'Refresh', exact: true });
  const pause = right.getByRole('button', { name: 'Pause live updates' });
  await expect(refresh).toBeVisible();
  await expect(pause).toBeVisible();

  // Each action exists once on the page (no duplicate for screen readers).
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Pause live updates' })).toHaveCount(1);

  // Same row as the Reduce motion pill, in the order pill → Refresh → Pause.
  const pillBox = await right.getByRole('button', { name: 'Reduce motion' }).boundingBox();
  const refreshBox = await refresh.boundingBox();
  const pauseBox = await pause.boundingBox();
  expect(pillBox && refreshBox && pauseBox).toBeTruthy();
  const centers = [pillBox!, refreshBox!, pauseBox!].map((box) => box.y + box.height / 2);
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(4);
  expect(refreshBox!.x).toBeGreaterThanOrEqual(pillBox!.x + pillBox!.width);
  expect(pauseBox!.x).toBeGreaterThanOrEqual(refreshBox!.x + refreshBox!.width - 1);

  // The live card is the first visible block: the empty narrow header adds no band.
  const livebarBox = await page.locator('.board-livebar').boundingBox();
  const pageBox = await page.locator('.board-page').boundingBox();
  expect(livebarBox!.y - pageBox!.y).toBeLessThanOrEqual(20);

  // The relocated controls still work: pause freezes, resume restores, refresh refetches.
  await pause.click();
  const resume = right.getByRole('button', { name: 'Resume live updates' });
  await expect(resume).toBeVisible();
  await resume.click();
  await expect(right.getByRole('button', { name: 'Pause live updates' })).toBeVisible();
  await refresh.click();
});

test('on a 390px board without data the two page actions fall back to the header', async ({
  page,
}) => {
  // Never fulfil /api/projects so the board stays in its first-load state.
  await page.route('**/api/projects', () => {});
  await page.route('**/api/inbox', (route) => route.fulfill({ json: inboxPayload([]) }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/board');

  await expect(page.locator('.board-page .loading-spinner')).toBeVisible();
  await expect(page.locator('.board-livebar')).toHaveCount(0);
  const actions = page.locator('.page-actions');
  await expect(actions.locator('.icon-button')).toHaveCount(2);
  await expect(actions.locator('button[aria-label="Refresh"]')).toBeVisible();
  await expect(actions.locator('button[aria-label="Pause live updates"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(1);
});
