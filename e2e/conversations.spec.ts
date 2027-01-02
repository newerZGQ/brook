import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Locator } from '@playwright/test';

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

async function createProjectViaApi(
  request: APIRequestContext,
  name: string,
): Promise<{ id: string; name: string }> {
  const response = await request.post('/api/projects', {
    data: { name, workflowId: 'requirements-development' },
  });
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { project: { id: string; name: string } };
  return body.project;
}

/**
 * Rewrite the `projects:` list of a conversation file directly (new
 * conversations are written without the key). This mirrors `addProjectRef`
 * (append-only ids) without going through a model turn.
 */
async function setConversationProjects(conversationId: string, ids: string[]): Promise<void> {
  const file = path.join(APP_DATA, 'conversations', conversationId, 'conversation.yaml');
  const lines = (await fs.readFile(file, 'utf8')).split('\n');
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (line.startsWith('projects:')) {
      skipping = true;
      continue;
    }
    if (skipping && /^[ \t]+- /.test(line)) continue;
    skipping = false;
    kept.push(line);
  }
  const block = ids.length > 0 ? ['projects:', ...ids.map((id) => `  - ${id}`)] : ['projects: []'];
  await fs.writeFile(file, `${kept.join('\n').trimEnd()}\n${block.join('\n')}\n`, 'utf8');
}

/**
 * Append a long user/assistant transcript straight to `messages.jsonl` so a
 * conversation overflows its transcript viewport without running a model turn.
 */
async function seedTranscript(conversationId: string, label: string, turns: number): Promise<void> {
  const file = path.join(APP_DATA, 'conversations', conversationId, 'messages.jsonl');
  const base = Date.parse('2026-12-31T00:00:00.000Z');
  const lines: string[] = [];
  for (let index = 1; index <= turns; index += 1) {
    const at = new Date(base + index * 1000).toISOString();
    lines.push(
      JSON.stringify({
        role: 'user',
        text: `${label}-${index} question: ${'please review this long transcript '.repeat(4)}`,
        at,
      }),
      JSON.stringify({
        role: 'assistant',
        text: `${label}-${index} answer: ${'details of the review follow here '.repeat(6)}`,
        at,
      }),
    );
  }
  await fs.appendFile(file, `${lines.join('\n')}\n`, 'utf8');
}

/** Distance (px) between the transcript viewport bottom and its scrolled-to position. */
async function transcriptBottomGap(transcript: Locator): Promise<{ gap: number; overflow: number }> {
  return transcript.evaluate((element) => ({
    gap: element.scrollHeight - element.scrollTop - element.clientHeight,
    overflow: element.scrollHeight - element.clientHeight,
  }));
}

test('root redirects to the conversation center with a conversation list', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/conversations$/);
  await expect(page.getByRole('heading', { name: 'Conversations', level: 1 })).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Component', exact: true })).toHaveCount(0);
});

test('New conversation creates a conversation and selects it', async ({ page }) => {
  await page.goto('/conversations');
  const before = await page.locator('.conversations-list-item').count();
  await page.getByRole('button', { name: 'New conversation' }).first().click();
  await expect(page).toHaveURL(/\/conversations\/conv-[a-z0-9]+$/);
  await expect(page.locator('.conversations-list-item')).toHaveCount(before + 1);
});

test('a missing conversation shows the not-found empty state', async ({ page }) => {
  await page.goto('/conversations/conv-doesnotexist');
  await expect(page.getByRole('heading', { name: 'Conversation not found' })).toBeVisible();
});

test('legacy /agent routes redirect to the conversation center', async ({ page }) => {
  await page.goto('/agent');
  await expect(page).toHaveURL(/\/conversations$/);
  await page.goto('/agent/conv-abc12345');
  await expect(page).toHaveURL(/\/conversations\/conv-abc12345$/);
});

test('sidebar collapse persists in localStorage', async ({ page }) => {
  await page.goto('/conversations');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Sidebar sections' })).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Component', exact: true })).toHaveCount(0);
});

