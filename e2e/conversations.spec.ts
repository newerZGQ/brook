import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';

const APP_DATA = path.resolve('tmp/e2e-app-data');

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

test('root redirects to the conversation center with a conversation list', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/conversations$/);
  await expect(page.getByRole('heading', { name: 'Conversations', level: 1 })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Conversations' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Conversation', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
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

test('Component tab lists the 7 component types and read-only details', async ({
  page,
  request,
}) => {
  await request.post('/api/worker-presets', { data: { name: 'alpha' } });
  await page.goto('/conversations');
  await page.getByRole('tab', { name: 'Component', exact: true }).click();

  const typeTabs = page.getByRole('tablist', { name: 'Component types' }).getByRole('tab');
  await expect(typeTabs).toHaveText([
    'Blueprint',
    'Workflow',
    'Agent',
    'Skill',
    'MCP',
    'Context',
    'Worker',
  ]);

  // Agent tab: list rows and detail.
  await page.getByRole('tab', { name: 'Agent', exact: true }).click();
  const agentRow = page.locator('.component-row').filter({ hasText: 'Requirement Intake' });
  await expect(agentRow).toBeVisible();
  await agentRow.click();
  const detail = page.locator('.component-detail');
  await expect(detail).toContainText('Pass method');
  await expect(detail).toContainText('Used by workflows');
  await expect(detail.getByRole('link', { name: 'Open in editor' })).toHaveAttribute(
    'href',
    /\/agents\/requirement-intake$/,
  );

  // Context tab: exactly one singleton entry.
  await page.getByRole('tab', { name: 'Context', exact: true }).click();
  await expect(page.locator('.component-row')).toHaveCount(1);
  await page.locator('.component-row').click();
  await expect(page.locator('.component-detail')).toContainText('App data dir');

  // Worker tab: preset with online state.
  await page.getByRole('tab', { name: 'Worker', exact: true }).click();
  const workerRow = page.locator('.component-row').filter({ hasText: 'alpha' });
  await expect(workerRow).toBeVisible();
  await expect(workerRow).toContainText('Offline');

  // Filtering with no match shows an empty state.
  await page.getByLabel('Filter components').fill('zzz-no-such-component');
  await expect(page.locator('.component-row')).toHaveCount(0);
  await expect(page.getByText('No component matches the current filter.')).toBeVisible();
});

test('sidebar collapse and tab selection persist in localStorage', async ({ page }) => {
  await page.goto('/conversations');
  await page.getByRole('tab', { name: 'Component', exact: true }).click();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Sidebar sections' })).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.getByRole('tab', { name: 'Component', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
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
  await expect(page.locator('.target-card')).toContainText(workflow.name);
  await expect(page.locator('.target-card')).toContainText('Valid');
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

test('Conversation tab shows the conversation status badge (AC-4.6)', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  await page.goto(`/conversations/${conversation.id}`);
  const status = page.locator('section[aria-label="Conversation status"]');
  await expect(status).toBeVisible();
  await expect(status.locator('.badge').first()).toHaveText(/^(Idle|Running)$/);
});

test('invalid workflows are marked Invalid and excluded from the target dropdown (AC-5.3 / AC-4.7)', async ({
  page,
  request,
}) => {
  const brokenId = 'e2e-broken-flow';
  await fs.mkdir(path.join(APP_DATA, 'workflows'), { recursive: true });
  await fs.writeFile(
    path.join(APP_DATA, 'workflows', `${brokenId}.yaml`),
    [
      'schema: workflow-definition/v2',
      `id: ${brokenId}`,
      'name: Broken E2E Flow',
      'revision: 1',
      'agents:',
      '  - missing-agent',
      'edges: []',
      'coordinator:',
      '  agent: fake',
      '  prompt: Diagnose failures.',
      '  timeout_seconds: 30',
      '  budget:',
      '    max_calls: 3',
      '',
    ].join('\n'),
    'utf8',
  );
  const conversation = await createConversationViaApi(request);
  await page.goto(`/conversations/${conversation.id}`);

  // AC-4.7: the dropdown only offers valid targets, and binding a valid one works.
  const select = page.locator('#conversation-target-select');
  await expect(select.locator('option', { hasText: 'Broken E2E Flow' })).toHaveCount(0);
  await expect(select.locator('option', { hasText: 'Requirements Development' })).toHaveCount(1);
  await select.selectOption('workflow:requirements-development');
  await page.getByRole('button', { name: 'Bind', exact: true }).click();
  await expect(page.locator('.target-card')).toContainText('Requirements Development');
  await expect(page.locator('.target-card')).toContainText('Valid');

  // AC-5.3: the invalid workflow is still listed with an Invalid marker and its detail opens.
  await page.getByRole('tab', { name: 'Component', exact: true }).click();
  const brokenRow = page.locator('.component-row').filter({ hasText: 'Broken E2E Flow' });
  await expect(brokenRow).toBeVisible();
  await expect(brokenRow.locator('.badge.status-failed')).toHaveText('Invalid');
  await brokenRow.click();
  const detail = page.locator('.component-detail');
  await expect(detail).toContainText('Broken E2E Flow');
  await expect(detail).toContainText('Invalid');
});

test('an empty component library shows its empty state (AC-5.7)', async ({ page }) => {
  await page.goto('/conversations');
  await page.getByRole('tab', { name: 'Component', exact: true }).click();
  await page.getByRole('tab', { name: 'Blueprint', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No Blueprint components' })).toBeVisible();
  await expect(page.getByText('Nothing is defined in this library yet.')).toBeVisible();
  await expect(page.locator('.banner.error')).toHaveCount(0);
});
