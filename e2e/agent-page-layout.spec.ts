import { expect, test, type APIRequestContext } from '@playwright/test';

async function createProject(
  request: APIRequestContext,
  name: string,
): Promise<{ id: string }> {
  const response = await request.post('/api/projects', {
    data: { name, workflowId: 'requirements-development' },
  });
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { project: { id: string } };
  return body.project;
}

test('the agent execution page uses a wide main column beside a narrow context column', async ({
  page,
  request,
}) => {
  const project = await createProject(request, 'E2E Agent Layout');
  await page.goto(`/projects/${project.id}/agents/prd-draft`);

  await expect(page.getByRole('heading', { name: 'Automation', exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Inputs & outputs', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Comments', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'State', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Review record', exact: true })).toBeVisible();

  // The legacy conversation layout rule must not squeeze the main column anymore.
  const mainBox = await page.locator('.agent-detail-main').boundingBox();
  const sideBox = await page.locator('.agent-detail-side').boundingBox();
  expect(mainBox).not.toBeNull();
  expect(sideBox).not.toBeNull();
  expect(mainBox!.x + mainBox!.width).toBeLessThanOrEqual(sideBox!.x + 1);
  expect(mainBox!.width).toBeGreaterThan(sideBox!.width * 1.5);
  expect(mainBox!.width).toBeGreaterThan(600);

  await expect(page.locator('.agent-stats .stat-card')).toHaveCount(4);
  await expect(page.locator('.agent-stats')).toContainText('AI automation');

  // A not-run agent has nothing to act on, so the owner actions card stays hidden.
  await expect(page.getByRole('heading', { name: 'Owner actions', exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
});

test('the agent execution page stacks into one column on narrow viewports without horizontal scroll', async ({
  page,
  request,
}) => {
  const project = await createProject(request, 'E2E Agent Layout Narrow');
  await page.setViewportSize({ width: 900, height: 1000 });
  await page.goto(`/projects/${project.id}/agents/prd-draft`);

  const mainBox = await page.locator('.agent-detail-main').boundingBox();
  const sideBox = await page.locator('.agent-detail-side').boundingBox();
  expect(mainBox).not.toBeNull();
  expect(sideBox).not.toBeNull();
  expect(Math.abs(mainBox!.width - sideBox!.width)).toBeLessThanOrEqual(2);
  expect(sideBox!.y).toBeGreaterThan(mainBox!.y + mainBox!.height - 1);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);

  await page.setViewportSize({ width: 720, height: 1000 });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Automation', exact: true })).toBeVisible();
  const stackedMain = await page.locator('.agent-detail-main').boundingBox();
  const stackedSide = await page.locator('.agent-detail-side').boundingBox();
  expect(stackedMain).not.toBeNull();
  expect(stackedSide).not.toBeNull();
  expect(stackedSide!.y).toBeGreaterThan(stackedMain!.y + stackedMain!.height - 1);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
});