test('an open recommendation is restored from disk and can be accepted', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  const workflowResponse = await request.get('/api/components/workflow/requirements-development');
  expect(workflowResponse.ok()).toBeTruthy();
  const workflow = (await workflowResponse.json()) as {
    id: string;
    name: string;
    revision: number;
  };
  const recommendation = {
    id: 'rec-e2e000000001',
    at: new Date().toISOString(),
    status: 'open',
    candidates: [
      {
        kind: 'workflow',
        id: workflow.id,
        name: workflow.name,
        revision: workflow.revision,
        reason: 'Matches the requested review.',
        entry_inputs: [],
        entry_inputs_status: 'ok',
      },
    ],
  };
  await fs.appendFile(
    path.join(APP_DATA, 'conversations', conversation.id, 'recommendations.jsonl'),
    `${JSON.stringify(recommendation)}\n`,
    'utf8',
  );

  await page.goto(`/conversations/${conversation.id}`);
  const card = page.locator('.recommendation-card');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Matches the requested review.');
  await card.getByRole('button', { name: 'Use', exact: true }).click();
  await expect(card).toHaveCount(0);
  const detailResponse = await request.get(`/api/conversations/${conversation.id}`);
  const detail = (await detailResponse.json()) as { target?: { id: string } };
  expect(detail.target?.id).toBe(workflow.id);
});

test('assistant messages render Markdown, tables and project links (AC-1 / AC-4)', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  const project = await createProjectViaApi(request, 'E2E Markdown Link Project');
  const assistantText = [
    '## 新建的库资产',
    '',
    `**粗体** summary: /projects/${project.id} and \`/projects/${project.id}\``,
    '',
    '- item one',
    '- item two',
    '',
    '```js',
    'const x = 1;',
    '```',
    '',
    '| 类型 | id |',
    '| --- | --- |',
    '| workflow | wf-1 |',
  ].join('\n');
  const messagesFile = path.join(APP_DATA, 'conversations', conversation.id, 'messages.jsonl');
  await fs.appendFile(
    messagesFile,
    `${[
      JSON.stringify({ role: 'user', text: 'Please show **raw** input', at: new Date().toISOString() }),
      JSON.stringify({ role: 'assistant', text: assistantText, at: new Date().toISOString() }),
    ].join('\n')}\n`,
    'utf8',
  );

  await page.goto(`/conversations/${conversation.id}`);
  const assistant = page.locator('.agent-message-assistant');
  await expect(assistant.locator('h2')).toHaveText('新建的库资产');
  await expect(assistant.locator('strong')).toHaveText('粗体');
  await expect(assistant.locator('ul li')).toHaveCount(2);
  await expect(assistant.locator('pre code.language-js')).toContainText('const x = 1;');
  const table = assistant.locator('table');
  await expect(table).toBeVisible();
  await expect(table.locator('thead th')).toHaveText(['类型', 'id']);
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(assistant).not.toContainText('| --- |');

  // Table cells have borders and a distinct header background.
  const tableStyle = await table.locator('th').first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { borderStyle: style.borderTopStyle, background: style.backgroundColor };
  });
  expect(tableStyle.borderStyle).toBe('solid');
  expect(tableStyle.background).not.toBe('rgba(0, 0, 0, 0)');

  // /projects/<id> links work in both plain text and inline code.
  const projectLinks = assistant.locator(`a[href="/projects/${project.id}"]`);
  await expect(projectLinks).toHaveCount(2);
  await expect(assistant.locator(`a[href="/projects/${project.id}"] code`)).toHaveText(
    `/projects/${project.id}`,
  );

  // User messages stay plain text.
  const user = page.locator('.agent-message-user');
  await expect(user).toContainText('Please show **raw** input');

  await projectLinks.first().click();
  await page.waitForURL(`**/projects/${project.id}`);
  await expect(page.getByRole('heading', { name: 'E2E Markdown Link Project' })).toBeVisible();
});

