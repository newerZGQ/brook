import { expect, test } from '@playwright/test';

async function openTriggersViaMore(page: import('@playwright/test').Page) {
  await page.goto('/conversations');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'More' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('link', { name: 'Triggers', exact: true }).click();
  await expect(page).toHaveURL(/\/triggers$/);
  await expect(page.getByRole('heading', { name: 'Triggers', level: 1 })).toBeVisible();
}

test('reaches Triggers from More and creates a scheduled trigger with a preview', async ({
  page,
}) => {
  await openTriggersViaMore(page);
  await page.getByRole('button', { name: 'New trigger' }).first().click();
  await expect(page).toHaveURL(/\/triggers\/new$/);
  await expect(page.getByRole('heading', { name: 'New trigger', level: 1 })).toBeVisible();

  await page.getByLabel('Name').fill('E2E daily review');
  await expect(page.getByText('Only the selected trigger type is saved.')).toBeVisible();
  await expect(page.getByText('Next run:')).toBeVisible({ timeout: 15_000 });

  const create = page.getByRole('button', { name: 'Create trigger' });
  await expect(create).toBeEnabled();
  await create.click();

  await expect(page).toHaveURL(/\/triggers\/e2e-daily-review$/);
  await expect(page.getByText('Trigger created.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Configuration', level: 2 })).toBeVisible();
  await expect(page.getByText('Next run')).toBeVisible();
  await expect(page.getByText('Asia/Shanghai').or(page.getByText('UTC')).first()).toBeVisible();
});

test('runs a trigger now from the detail page and records a manual activity row', async ({
  page,
}) => {
  await openTriggersViaMore(page);
  await page.getByRole('link', { name: 'E2E daily review' }).click();
  await expect(page.getByRole('heading', { name: 'E2E daily review', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'Run now' }).click();
  const dialog = page.getByRole('dialog', { name: /Run “E2E daily review” now\?/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Cancel')).toBeFocused();
  await expect(
    dialog.getByText('Triggered projects still wait for your approvals.'),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Run now' }).click();

  await expect(page.getByText('Run started.')).toBeVisible();
  await expect(page.getByText('Open project')).toBeVisible();
  await expect(page.getByText('Created project')).toBeVisible();
  await expect(page.getByText(/^Manual run · /)).toBeVisible();
});

test('pauses and deletes a trigger from the overflow menu', async ({ page }) => {
  await openTriggersViaMore(page);
  await page.getByRole('link', { name: 'E2E daily review' }).click();

  await page.getByRole('button', { name: 'More actions for E2E daily review' }).click();
  await page.getByRole('menuitem', { name: 'Pause trigger' }).click();
  await expect(page.getByText('Trigger paused. It will not fire until you enable it again.')).toBeVisible();
  await expect(page.getByText('Paused triggers do not fire.')).toBeVisible();

  await page.getByRole('button', { name: 'More actions for E2E daily review' }).click();
  await page.getByRole('menuitem', { name: 'Delete trigger' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete “E2E daily review”?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Future runs stop immediately.')).toBeVisible();
  await expect(dialog.getByText('Cancel')).toBeFocused();
  await dialog.getByRole('button', { name: 'Delete trigger' }).click();

  await expect(page).toHaveURL(/\/triggers$/);
  await expect(page.getByText('Trigger deleted.')).toBeVisible();
});

test('narrow viewport shows Triggers in the More sheet and the page title in the toolbar', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/conversations');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'More' });
  await dialog.getByRole('link', { name: 'Triggers', exact: true }).click();
  await expect(page).toHaveURL(/\/triggers$/);
  await expect(page.locator('.shell-toolbar-title')).toHaveText('Triggers');
  await expect(page.getByRole('button', { name: 'New trigger' })).toBeVisible();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
