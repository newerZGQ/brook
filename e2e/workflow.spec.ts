import { Buffer } from 'node:buffer';
import { expect, test } from '@playwright/test';

async function uploadFile(
  page: import('@playwright/test').Page,
  projectId: string,
  file: { name: string; content: string },
): Promise<void> {
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes(`/api/projects/${projectId}/files`) &&
      response.request().method() === 'POST',
  );
  await page.locator('input[type=file]').setInputFiles({
    name: file.name,
    mimeType: 'text/markdown',
    buffer: Buffer.from(file.content),
  });
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
}

test('Requirements Development end-to-end through the UI', async ({ page }) => {
  await page.goto('/projects');
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Project name').fill('E2E Payments PRD');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/projects\/prj_/);
  const projectId = new URL(page.url()).pathname.split('/').pop()!;

  await page.getByRole('button', { name: 'Start project' }).click();
  await expect(page.getByRole('button', { name: 'Start project' })).toHaveCount(0);

  await page.getByRole('link', { name: 'Files', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Files', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: /inputs\// }).click();
  await uploadFile(page, projectId, {
    name: 'requirement-notes.md',
    content: '# Requirements\nPayments are required.',
  });
  await page.goto(`/projects/${projectId}/files`);
  await page.getByRole('button', { name: 'New text file' }).click();
  await page.getByLabel('Workspace-relative path').fill('artifacts/requirement-brief.md');
  await page.getByLabel('Initial content').fill('# Requirement Brief\nShort brief.');
  await page.getByRole('button', { name: 'Create file' }).click();

  await page.goto(`/projects/${projectId}/agents/requirement-intake`);
  const submit = page.getByRole('button', { name: 'Submit', exact: true });
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  await submit.click();

  await page.goto(`/projects/${projectId}/agents/prd-review`);
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeEnabled({ timeout: 30_000 });
  await approve.click();

  await page.goto(`/projects/${projectId}/agents/technical-review`);
  await expect(approve).toBeEnabled({ timeout: 30_000 });
  await approve.click();

  await page.goto(`/projects/${projectId}/agents/final-approval`);
  await expect(approve).toBeEnabled({ timeout: 30_000 });
  await approve.click();

  await page.goto(`/projects/${projectId}`);
  const projectStatus = page
    .locator('.stat-card')
    .filter({ hasText: 'Project status' })
    .locator('.badge');
  await expect(projectStatus).toHaveText('Passed', { timeout: 15_000 });

  // Review record files are generated and can be previewed read-only.
  await page.goto(`/projects/${projectId}/files?dir=records`);
  const recordFile = page.getByRole('button', { name: 'technical-review.md' });
  await expect(recordFile).toBeVisible({ timeout: 15_000 });
  await recordFile.click();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Review record — Technical Review' }),
  ).toBeVisible();
  await expect(page.getByText('Approved').first()).toBeVisible();
  const previewTable = page.locator('.markdown-body table');
  await expect(previewTable).toBeVisible();
  await expect(previewTable.locator('thead th').first()).toHaveText('Path');
  await expect(previewTable.locator('tbody tr').first()).toBeVisible();
  await expect(page.locator('.markdown-body')).not.toContainText('| --- |');

  // Manual retry is available from any passed agent; cancel for this test.
  await page.goto(`/projects/${projectId}/agents/prd-draft`);
  await page.getByRole('button', { name: 'Retry from this agent…' }).click();
  await expect(page.getByRole('heading', { name: 'Retry from this agent' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Retry from this agent' })).toHaveCount(0);

  await page.goto('/inbox');
  await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  await expect(page.getByText('Inbox is empty')).toBeVisible();
});

test('Markdown preview renders GFM tables with styles and mobile scroll (AC-2 / AC-3)', async ({
  page,
  request,
}) => {
  const projectResponse = await request.post('/api/projects', {
    data: { name: 'E2E Table Preview', workflowId: 'requirements-development' },
  });
  expect(projectResponse.ok()).toBeTruthy();
  const { project } = (await projectResponse.json()) as { project: { id: string } };
  const content = [
    '# Table preview',
    '',
    '| Path | Bytes | SHA-256 |',
    '|---|---:|---|',
    '| `a.md` | 1 | `abc` |',
    '| `b.md` | 2 | `def` |',
  ].join('\n');
  const createResponse = await request.post(`/api/projects/${project.id}/files`, {
    data: { path: 'notes/table.md', content },
  });
  expect(createResponse.ok()).toBeTruthy();

  await page.goto(`/projects/${project.id}/files?path=notes/table.md`);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  const body = page.locator('.markdown-body');
  const table = body.locator('table');
  await expect(table).toBeVisible();
  await expect(table.locator('thead th')).toHaveText(['Path', 'Bytes', 'SHA-256']);
  await expect(table.locator('thead th').nth(1)).toHaveCSS('text-align', 'right');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(body).not.toContainText('| --- |');

  const headerStyle = await table.locator('thead th').first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { borderStyle: style.borderTopStyle, background: style.backgroundColor };
  });
  expect(headerStyle.borderStyle).toBe('solid');
  expect(headerStyle.background).not.toBe('rgba(0, 0, 0, 0)');

  await page.setViewportSize({ width: 760, height: 1000 });
  const mobile = await page.evaluate(() => {
    const wrap = document.querySelector('.markdown-table-wrap') as HTMLElement | null;
    return {
      wrapOverflowX: wrap ? getComputedStyle(wrap).overflowX : null,
      pageScrollWidth: document.documentElement.scrollWidth,
      pageClientWidth: document.documentElement.clientWidth,
    };
  });
  expect(mobile.wrapOverflowX).toBe('auto');
  expect(mobile.pageScrollWidth).toBeLessThanOrEqual(mobile.pageClientWidth + 1);
});

test('workflow editor opens the shared agent editor and saves a duplicated workflow', async ({ page }) => {
  await page.goto('/workflows');
  await expect(page.getByRole('heading', { name: 'Workflow Library', level: 1 })).toBeVisible();
  const entry = page.locator('.card').filter({ hasText: 'Requirements Development' });
  await entry.getByRole('button', { name: 'Duplicate' }).click();
  const duplicateDialog = page.getByRole('dialog', {
    name: 'Duplicate “Requirements Development”',
  });
  await duplicateDialog.getByLabel('Name', { exact: false }).fill('E2E Workflow');
  await page.getByRole('button', { name: 'Duplicate workflow' }).click();
  await expect(page).toHaveURL(/\/workflows\/e2e-workflow$/);
  await expect(
    page.getByRole('heading', { name: /E2E Workflow/ }),
  ).toBeVisible();

  await page.locator('.agent-chip').filter({ hasText: 'PRD Draft' }).click();
  await page.getByRole('link', { name: 'Edit agent' }).click();
  await expect(page).toHaveURL(/\/agents\/prd-draft$/);

  await page.goto('/workflows/e2e-workflow');
  const sidebar = page.locator('.workflow-sidebar');
  await expect(sidebar.getByRole('heading', { name: 'Add agent', exact: true })).toHaveCount(0);
  await expect(sidebar.getByRole('heading', { name: 'Agents', exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  const agentPicker = page.getByRole('dialog', { name: 'Add agent' });
  await expect(agentPicker).toBeVisible();
  await agentPicker.getByLabel('Search agents').fill('AI Draft');
  await expect(agentPicker.locator('.agent-picker-item')).toContainText('AI Draft');
  await agentPicker.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(agentPicker).toHaveCount(0);
  await page.getByLabel('Name', { exact: true }).fill('E2E Workflow Renamed');
  await page.getByRole('button', { name: 'Save workflow' }).click();
  await expect(page.getByText('Workflow saved.')).toBeVisible();
});

test('agent editor chooses the agent from a dropdown of configured runtimes', async ({ page }) => {
  await page.goto('/agents/ai-draft');
  const agentField = page.locator('label.field').filter({
    has: page.locator('.field-label', { hasText: /^Agent runtime$/ }),
  });
  const agentSelect = agentField.locator('select');
  await expect(agentSelect).toBeVisible();
  await expect(agentSelect).toHaveValue('fake');
  await expect(agentSelect.locator('option[value="dsh"]')).toHaveCount(1);
  await expect(agentSelect.locator('option[value="codex"]')).toHaveCount(1);
  await expect(agentField.locator('input')).toHaveCount(0);

  await agentSelect.selectOption('codex');
  await expect(agentSelect).toHaveValue('codex');
});