test('sidebar Projects lists every project started from the conversation (AC-10.2 / AC-10.4)', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  const first = await createProjectViaApi(request, 'E2E Project One');
  const second = await createProjectViaApi(request, 'E2E Project Two');
  const third = await createProjectViaApi(request, 'E2E Project Three');
  const fourth = await createProjectViaApi(request, 'E2E Project Four');
  await setConversationProjects(conversation.id, [first.id, second.id, third.id, fourth.id]);

  await page.goto(`/conversations/${conversation.id}`);
  const related = page.locator('section[aria-label="Related projects"]');
  const links = related.locator('.conversation-projects .conversation-project-link');
  // All four records are rendered (no slice to the most recent three), newest first.
  await expect(related.locator('.conversation-projects li')).toHaveCount(4);
  await expect(links).toHaveCount(4);
  await expect(links.nth(0)).toContainText('E2E Project Four');
  await expect(links.nth(1)).toContainText('E2E Project Three');
  await expect(links.nth(2)).toContainText('E2E Project Two');
  await expect(links.nth(3)).toContainText('E2E Project One');
  // The whole item (name + status badge) is inside one link.
  await expect(links.nth(0)).toHaveAttribute('href', `/projects/${fourth.id}`);
  await expect(links.nth(0)).toContainText('not_run');
  await expect(links.nth(0).locator('.badge.status-not_run')).toHaveText('not_run');
  // No "view all" / folding control.
  await expect(related.getByRole('button', { name: /view all|show all/i })).toHaveCount(0);
});

test('sidebar Projects renders five projects without a collapse threshold (AC-10.4)', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  const projects: Array<{ id: string; name: string }> = [];
  for (const suffix of ['One', 'Two', 'Three', 'Four', 'Five']) {
    projects.push(await createProjectViaApi(request, `E2E Five ${suffix}`));
  }
  await setConversationProjects(
    conversation.id,
    projects.map((project) => project.id),
  );

  await page.goto(`/conversations/${conversation.id}`);
  const related = page.locator('section[aria-label="Related projects"]');
  await expect(related.locator('.conversation-projects li')).toHaveCount(5);
  for (const project of projects) {
    await expect(related.locator('.conversation-projects')).toContainText(project.name);
  }
  await expect(related.getByText(/view all|show all/i)).toHaveCount(0);
});

test('a project missing from /api/projects shows Unavailable without a link (AC-10.3)', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  const kept = await createProjectViaApi(request, 'E2E Kept Project');
  await setConversationProjects(conversation.id, [kept.id, 'prj_missing']);

  await page.goto(`/conversations/${conversation.id}`);
  const related = page.locator('section[aria-label="Related projects"]');
  const items = related.locator('.conversation-projects li');
  await expect(items).toHaveCount(2);
  const missing = items.filter({ hasText: 'prj_missing' });
  await expect(missing).toContainText('Unavailable');
  await expect(missing.locator('a')).toHaveCount(0);
  const keptLink = related.locator(`.conversation-project-link[href="/projects/${kept.id}"]`);
  await expect(keptLink).toContainText('E2E Kept Project');
  // Nothing bubbles up as a page-level error.
  await expect(page.locator('.banner.error')).toHaveCount(0);
});

test('the conversation project_id stays out of the sidebar Projects list (AC-10.5)', async ({
  page,
  request,
}) => {
  const contextProject = await createProjectViaApi(request, 'E2E Context Project');
  const first = await createProjectViaApi(request, 'E2E Started One');
  const second = await createProjectViaApi(request, 'E2E Started Two');
  const conversation = await createConversationViaApi(request, {
    project_id: contextProject.id,
  });
  await setConversationProjects(conversation.id, [first.id, second.id]);

  await page.goto(`/conversations/${conversation.id}`);
  const related = page.locator('section[aria-label="Related projects"]');
  await expect(related.locator('.conversation-projects li')).toHaveCount(2);
  await expect(related).not.toContainText(contextProject.id);
  await expect(related).toContainText('E2E Started Two');
  await expect(related).toContainText('E2E Started One');
  // AC-2.7 is unchanged: the conversation header still links the context project.
  const headerLink = page.locator(
    `.conversation-head a[href="/projects/${contextProject.id}"]`,
  );
  await expect(headerLink).toBeVisible();
  await expect(headerLink).toContainText(contextProject.id);
});

