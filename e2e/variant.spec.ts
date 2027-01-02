/**
 * Temporary workflow variants — UI acceptance (AC-32 … AC-36).
 *
 * The variant can only be created by the conversation model tools, so the
 * variant-bearing responses are assembled by fetching the real server response
 * and adding the `source.segments[0].variant` / `variants` blocks. Everything
 * else (routing, shell, workflows, real project and conversation records) is
 * served by the real test server.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const CONVERSATION_ID = 'conv-variant0001';
const VARIANT_ID = 'var-1234abcd';
const BASE = { id: 'quick-feature', name: 'quick-feature', revision: 5 };
const VARIANT_SUMMARY = '+1 节点 prd-from-code；coordinator.prompt 已改';
const SAVED_WORKFLOW = {
  id: 'quick-feature-variant',
  name: 'quick-feature (variant)',
  revision: 1,
};

function variantDiff() {
  return {
    summary: VARIANT_SUMMARY,
    added_agents: ['prd-from-code'],
    removed_agents: [],
    added_edges: [{ from: 'draft', to: 'prd-from-code' }],
    removed_edges: [],
    changed_agents: [],
    added_agents_overrides: [],
    coordinator_fields: ['prompt'],
    loop_fields: [],
    worker_changed: false,
    description_changed: false,
    gate_affected: false,
    cache_affected: false,
  };
}

function sourceVariant(conversationId = CONVERSATION_ID) {
  return {
    id: VARIANT_ID,
    conversation_id: conversationId,
    diff: variantDiff(),
    validation: { valid: true, errors: [], warnings: [] },
    gate_affected: false,
    owner_confirmed: false,
    created_at: '2027-01-01T08:00:00.000Z',
  };
}

function variantSummary(overrides: Record<string, unknown> = {}) {
  return {
    id: VARIANT_ID,
    base: BASE,
    summary: VARIANT_SUMMARY,
    gate_affected: false,
    status: 'draft',
    created_at: '2027-01-01T08:00:00.000Z',
    updated_at: '2027-01-01T08:00:00.000Z',
    ...overrides,
  };
}

function baseStatus() {
  return {
    base_id: BASE.id,
    base_name: BASE.name,
    base_revision: BASE.revision,
    current_revision: BASE.revision,
    outdated: false,
    available: true,
  };
}

async function createProjectViaApi(
  request: APIRequestContext,
  name: string,
): Promise<{ id: string; workflowName: string; workflowRevision: number }> {
  const response = await request.post('/api/projects', {
    data: { name, workflowId: 'requirements-development' },
  });
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as {
    project: {
      id: string;
      source: { segments: Array<{ workflow: { name: string; revision: number } }> };
    };
  };
  const segment = body.project.source.segments[0];
  return {
    id: body.project.id,
    workflowName: segment.workflow.name,
    workflowRevision: segment.workflow.revision,
  };
}

async function createConversationViaApi(request: APIRequestContext): Promise<{ id: string }> {
  const response = await request.post('/api/conversations', {
    data: { runtime: 'fake', model: 'fake-chat' },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as { id: string };
}

/** Turn a `GET /api/projects/:id` response into a project created from a variant. */
function asVariantProjectDetail(detail: Record<string, any>): Record<string, any> {
  const segment = detail.project.source.segments[0];
  segment.workflow = BASE;
  segment.variant = sourceVariant();
  detail.variant_base_status = { [detail.project.id]: [baseStatus()] };
  return detail;
}

