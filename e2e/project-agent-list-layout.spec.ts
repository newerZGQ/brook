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

test('手机端项目详情页的 Agent 列表改为多行布局，名字与状态不再左右并排', async ({
  page,
  request,
}) => {
  const project = await createProject(request, 'E2E Project Agent List Mobile');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/projects/${project.id}`);

  const row = page.locator('.agent-list-row').first();
  await expect(row).toBeVisible();
  await row.scrollIntoViewIfNeeded();

  const rowBox = await row.boundingBox();
  const mainBox = await row.locator('.agent-list-main').boundingBox();
  const badgeBox = await row.locator('.badge').first().boundingBox();
  expect(rowBox).not.toBeNull();
  expect(mainBox).not.toBeNull();
  expect(badgeBox).not.toBeNull();

  // 状态徽标排在名字块下方（多行），且与名字块左对齐；
  await expect(row).toHaveCSS('flex-direction', 'column');
  expect(badgeBox!.y).toBeGreaterThanOrEqual(mainBox!.y + mainBox!.height - 1);
  expect(Math.abs(badgeBox!.x - mainBox!.x)).toBeLessThanOrEqual(1);
  // 名字块占满整行宽度，不再被右侧徽标挤压；
  expect(mainBox!.width).toBeGreaterThan(rowBox!.width * 0.8);
  // 徽标保持自身内容宽度，不被拉成整行。
  expect(badgeBox!.width).toBeLessThan(rowBox!.width * 0.8);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
});

test('桌面端项目详情页的 Agent 列表仍保持名字与状态左右并排', async ({ page, request }) => {
  const project = await createProject(request, 'E2E Project Agent List Desktop');
  await page.goto(`/projects/${project.id}`);

  const row = page.locator('.agent-list-row').first();
  await expect(row).toBeVisible();

  const mainBox = await row.locator('.agent-list-main').boundingBox();
  const badgeBox = await row.locator('.badge').first().boundingBox();
  expect(mainBox).not.toBeNull();
  expect(badgeBox).not.toBeNull();

  await expect(row).toHaveCSS('flex-direction', 'row');
  expect(badgeBox!.x).toBeGreaterThanOrEqual(mainBox!.x + mainBox!.width - 1);
});