test('clicking a sidebar project opens the project detail and Back returns (AC-10.6)', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  const project = await createProjectViaApi(request, 'E2E Click Through Project');
  await setConversationProjects(conversation.id, [project.id]);

  await page.goto(`/conversations/${conversation.id}`);
  const link = page.locator('section[aria-label="Related projects"] .conversation-project-link');
  await expect(link).toContainText('E2E Click Through Project');
  await link.click();
  await page.waitForURL(`**/projects/${project.id}`);
  await expect(page.getByRole('heading', { name: 'E2E Click Through Project' })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/conversations/${conversation.id}$`));
  await expect(
    page.locator('section[aria-label="Related projects"] .conversation-project-link'),
  ).toContainText('E2E Click Through Project');
});

test('the sidebar Projects section shows its empty state when no project was started (AC-10.7)', async ({
  page,
  request,
}) => {
  const contextProject = await createProjectViaApi(request, 'E2E Empty State Context');
  const conversation = await createConversationViaApi(request, {
    project_id: contextProject.id,
  });

  await page.goto(`/conversations/${conversation.id}`);
  const related = page.locator('section[aria-label="Related projects"]');
  await expect(related).toContainText(
    'No project has been created or started from this conversation yet.',
  );
  await expect(related.locator('.conversation-projects li')).toHaveCount(0);
  await expect(related).not.toContainText(contextProject.id);
  await expect(page.locator('.banner.error')).toHaveCount(0);
});

test('the right sidebar only shows project information', async ({ page, request }) => {
  const conversation = await createConversationViaApi(request);
  await page.goto(`/conversations/${conversation.id}`);
  const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
  await expect(sidebar.getByRole('tab', { name: 'Component', exact: true })).toHaveCount(0);
  await expect(sidebar.getByRole('heading', { name: 'Execution target' })).toHaveCount(0);
  await expect(sidebar.getByRole('heading', { name: 'Status' })).toHaveCount(0);
  await expect(sidebar.getByRole('heading', { name: 'Pending recommendation' })).toHaveCount(0);
  await expect(sidebar.getByRole('heading', { name: 'Projects' })).toBeVisible();
});

test('a feed item hints when a related project is running (AC-1 / AC-2 / AC-4)', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  const first = await createProjectViaApi(request, 'E2E Running Project One');
  const second = await createProjectViaApi(request, 'E2E Running Project Two');
  await setConversationProjects(conversation.id, [first.id, second.id]);

  // Serve GET /api/projects from the test so project status is deterministic.
  let projects = [
    { id: first.id, name: first.name, status: 'passed' },
    { id: second.id, name: second.name, status: 'passed' },
  ];
  await page.route('**/api/projects', (route) => route.fulfill({ json: { projects } }));

  await page.goto('/conversations');
  const item = page.locator(`.conversations-list-item[href="/conversations/${conversation.id}"]`);
  const badge = item.locator('.conversations-list-project-running');
  // Nothing is running yet: no hint.
  await expect(item).toBeVisible();
  await expect(badge).toHaveCount(0);

  // Reload with both related projects running: the icon badge counts and names them.
  projects = [
    { id: first.id, name: first.name, status: 'running' },
    { id: second.id, name: second.name, status: 'running' },
  ];
  await page.reload();
  await expect(badge).toBeVisible();
  // Icon-only indicator: an icon plus the running count, no running copy.
  await expect(badge.locator('svg')).toHaveCount(1);
  await expect(badge).toHaveText('2');
  await expect(badge).toHaveAttribute(
    'aria-label',
    '2 related projects are running: E2E Running Project One, E2E Running Project Two',
  );
  await expect(badge).toHaveAttribute(
    'title',
    '2 related projects are running: E2E Running Project One, E2E Running Project Two',
  );
  // It is distinguishable from the conversation's own running icon, which is absent.
  await expect(item.locator('.conversations-list-running')).toHaveCount(1);
  await expect(item.locator('.conversations-list-session-running')).toHaveCount(0);

  // Polling: the hint follows project status changes without reloading the page.
  projects = [
    { id: first.id, name: first.name, status: 'passed' },
    { id: second.id, name: second.name, status: 'running' },
  ];
  await expect(badge).toHaveText('');
  await expect(badge).toHaveAttribute(
    'aria-label',
    '1 related project is running: E2E Running Project Two',
  );

  projects = [
    { id: first.id, name: first.name, status: 'passed' },
    { id: second.id, name: second.name, status: 'failed' },
  ];
  await expect(badge).toHaveCount(0);
});

test('the feed still renders when /api/projects fails (AC-5)', async ({ page, request }) => {
  const conversation = await createConversationViaApi(request);
  const project = await createProjectViaApi(request, 'E2E Unavailable Projects');
  await setConversationProjects(conversation.id, [project.id, 'prj_missing']);

  await page.route('**/api/projects', (route) =>
    route.fulfill({
      status: 500,
      json: { error: { code: 'internal', message: 'projects unavailable' } },
    }),
  );

  await page.goto('/conversations');
  const item = page.locator(`.conversations-list-item[href="/conversations/${conversation.id}"]`);
  await expect(item).toBeVisible();
  await expect(item.locator('.conversations-list-project-running')).toHaveCount(0);
  await expect(item.locator('.conversations-list-title')).not.toBeEmpty();
  // The failure is silent: no error banner on the conversation center.
  await expect(page.locator('.banner.error')).toHaveCount(0);
});

test('opening a conversation lands on the newest message (scrolls to the bottom)', async ({
  page,
  request,
}) => {
  const older = await createConversationViaApi(request);
  const newer = await createConversationViaApi(request);
  await seedTranscript(older.id, 'alpha', 30);
  await seedTranscript(newer.id, 'beta', 30);

  await page.goto(`/conversations/${older.id}`);
  const transcript = page.locator('.conversation-messages');
  await expect(transcript.locator('.agent-message')).toHaveCount(60);
  // The transcript overflows its viewport, so the scroll position below is meaningful.
  await expect
    .poll(async () => (await transcriptBottomGap(transcript)).overflow)
    .toBeGreaterThan(200);
  await expect.poll(async () => (await transcriptBottomGap(transcript)).gap).toBeLessThanOrEqual(2);
  await expect(transcript.locator('.agent-message').last()).toContainText('alpha-30 answer');
  await expect(transcript.locator('.agent-message').last()).toBeInViewport();

  // Scrolling up to read earlier messages still works.
  await transcript.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect.poll(async () => (await transcriptBottomGap(transcript)).gap).toBeGreaterThan(200);

  // Clicking another conversation in the rail also opens at that conversation's newest message.
  await page.locator(`.conversations-list-item[href="/conversations/${newer.id}"]`).click();
  await page.waitForURL(`**/conversations/${newer.id}`);
  await expect(transcript.locator('.agent-message').last()).toContainText('beta-30 answer');
  await expect.poll(async () => (await transcriptBottomGap(transcript)).gap).toBeLessThanOrEqual(2);
  await expect(transcript.locator('.agent-message').last()).toBeInViewport();

  // Sending while scrolled up also lands on the newest message instead of staying behind.
  await transcript.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect.poll(async () => (await transcriptBottomGap(transcript)).gap).toBeGreaterThan(200);
  await page.getByLabel('Message').fill('a brand new question');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(transcript.locator('.agent-message').last()).toContainText(
    'Simulated reply to: a brand new question',
  );
  await expect.poll(async () => (await transcriptBottomGap(transcript)).gap).toBeLessThanOrEqual(2);
});

/** Append an open recommendation with `candidates` entries to a conversation. */
async function seedRecommendation(
  request: APIRequestContext,
  conversationId: string,
  candidates: number,
): Promise<void> {
  const workflowResponse = await request.get('/api/components/workflow/requirements-development');
  expect(workflowResponse.ok()).toBeTruthy();
  const workflow = (await workflowResponse.json()) as {
    id: string;
    name: string;
    revision: number;
  };
  const recommendation = {
    id: 'rec-e2e-mobile-001',
    at: new Date().toISOString(),
    status: 'open',
    candidates: Array.from({ length: candidates }, (_, index) => ({
      kind: 'workflow',
      id: workflow.id,
      name: index === 0 ? workflow.name : `${workflow.name} ${index + 1}`,
      revision: workflow.revision,
      reason: `Candidate ${index + 1} for the mobile layout check. ${'Please review the requested workflow. '.repeat(3)}`,
      entry_inputs: [],
      entry_inputs_status: 'ok',
    })),
  };
  await fs.appendFile(
    path.join(APP_DATA, 'conversations', conversationId, 'recommendations.jsonl'),
    `${JSON.stringify(recommendation)}\n`,
    'utf8',
  );
}

/** Append a long-titled unanswered conversation: user, assistant, then a trailing user message. */
async function seedUnansweredLongTitle(conversationId: string): Promise<void> {
  const now = Date.now();
  const messages = [
    {
      role: 'user',
      text: 'Please review the mobile conversation layout and report anything that looks off on a narrow screen',
      at: new Date(now).toISOString(),
    },
    { role: 'assistant', text: 'Here is a recommendation.', at: new Date(now + 1000).toISOString() },
    { role: 'user', text: 'Please suggest a workflow', at: new Date(now + 2000).toISOString() },
  ];
  const file = path.join(APP_DATA, 'conversations', conversationId, 'messages.jsonl');
  await fs.appendFile(file, `${messages.map((message) => JSON.stringify(message)).join('\n')}\n`, 'utf8');
}

test('at 390px the conversation page hides the page title and shows a long title in the toolbar', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await seedTranscript(conversation.id, 'mobile-title', 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/conversations/${conversation.id}`);

  // The page heading is dropped on narrow screens, and the panel head would only
  // repeat the title the narrow toolbar already carries, so both are hidden.
  await expect(page.locator('.conversations-page .page-header')).toBeHidden();
  await expect(page.locator('.conversations-page h1')).toBeHidden();
  await expect(page.locator('.conversation-panel .conversation-head')).toBeHidden();
  await expect(page.locator('.conversation-head h2')).toBeHidden();

  // The narrow toolbar shows the open conversation title instead.
  const title = page.locator('.shell-toolbar-title');
  await expect(title).toBeVisible();
  await expect(title).toContainText('mobile-title-1 question');
  await expect(title).toHaveAttribute('title', /mobile-title-1 question/);

  // The 64-character title stays on one line and is truncated with an ellipsis
  // instead of overflowing the bar or pushing the icon triggers aside.
  const geometry = await title.evaluate((element) => {
    const style = window.getComputedStyle(element);
    const box = (node: Element) => node.getBoundingClientRect();
    const toolbar = box(document.querySelector('.shell-toolbar')!);
    const titleBox = box(element);
    const triggers = [...document.querySelectorAll('.shell-toolbar-trigger')].map((trigger) =>
      box(trigger),
    );
    return {
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      overflow: style.overflow,
      lineHeight: Number.parseFloat(style.lineHeight),
      height: titleBox.height,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      toolbarLeft: toolbar.left,
      toolbarRight: toolbar.right,
      titleLeft: titleBox.left,
      titleRight: titleBox.right,
      triggers: triggers.map((trigger) => ({ left: trigger.left, right: trigger.right })),
      documentScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(geometry.whiteSpace).toBe('nowrap');
  expect(geometry.textOverflow).toBe('ellipsis');
  expect(geometry.overflow).toBe('hidden');
  expect(geometry.lineHeight).toBeGreaterThan(0);
  expect(geometry.height).toBeLessThanOrEqual(geometry.lineHeight * 1.5);
  expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth);
  expect(geometry.titleLeft).toBeGreaterThanOrEqual(geometry.toolbarLeft);
  expect(geometry.titleRight).toBeLessThanOrEqual(geometry.toolbarRight);
  expect(geometry.documentScrollWidth).toBeLessThanOrEqual(geometry.innerWidth);
  expect(geometry.triggers.length).toBeGreaterThan(0);
  for (const trigger of geometry.triggers) {
    expect(trigger.left).toBeGreaterThanOrEqual(geometry.toolbarLeft);
    expect(trigger.right).toBeLessThanOrEqual(geometry.toolbarRight);
    // The title never runs under an icon trigger.
    expect(geometry.titleLeft >= trigger.right || trigger.left >= geometry.titleRight).toBe(true);
  }
});

test('at 1440px the conversation page drops the page header and keeps its single-line title', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await seedTranscript(conversation.id, 'desktop-title', 1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/conversations/${conversation.id}`);

  await expect(page.locator('.conversations-page .page-header')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Conversations', level: 1 })).toHaveCount(0);
  const title = page.locator('.conversation-head h2');
  await expect(title).toBeVisible();
  const metrics = await title.evaluate((element) => {
    const style = window.getComputedStyle(element);
    return {
      height: element.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(style.lineHeight),
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    };
  });
  expect(metrics.height).toBeLessThanOrEqual(metrics.lineHeight + 1);
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 1);
});

test('mobile reminder card and warning banner never push the composer off screen', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await seedRecommendation(request, conversation.id, 3);
  await seedUnansweredLongTitle(conversation.id);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 720, height: 640 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(`/conversations/${conversation.id}`);

    await expect(page.locator('.recommendation-card')).toBeVisible();
    await expect(page.locator('.banner.warning')).toBeVisible();
    await expect(composer).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({
      ratio: 1,
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    const boxes = await page.evaluate(() => {
      const composer = document.querySelector('.agent-composer')!.getBoundingClientRect();
      const transcript = document.querySelector('.agent-messages')!.getBoundingClientRect();
      return {
        composerBottom: composer.bottom,
        transcriptHeight: transcript.height,
        innerHeight: window.innerHeight,
      };
    });
    expect(boxes.transcriptHeight).toBeGreaterThan(0);
    expect(boxes.composerBottom).toBeLessThanOrEqual(boxes.innerHeight + 1);
  }

  // The reminders still leave a working composer on a phone-sized screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/conversations/${conversation.id}`);
  await composer.fill('does the composer still work');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.agent-message').last()).toContainText(
    'Simulated reply to: does the composer still work',
  );
  await expect(composer).toHaveValue('');
});