/** Mock `GET /api/projects/:id` by patching the real response into a variant project. */
async function mockVariantProjectDetail(page: Page, projectId: string): Promise<void> {
  await page.route(`**/api/projects/${projectId}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const detail = (await response.json()) as Record<string, any>;
    await route.fulfill({ response, json: asVariantProjectDetail(detail) });
  });
}

/**
 * Mock the conversation variant endpoints: the list starts as a draft and
 * becomes `saved` after a successful `save-as-workflow` call.
 */
async function mockVariantEndpoints(page: Page): Promise<{
  saveRequests: Array<Record<string, unknown>>;
}> {
  const state = { status: 'draft' as 'draft' | 'saved' };
  const saveRequests: Array<Record<string, unknown>> = [];
  await page.route(`**/api/conversations/${CONVERSATION_ID}/variants`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({
      json: {
        conversation_id: CONVERSATION_ID,
        variants: [
          variantSummary(
            state.status === 'saved'
              ? { status: 'saved', saved_workflow: SAVED_WORKFLOW }
              : {},
          ),
        ],
      },
    });
  });
  await page.route(
    `**/api/conversations/${CONVERSATION_ID}/variants/${VARIANT_ID}/save-as-workflow`,
    async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      saveRequests.push((route.request().postDataJSON() ?? {}) as Record<string, unknown>);
      state.status = 'saved';
      await route.fulfill({
        json: {
          workflow: { ...SAVED_WORKFLOW, description: '', agents: [] },
          new_agents: [],
          variant: variantSummary({ status: 'saved', saved_workflow: SAVED_WORKFLOW }),
          already_saved: false,
        },
      });
    },
  );
  return { saveRequests };
}

/** Mock `GET /api/projects` with one variant project and one plain project. */
async function mockProjectsWithVariant(
  page: Page,
  request: APIRequestContext,
  variantProjectId: string,
  plainProjectId: string,
): Promise<{ plainWorkflowName: string }> {
  const realResponse = await request.get('/api/projects');
  const real = (await realResponse.json()) as {
    projects: Array<{ id: string; source: { segments: Array<{ workflow: { name: string } }> } }>;
  };
  const plain = real.projects.find((project) => project.id === plainProjectId);
  expect(plain).toBeTruthy();
  const plainWorkflowName = plain!.source.segments[0].workflow.name;

  await page.route((url) => url.pathname === '/api/projects', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as {
      projects: Array<Record<string, any>>;
      variant_base_status?: Record<string, unknown>;
    };
    for (const project of body.projects) {
      if (project.id !== variantProjectId) continue;
      const segment = project.source.segments[0];
      segment.workflow = BASE;
      segment.variant = sourceVariant();
    }
    body.variant_base_status = { [variantProjectId]: [baseStatus()] };
    await route.fulfill({ response, json: body });
  });
  return { plainWorkflowName };
}

test('AC-32 / AC-33: a variant project shows its badge, diff summary and saves as a new workflow', async ({
  page,
  request,
}) => {
  const project = await createProjectViaApi(request, 'E2E Variant Project');
  await mockVariantProjectDetail(page, project.id);
  const { saveRequests } = await mockVariantEndpoints(page);

  await page.goto(`/projects/${project.id}`);

  // AC-32: subtitle + collapsible difference summary + save button.
  await expect(page.locator('.page-header .subtitle')).toHaveText(
    'Temporary variant (based on quick-feature r5)',
  );
  await expect(page.getByText('Difference from base')).toBeVisible();
  await expect(page.locator('.variant-diff-head .muted.small')).toHaveText(VARIANT_SUMMARY);
  await expect(page.getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
  await expect(page.getByText('Added agents: prd-from-code')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show details', exact: true }).click();
  await expect(page.getByText('Added agents: prd-from-code')).toBeVisible();
  await expect(page.getByText('Coordinator fields: prompt')).toBeVisible();
  await page.getByRole('button', { name: 'Hide details', exact: true }).click();
  await expect(page.getByText('Added agents: prd-from-code')).toHaveCount(0);

  const saveButton = page.getByRole('button', { name: 'Save as new workflow', exact: true });
  await expect(saveButton).toBeEnabled();

  // AC-33: confirm dialog prefilled with `X (variant)` → save → `Saved as … r1` disabled.
  await saveButton.click();
  const dialog = page.getByRole('dialog', { name: 'Save as new workflow' });
  await expect(dialog).toBeVisible();
  const nameInput = dialog.getByLabel('New workflow name');
  await expect(nameInput).toHaveValue('quick-feature (variant)');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(dialog).toHaveCount(0);
  const savedButton = page.getByRole('button', {
    name: 'Saved as quick-feature (variant) r1',
    exact: true,
  });
  await expect(savedButton).toBeVisible();
  await expect(savedButton).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save as new workflow', exact: true })).toHaveCount(0);
  expect(saveRequests).toHaveLength(1);
  expect(saveRequests[0]).toMatchObject({ name: 'quick-feature (variant)' });
});

test('AC-34: project list and board label the variant project and leave plain projects unchanged', async ({
  page,
  request,
}) => {
  const variantProject = await createProjectViaApi(request, 'E2E Variant List Project');
  const plainProject = await createProjectViaApi(request, 'E2E Plain List Project');
  const { plainWorkflowName } = await mockProjectsWithVariant(
    page,
    request,
    variantProject.id,
    plainProject.id,
  );

  await page.goto('/projects');
  const variantCard = page.locator('.project-card').filter({ hasText: 'E2E Variant List Project' });
  const plainCard = page.locator('.project-card').filter({ hasText: 'E2E Plain List Project' });
  await expect(variantCard.locator('.variant-badge')).toHaveText('Temporary variant');
  await expect(variantCard.locator('.variant-badge')).toHaveAttribute('title', VARIANT_SUMMARY);
  await expect(variantCard).toContainText('Workflow: quick-feature');
  // The plain project keeps the pre-variant copy verbatim.
  await expect(plainCard.locator('.variant-badge')).toHaveCount(0);
  await expect(plainCard).toContainText(`Workflow: ${plainWorkflowName}`);

  await page.goto('/board');
  const variantRow = page.locator('.board-row').filter({ hasText: 'E2E Variant List Project' });
  const plainRow = page.locator('.board-row').filter({ hasText: 'E2E Plain List Project' });
  const variantSource = variantRow.locator('.board-meta-part').first();
  await expect(variantSource).toHaveText('Temporary variant: quick-feature r5');
  await expect(variantSource).toHaveAttribute('title', VARIANT_SUMMARY);
  const plainSource = plainRow.locator('.board-meta-part').first();
  await expect(plainSource).toHaveText(`Workflow: ${plainWorkflowName}`);
  await expect(plainSource).not.toHaveAttribute('title', /.+/);
});

test('AC-35: the conversation list and panel show the variant of a conversation', async ({
  page,
  request,
}) => {
  const conversation = await createConversationViaApi(request);
  const target = { kind: 'workflow', id: BASE.id, name: BASE.name, revision: BASE.revision };

  // Patch the real list/detail responses to carry the variant badge and summary.
  await page.route((url) => url.pathname === '/api/conversations', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as {
      conversations: Array<Record<string, any>>;
    };
    const row = body.conversations.find((item) => item.id === conversation.id);
    expect(row).toBeTruthy();
    row!.target = target;
    row!.variants = [
      { id: VARIANT_ID, base: BASE, status: 'draft' },
    ];
    await route.fulfill({ response, json: body });
  });
  await page.route(`**/api/conversations/${conversation.id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, any>;
    body.target = target;
    body.variants = [variantSummary()];
    await route.fulfill({ response, json: body });
  });
  await page.route(`**/api/conversations/${conversation.id}/variants`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({
      json: { conversation_id: conversation.id, variants: [variantSummary()] },
    });
  });

  await page.goto(`/conversations/${conversation.id}`);

  // Conversation list: `· temporary variant (based on X rN)` suffix.
  const link = page.locator(
    `.conversations-list-item[href="/conversations/${conversation.id}"]`,
  );
  await expect(link).toBeVisible();
  await expect(link.locator('.conversations-list-target')).toHaveText(
    'Workflow · quick-feature · temporary variant (based on quick-feature r5)',
  );

  // Conversation panel: one variant card with the badge and diff summary.
  const card = page.locator('.variant-card').first();
  await expect(card).toBeVisible();
  await expect(card.locator('.variant-badge')).toHaveText(
    'Temporary variant (based on quick-feature r5)',
  );
  await expect(card).toContainText(VARIANT_SUMMARY);
  await expect(card.getByRole('button', { name: 'Save as new workflow', exact: true })).toBeVisible();
});

