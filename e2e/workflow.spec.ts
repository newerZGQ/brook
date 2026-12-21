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

  await page.goto(`/projects/${projectId}/nodes/requirement-intake`);
  const submit = page.getByRole('button', { name: 'Submit', exact: true });
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  await submit.click();

  await page.goto(`/projects/${projectId}/nodes/prd-review`);
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeEnabled({ timeout: 30_000 });
  await approve.click();

  await page.goto(`/projects/${projectId}/nodes/technical-review`);
  await expect(approve).toBeEnabled({ timeout: 30_000 });

  // Request changes from the UI. The review node waits for Technical Design
  // to rerun and then returns to Awaiting review in round 2.
  await page.getByLabel('Review comment').fill('Make the metrics section measurable.');
  await page.getByRole('button', { name: 'Request changes', exact: true }).click();
  await expect(approve).toHaveCount(0, { timeout: 15_000 });
  await expect(approve).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByText('Running · Round 2 · Awaiting review')).toBeVisible();
  await approve.click();

  await page.goto(`/projects/${projectId}/nodes/final-approval`);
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

  // Reopen impact is shown before confirming; cancel for this test.
  await page.goto(`/projects/${projectId}/nodes/prd-draft`);
  await page.getByRole('button', { name: 'Reopen…' }).click();
  await expect(page.getByRole('heading', { name: 'Confirm reopen' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reopen affected nodes' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Confirm reopen' })).toHaveCount(0);

  await page.goto('/inbox');
  await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  await expect(page.getByText('Inbox is empty')).toBeVisible();
});

test('workflow editor opens the shared node editor and saves a duplicated workflow', async ({ page }) => {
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

  await page.locator('.node-chip').filter({ hasText: 'PRD Draft' }).click();
  await page.getByRole('link', { name: 'Edit node' }).click();
  await expect(page).toHaveURL(/\/nodes\/prd-draft$/);

  await page.goto('/workflows/e2e-workflow');
  const sidebar = page.locator('.workflow-sidebar');
  await expect(sidebar.getByRole('heading', { name: 'Add node', exact: true })).toHaveCount(0);
  await expect(sidebar.getByRole('heading', { name: 'Nodes', exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Add node', exact: true }).click();
  const nodePicker = page.getByRole('dialog', { name: 'Add node' });
  await expect(nodePicker).toBeVisible();
  await nodePicker.getByLabel('Search nodes').fill('AI Draft');
  await expect(nodePicker.locator('.node-picker-item')).toContainText('AI Draft');
  await nodePicker.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(nodePicker).toHaveCount(0);
  await page.getByLabel('Name', { exact: true }).fill('E2E Workflow Renamed');
  await page.getByRole('button', { name: 'Save workflow' }).click();
  await expect(page.getByText('Workflow saved.')).toBeVisible();
});

test('node editor chooses the agent from a dropdown of configured runtimes', async ({ page }) => {
  await page.goto('/nodes/ai-draft');
  const agentField = page.locator('label.field').filter({
    has: page.locator('.field-label', { hasText: /^Agent$/ }),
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