test('at 390px the open conversation fills the screen width instead of floating in a card', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await seedTranscript(conversation.id, 'mobile-full-bleed', 2);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/conversations/${conversation.id}`);

  const panel = page.locator('.conversations-page.is-detail .conversation-panel');
  await expect(panel).toBeVisible();

  // No page gutter and no card bubble: the panel touches both screen edges.
  const panelBox = await panel.boundingBox();
  const pageBox = await page.locator('.conversations-page').boundingBox();
  expect(panelBox).not.toBeNull();
  expect(pageBox).not.toBeNull();
  expect(panelBox!.x).toBeLessThanOrEqual(0.5);
  expect(panelBox!.width).toBeGreaterThanOrEqual(389);
  expect(pageBox!.x).toBeLessThanOrEqual(0.5);
  expect(pageBox!.width).toBeGreaterThanOrEqual(389);

  const chrome = await panel.evaluate((element) => {
    const style = window.getComputedStyle(element);
    return {
      borderTopWidth: style.borderTopWidth,
      borderLeftWidth: style.borderLeftWidth,
      borderRadius: style.borderTopLeftRadius,
      boxShadow: style.boxShadow,
      marginBottom: style.marginBottom,
    };
  });
  expect(chrome).toEqual({
    borderTopWidth: '0px',
    borderLeftWidth: '0px',
    borderRadius: '0px',
    boxShadow: 'none',
    marginBottom: '0px',
  });

  // The transcript and the composer keep their inner padding and stay inside the viewport.
  const content = await page.evaluate(() => {
    const transcript = document.querySelector('.agent-messages')!.getBoundingClientRect();
    const composer = document.querySelector('.agent-composer')!.getBoundingClientRect();
    const firstMessage = document
      .querySelector('.agent-message')!
      .getBoundingClientRect();
    return {
      transcriptLeft: transcript.left,
      transcriptWidth: transcript.width,
      composerLeft: composer.left,
      composerWidth: composer.width,
      firstMessageLeft: firstMessage.left,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(content.scrollWidth).toBeLessThanOrEqual(content.innerWidth);
  expect(content.transcriptLeft).toBeGreaterThan(0);
  expect(content.composerLeft).toBeGreaterThan(0);
  // Content uses the space the gutters used to waste (390 - 2*12 = 366 was the old card width).
  expect(content.transcriptWidth).toBeGreaterThan(366);
  expect(content.composerWidth).toBeGreaterThan(366);
  expect(content.firstMessageLeft).toBeGreaterThanOrEqual(content.transcriptLeft);
});

test('at 1440px the conversation page keeps its padded card', async ({ page, request }) => {
  const conversation = await createConversationViaApi(request);
  await seedTranscript(conversation.id, 'desktop-card', 1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/conversations/${conversation.id}`);

  const panel = page.locator('.conversation-panel');
  await expect(panel).toBeVisible();
  const panelBox = await panel.boundingBox();
  expect(panelBox).not.toBeNull();
  expect(panelBox!.x).toBeGreaterThan(0);
  const chrome = await panel.evaluate((element) => {
    const style = window.getComputedStyle(element);
    return {
      borderTopWidth: style.borderTopWidth,
      borderRadius: style.borderTopLeftRadius,
      boxShadow: style.boxShadow,
    };
  });
  expect(chrome.borderTopWidth).not.toBe('0px');
  expect(chrome.borderRadius).not.toBe('0px');
  expect(chrome.boxShadow).not.toBe('none');
});
