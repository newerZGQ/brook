import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';

const APP_DATA = path.resolve('tmp/e2e-app-data');

async function createConversationViaApi(request: APIRequestContext): Promise<{ id: string }> {
  const response = await request.post('/api/conversations', {
    data: { runtime: 'fake', model: 'fake-chat' },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as { id: string };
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