test('AC-36: a variant whose conversation was deleted keeps the save button disabled with the reason', async ({
  page,
  request,
}) => {
  const project = await createProjectViaApi(request, 'E2E Deleted Conversation Variant');
  await page.route(`**/api/projects/${project.id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const detail = (await response.json()) as Record<string, any>;
    const segment = detail.project.source.segments[0];
    segment.workflow = BASE;
    // No such conversation exists on the server: `/api/conversations/<id>/variants` is a 404.
    segment.variant = sourceVariant('conv-deleted0001');
    detail.variant_base_status = { [detail.project.id]: [baseStatus()] };
    await route.fulfill({ response, json: detail });
  });

  await page.goto(`/projects/${project.id}`);

  // The variant labelling still renders; only saving is disabled.
  await expect(page.locator('.page-header .subtitle')).toHaveText(
    'Temporary variant (based on quick-feature r5)',
  );
  await expect(page.getByText('Difference from base')).toBeVisible();
  // The disabled button carries `aria-label="Save as new workflow — <reason>"`
  // (aria-label wins over the text content for the accessible name), so match
  // its prefix rather than the bare label used by the draft state.
  const saveButton = page.getByRole('button', { name: /^Save as new workflow/ });
  await expect(saveButton).toBeDisabled();
  await expect(saveButton).toHaveAttribute(
    'title',
    'Variant definition was in a deleted conversation',
  );
  await expect(page.getByText('Variant definition was in a deleted conversation')).toBeVisible();
});

test('AC-34: plain project and conversation pages keep their existing copy', async ({
  page,
  request,
}) => {
  const project = await createProjectViaApi(request, 'E2E Plain Copy Project');

  await page.goto(`/projects/${project.id}`);
  await expect(page.locator('.page-header .subtitle')).toHaveText(
    `Workflow: ${project.workflowName}`,
  );
  await expect(page.getByText('Difference from base')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save as new workflow', exact: true })).toHaveCount(0);

  await page.goto('/projects');
  const card = page.locator('.project-card').filter({ hasText: 'E2E Plain Copy Project' });
  await expect(card.locator('.variant-badge')).toHaveCount(0);
  await expect(card).toContainText(`Workflow: ${project.workflowName}`);

  await page.goto('/board');
  const row = page.locator('.board-row').filter({ hasText: 'E2E Plain Copy Project' });
  await expect(row.locator('.board-meta-part').first()).toHaveText(`Workflow: ${project.workflowName}`);

  await page.goto('/conversations');
  await expect(page.locator('body')).not.toContainText('temporary variant');
});
