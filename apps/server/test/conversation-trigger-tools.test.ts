import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type {
  TriggerActivityPage,
  TriggerDetailView,
  TriggerSummaryView,
} from '@brook/contracts';
import { AppError, loadAppConfig, type ProductService } from '@brook/core';
import { buildApp } from '../src/app.js';
import { createService } from '../src/bootstrap.js';
import type { ConversationManager } from '../src/conversations.js';
import { SseHub } from '../src/sse.js';
import { WorkspaceManager } from '../src/workspace-manager.js';

interface Harness {
  app: FastifyInstance;
  service: ProductService;
  conversations: ConversationManager;
  appDataDir: string;
  close: () => Promise<void>;
}

const harnesses: Harness[] = [];
const cleanupDirs: string[] = [];

async function setup(): Promise<Harness> {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-trigger-tools-'));
  const config = await loadAppConfig(appDataDir);
  const hub = new SseHub();
  const { service, conversations } = await createService({
    appDataDir,
    config,
    hub,
    toolApiBase: 'http://127.0.0.1:1',
    log: () => undefined,
    trigger: { tickIntervalMs: 60_000 },
  });
  const { app } = await buildApp({ service, hub, conversations });
  const harness: Harness = {
    app,
    service,
    conversations,
    appDataDir,
    close: async () => {
      await conversations.shutdown().catch(() => undefined);
      await app.close().catch(() => undefined);
      await service.shutdown().catch(() => undefined);
      await rm(appDataDir, { recursive: true, force: true }).catch(() => undefined);
    },
  };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
  for (const dir of cleanupDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

const dailyValue = {
  name: 'Daily review',
  description: 'Start the review workflow every morning',
  kind: 'schedule' as const,
  kind_config: {
    schedule: {
      preset: 'daily' as const,
      time: '09:00',
      timezone: 'Asia/Shanghai',
      overlap: 'skip' as const,
      max_runs_per_hour: null,
    },
  },
  target: { type: 'workflow' as const, id: 'requirements-development' },
};

const TRIGGER_TOOL_NAMES = [
  'brook_trigger_list',
  'brook_trigger_get',
  'brook_trigger_create',
  'brook_trigger_update',
  'brook_trigger_delete',
  'brook_trigger_set_enabled',
  'brook_trigger_run_now',
  'brook_trigger_activity',
];

async function callTool(
  harness: Pick<Harness, 'conversations'>,
  name: string,
  args: Record<string, unknown> = {},
  conversationId?: string,
): Promise<unknown> {
  return harness.conversations.executeTool(
    name,
    args,
    conversationId ? { conversationId } : {},
  );
}

/** The workspace owner opens a conversation; destructive tools need one. */
async function openConversation(harness: Pick<Harness, 'app'>): Promise<string> {
  const res = await harness.app.inject({
    method: 'POST',
    url: '/api/conversations',
    payload: { runtime: 'fake', model: 'fake-chat' },
  });
  expect(res.statusCode).toBe(200);
  return (res.json() as { id: string }).id;
}

/** The owner approves a pending destructive-action confirmation. */
async function approveConfirmation(
  harness: Pick<Harness, 'app'>,
  conversationId: string,
  confirmationId: string,
): Promise<void> {
  const res = await harness.app.inject({
    method: 'POST',
    url: `/api/conversations/${conversationId}/confirmations/${confirmationId}/decision`,
    payload: { decision: 'approve' },
  });
  expect(res.statusCode, res.body).toBe(200);
}

/**
 * An unconfirmed destructive call changes nothing and asks the owner. The model
 * result carries no confirmation id (CR-4); the owner side reads it from the
 * conversation detail.
 */
async function pendingConfirmationId(
  conversations: Pick<ConversationManager, 'getConversation'>,
  conversationId: string,
  result: unknown,
): Promise<string> {
  expect(result).toMatchObject({ needs_confirmation: true, tool: 'brook_trigger_delete' });
  expect(Object.keys(result as Record<string, unknown>)).not.toContain('confirmation_id');
  const detail = await conversations.getConversation(conversationId);
  const pending = (detail.pending_confirmations ?? []).filter(
    (confirmation) => confirmation.status === 'pending',
  );
  expect(pending).toHaveLength(1);
  return pending[0].id;
}

async function toolError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('expected the tool call to fail');
}

describe('conversation trigger tools', () => {
  it('lists, reads, creates, updates, pauses, runs and deletes workspace triggers', async () => {
    const harness = await setup();

    const definitions = harness.conversations.toolDefinitions();
    const triggerDefinitions = definitions.filter((definition) =>
      TRIGGER_TOOL_NAMES.includes(definition.name),
    );
    expect(triggerDefinitions.map((definition) => definition.name).sort()).toEqual(
      [...TRIGGER_TOOL_NAMES].sort(),
    );
    for (const definition of triggerDefinitions) {
      const properties = (definition.inputSchema.properties ?? {}) as Record<string, unknown>;
      expect(Object.keys(properties)).not.toContain('workspaceId');
      expect(Object.keys(properties)).not.toContain('workspace');
      expect(definition.inputSchema.additionalProperties).toBe(false);
    }
    expect(
      definitions.find((definition) => definition.name === 'brook_trigger_delete')?.description,
    ).toContain('never fire again');
    expect(
      definitions.find((definition) => definition.name === 'brook_trigger_set_enabled')
        ?.description,
    ).toContain('will not fire');

    const empty = (await callTool(harness, 'brook_trigger_list')) as {
      triggers: TriggerSummaryView[];
      meta: { receives_events: boolean };
    };
    expect(empty.triggers).toEqual([]);
    expect(empty.meta).toEqual({ receives_events: false });

    const created = (await callTool(harness, 'brook_trigger_create', {
      value: dailyValue,
    })) as TriggerDetailView;
    expect(created).toMatchObject({
      id: 'daily-review',
      name: 'Daily review',
      description: 'Start the review workflow every morning',
      kind: 'schedule',
      enabled: true,
      revision: 1,
      pending_scheduled_at: null,
      last_activity: null,
      target: { type: 'workflow', id: 'requirements-development', name: expect.any(String) },
    });
    expect(typeof created.next_fire_at).toBe('string');
    expect(new Date(created.next_fire_at as string).toISOString()).toBe(created.next_fire_at);
    expect(created.kind_config.schedule?.timezone).toBe('Asia/Shanghai');

    const listed = (await callTool(harness, 'brook_trigger_list')) as {
      triggers: TriggerSummaryView[];
    };
    expect(listed.triggers).toHaveLength(1);
    expect(listed.triggers[0]).toMatchObject({
      id: 'daily-review',
      revision: 1,
      enabled: true,
      kind: 'schedule',
      next_fire_at: created.next_fire_at,
    });

    const overview = (await callTool(harness, 'brook_overview')) as {
      counts: { triggers: number };
      triggers: Array<Record<string, unknown>>;
    };
    expect(overview.counts.triggers).toBe(1);
    expect(overview.triggers[0]).toMatchObject({
      id: 'daily-review',
      kind: 'schedule',
      enabled: true,
      revision: 1,
      next_fire_at: created.next_fire_at,
    });

    const detail = (await callTool(harness, 'brook_trigger_get', {
      id: 'daily-review',
    })) as TriggerDetailView;
    expect(detail.kind_config.schedule?.time).toBe('09:00');
    expect(detail.revision).toBe(1);

    const updated = (await callTool(harness, 'brook_trigger_update', {
      id: 'daily-review',
      revision: 1,
      value: {
        ...dailyValue,
        name: 'Daily review v2',
        description: 'Updated by the conversation',
        kind_config: {
          schedule: { ...dailyValue.kind_config.schedule, time: '10:30' },
        },
      },
    })) as TriggerDetailView;
    expect(updated).toMatchObject({
      id: 'daily-review',
      name: 'Daily review v2',
      description: 'Updated by the conversation',
      revision: 2,
      enabled: true,
    });
    expect(typeof updated.next_fire_at).toBe('string');
    expect(updated.kind_config.schedule?.time).toBe('10:30');

    const paused = (await callTool(harness, 'brook_trigger_set_enabled', {
      id: 'daily-review',
      revision: 2,
      enabled: false,
    })) as TriggerDetailView;
    expect(paused).toMatchObject({ enabled: false, revision: 3, next_fire_at: null });

    // Editing a paused trigger never flips enabled back on.
    const pausedEdit = (await callTool(harness, 'brook_trigger_update', {
      id: 'daily-review',
      revision: 3,
      value: { ...dailyValue, name: 'Daily review paused' },
    })) as TriggerDetailView;
    expect(pausedEdit).toMatchObject({
      name: 'Daily review paused',
      enabled: false,
      revision: 4,
      next_fire_at: null,
    });

    const resumed = (await callTool(harness, 'brook_trigger_set_enabled', {
      id: 'daily-review',
      revision: 4,
      enabled: true,
    })) as TriggerDetailView;
    expect(resumed).toMatchObject({ enabled: true, revision: 5 });
    expect(typeof resumed.next_fire_at).toBe('string');

    const run = (await callTool(harness, 'brook_trigger_run_now', {
      id: 'daily-review',
      revision: 5,
    })) as { project_id: string; activity: { trigger_id: string; outcome: string; source: string } };
    expect(typeof run.project_id).toBe('string');
    expect(run.activity).toMatchObject({
      trigger_id: 'daily-review',
      outcome: 'created',
      source: 'manual',
    });

    // Run now never changes the enabled state, the revision or next_fire_at.
    const afterRun = (await callTool(harness, 'brook_trigger_get', {
      id: 'daily-review',
    })) as TriggerDetailView;
    expect(afterRun).toMatchObject({
      enabled: true,
      revision: 5,
      next_fire_at: resumed.next_fire_at,
    });

    const page = (await callTool(harness, 'brook_trigger_activity', {
      id: 'daily-review',
    })) as TriggerActivityPage;
    expect(page.total).toBeGreaterThanOrEqual(1);
    expect(page.activity[0]).toMatchObject({
      trigger_id: 'daily-review',
      outcome: 'created',
      source: 'manual',
      project_id: run.project_id,
    });
    expect(page).toMatchObject({ limit: 50, offset: 0 });

    const createdOnly = (await callTool(harness, 'brook_trigger_activity', {
      id: 'daily-review',
      view: 'created',
      order: 'asc',
      limit: 10,
      offset: 0,
    })) as TriggerActivityPage;
    expect(createdOnly.activity.every((row) => row.outcome === 'created')).toBe(true);
    expect(createdOnly).toMatchObject({ limit: 10, offset: 0 });

    // limit / offset are clamped by ProductService exactly like the API route.
    const clampedPage = (await callTool(harness, 'brook_trigger_activity', {
      id: 'daily-review',
      limit: 1000,
      offset: -3,
    })) as TriggerActivityPage;
    expect(clampedPage).toMatchObject({ limit: 500, offset: 0 });
    expect(clampedPage.activity).toHaveLength(clampedPage.total);
    const pastEnd = (await callTool(harness, 'brook_trigger_activity', {
      id: 'daily-review',
      limit: 10,
      offset: 999,
    })) as TriggerActivityPage;
    expect(pastEnd).toMatchObject({
      limit: 10,
      offset: 999,
      total: clampedPage.total,
      has_more: false,
    });
    expect(pastEnd.activity).toEqual([]);

    // view: 'not_run' returns the rows that never created a project. Removing
    // the target makes the next Run now record a failed row with project_id null.
    const workflows = (
      (await harness.app.inject({ method: 'GET', url: '/api/workflows' })).json() as {
        workflows: Array<{ id: string; revision: number }>;
      }
    ).workflows;
    const targetWorkflow = workflows.find((workflow) => workflow.id === 'requirements-development');
    expect(targetWorkflow).toBeDefined();
    const removedTarget = await harness.app.inject({
      method: 'DELETE',
      url: '/api/workflows/requirements-development',
      headers: {
        'if-match': String(targetWorkflow?.revision),
        'content-type': 'application/json',
      },
      payload: {},
    });
    expect(removedTarget.statusCode).toBe(200);
    const failedRun = await toolError(
      callTool(harness, 'brook_trigger_run_now', { id: 'daily-review', revision: 5 }),
    );
    expect(failedRun.code).toBe('business_precondition');
    const notRun = (await callTool(harness, 'brook_trigger_activity', {
      id: 'daily-review',
      view: 'not_run',
    })) as TriggerActivityPage;
    expect(notRun).toMatchObject({ total: 1 });
    expect(notRun.activity).toHaveLength(1);
    expect(notRun.activity[0]).toMatchObject({
      trigger_id: 'daily-review',
      outcome: 'failed',
      project_id: null,
      source: 'manual',
    });

    const badView = await toolError(
      callTool(harness, 'brook_trigger_activity', { id: 'daily-review', view: 'bogus' }),
    );
    expect(badView).toMatchObject({
      code: 'bad_request',
      message: 'view must be one of all, created, not_run',
    });
    const badId = await toolError(callTool(harness, 'brook_trigger_get', { id: '../escape' }));
    expect(badId).toMatchObject({ code: 'bad_request', message: 'invalid trigger id' });

    // Deleting a Trigger is a destructive tool: the server only applies it
    // after the owner confirmed that exact call (D-2). The confirmation covers
    // one call, so a stale revision still fails after the owner approves it.
    const conversationId = await openConversation(harness);
    const unconfirmedDelete = await pendingConfirmationId(
      harness.conversations,
      conversationId,
      await callTool(
        harness,
        'brook_trigger_delete',
        { id: 'daily-review', revision: 4 },
        conversationId,
      ),
    );
    await approveConfirmation(harness, conversationId, unconfirmedDelete);
    const staleDelete = await toolError(
      callTool(
        harness,
        'brook_trigger_delete',
        { id: 'daily-review', revision: 4 },
        conversationId,
      ),
    );
    expect(staleDelete).toMatchObject({
      code: 'revision_conflict',
      httpStatus: 412,
      details: { expected: 4, actual: 5, hint: expect.any(String) },
    });

    // The same revision guard and re-read hint cover pause / resume and Run now.
    const stalePause = await toolError(
      callTool(harness, 'brook_trigger_set_enabled', {
        id: 'daily-review',
        revision: 4,
        enabled: false,
      }),
    );
    expect(stalePause).toMatchObject({
      code: 'revision_conflict',
      httpStatus: 412,
      details: {
        expected: 4,
        actual: 5,
        hint: expect.stringContaining('brook_trigger_get'),
      },
    });
    const staleRun = await toolError(
      callTool(harness, 'brook_trigger_run_now', { id: 'daily-review', revision: 4 }),
    );
    expect(staleRun).toMatchObject({
      code: 'revision_conflict',
      httpStatus: 412,
      details: {
        expected: 4,
        actual: 5,
        hint: expect.stringContaining('brook_trigger_get'),
      },
    });
    // A rejected pause / run never changed the enabled state.
    const stillEnabled = (await callTool(harness, 'brook_trigger_get', {
      id: 'daily-review',
    })) as TriggerDetailView;
    expect(stillEnabled).toMatchObject({ enabled: true, revision: 5 });

    const confirmedDelete = await pendingConfirmationId(
      harness.conversations,
      conversationId,
      await callTool(
        harness,
        'brook_trigger_delete',
        { id: 'daily-review', revision: 5 },
        conversationId,
      ),
    );
    await approveConfirmation(harness, conversationId, confirmedDelete);
    const removed = await callTool(
      harness,
      'brook_trigger_delete',
      { id: 'daily-review', revision: 5 },
      conversationId,
    );
    expect(removed).toEqual({ deleted: true, id: 'daily-review' });
    const afterDelete = (await callTool(harness, 'brook_trigger_list')) as {
      triggers: TriggerSummaryView[];
    };
    expect(afterDelete.triggers).toEqual([]);
    const missing = await toolError(callTool(harness, 'brook_trigger_get', { id: 'daily-review' }));
    expect(missing).toMatchObject({ code: 'not_found', httpStatus: 404 });
    const missingActivity = await toolError(
      callTool(harness, 'brook_trigger_activity', { id: 'daily-review' }),
    );
    expect(missingActivity).toMatchObject({ code: 'not_found', httpStatus: 404 });
  });

  it('shares schema validation, target checks and revision conflict semantics with /api/triggers', async () => {
    const harness = await setup();

    const invalidValue = {
      name: '',
      kind: 'schedule',
      kind_config: { schedule: { timezone: 'Asia/Shanghai' } },
      target: { type: 'workflow', id: 'requirements-development' },
    };
    const apiInvalid = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers',
      payload: invalidValue,
    });
    expect(apiInvalid.statusCode).toBe(400);
    expect((apiInvalid.json() as { error: Record<string, unknown> }).error).toMatchObject({
      code: 'bad_request',
      message: 'request validation failed',
    });
    const toolInvalid = await toolError(
      callTool(harness, 'brook_trigger_create', { value: invalidValue }),
    );
    expect(toolInvalid).toMatchObject({
      code: 'bad_request',
      message: 'request validation failed',
      details: { issues: expect.any(Array) },
    });

    const strictValue = {
      ...dailyValue,
      name: 'Strict keys',
      kind_config: {
        schedule: { ...dailyValue.kind_config.schedule, surprise: true },
      },
    };
    const apiStrict = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers',
      payload: strictValue,
    });
    expect(apiStrict.statusCode).toBe(400);
    const toolStrict = await toolError(
      callTool(harness, 'brook_trigger_create', { value: strictValue }),
    );
    expect(toolStrict).toMatchObject({ code: 'bad_request' });

    const mismatchValue = {
      name: 'Kind mismatch',
      kind: 'schedule',
      kind_config: {
        github: {
          repository: 'acme/payments',
          event: 'pull_request',
          action: null,
          filters: [],
          overlap: 'skip',
          max_runs_per_hour: null,
        },
      },
      target: { type: 'workflow', id: 'requirements-development' },
    };
    const apiMismatch = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers',
      payload: mismatchValue,
    });
    expect(apiMismatch.statusCode).toBe(422);
    expect((apiMismatch.json() as { error: { code: string } }).error.code).toBe(
      'business_precondition',
    );
    const toolMismatch = await toolError(
      callTool(harness, 'brook_trigger_create', { value: mismatchValue }),
    );
    expect(toolMismatch).toMatchObject({
      code: 'business_precondition',
      httpStatus: 422,
      details: { field: 'kind_config', reason: 'kind_mismatch' },
    });

    const missingTargetValue = {
      ...dailyValue,
      name: 'Missing target',
      target: { type: 'workflow', id: 'workflow-that-does-not-exist' },
    };
    const apiMissingTarget = await harness.app.inject({
      method: 'POST',
      url: '/api/triggers',
      payload: missingTargetValue,
    });
    expect(apiMissingTarget.statusCode).toBe(422);
    const toolMissingTarget = await toolError(
      callTool(harness, 'brook_trigger_create', { value: missingTargetValue }),
    );
    expect(toolMissingTarget).toMatchObject({
      code: 'business_precondition',
      httpStatus: 422,
      details: { field: 'target.id', reason: 'target_missing' },
    });

    const created = (await callTool(harness, 'brook_trigger_create', {
      value: dailyValue,
    })) as TriggerDetailView;
    expect(created.revision).toBe(1);

    const apiDetail = await harness.app.inject({ method: 'GET', url: '/api/triggers/daily-review' });
    expect(apiDetail.statusCode).toBe(200);
    expect(apiDetail.json()).toMatchObject({
      id: 'daily-review',
      revision: 1,
      name: 'Daily review',
      next_fire_at: created.next_fire_at,
    });

    const staleUpdate = await toolError(
      callTool(harness, 'brook_trigger_update', {
        id: 'daily-review',
        revision: 7,
        value: dailyValue,
      }),
    );
    expect(staleUpdate).toMatchObject({
      code: 'revision_conflict',
      httpStatus: 412,
      details: {
        expected: 7,
        actual: 1,
        hint: expect.stringContaining('brook_trigger_get'),
      },
    });
    const apiStale = await harness.app.inject({
      method: 'PUT',
      url: '/api/triggers/daily-review',
      headers: { 'if-match': '7' },
      payload: dailyValue,
    });
    expect(apiStale.statusCode).toBe(412);
    expect((apiStale.json() as { error: { code: string } }).error.code).toBe(
      'revision_conflict',
    );

    const updated = (await callTool(harness, 'brook_trigger_update', {
      id: 'daily-review',
      revision: 1,
      value: { ...dailyValue, name: 'Daily review v2' },
    })) as TriggerDetailView;
    expect(updated).toMatchObject({ name: 'Daily review v2', revision: 2 });
    const apiAfter = await harness.app.inject({
      method: 'GET',
      url: '/api/triggers/daily-review',
    });
    expect(apiAfter.json()).toMatchObject({ name: 'Daily review v2', revision: 2 });

    const duplicate = await toolError(
      callTool(harness, 'brook_trigger_create', {
        value: { ...dailyValue, name: 'daily review v2' },
      }),
    );
    expect(duplicate).toMatchObject({
      code: 'state_conflict',
      httpStatus: 409,
      details: { field: 'name', reason: 'name_conflict' },
    });
  });

  it('only reaches triggers of the owning workspace', async () => {
    const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-trigger-tools-scope-'));
    cleanupDirs.push(appDataDir);
    const hub = new SseHub();
    const manager = new WorkspaceManager({
      appDataDir,
      launchDir: appDataDir,
      hub,
      toolApiBase: 'http://127.0.0.1:1',
      log: () => undefined,
    });
    await manager.initialize();
    await manager.startScheduling();
    try {
      const summary = await manager.createWorkspace({ name: 'Second workspace' });
      const workspaceA = await manager.get('ws_default');
      const workspaceB = await manager.get(summary.id);

      const createdB = (await workspaceB.conversations.executeTool('brook_trigger_create', {
        value: dailyValue,
      })) as TriggerDetailView;
      expect(createdB.id).toBe('daily-review');
      const createdA = (await workspaceA.conversations.executeTool('brook_trigger_create', {
        value: { ...dailyValue, name: 'A review' },
      })) as TriggerDetailView;
      expect(createdA.id).toBe('a-review');

      const listA = (await workspaceA.conversations.executeTool('brook_trigger_list', {})) as {
        triggers: TriggerSummaryView[];
      };
      expect(listA.triggers.map((trigger) => trigger.id)).toEqual(['a-review']);
      const listB = (await workspaceB.conversations.executeTool('brook_trigger_list', {})) as {
        triggers: TriggerSummaryView[];
      };
      expect(listB.triggers.map((trigger) => trigger.id)).toEqual(['daily-review']);

      // A workspace selector in the arguments never crosses the boundary.
      const listAWithArg = (await workspaceA.conversations.executeTool('brook_trigger_list', {
        workspaceId: workspaceB.workspaceId,
      })) as { triggers: TriggerSummaryView[] };
      expect(listAWithArg.triggers.map((trigger) => trigger.id)).toEqual(['a-review']);

      await expect(
        workspaceA.conversations.executeTool('brook_trigger_get', { id: 'daily-review' }),
      ).rejects.toMatchObject({ code: 'not_found', httpStatus: 404 });
      // Even an owner-confirmed delete stays inside workspace A.
      const conversationA = await workspaceA.conversations.createConversation({
        runtime: 'fake',
        model: 'fake-chat',
      });
      const pendingDelete = await pendingConfirmationId(
        workspaceA.conversations,
        conversationA.id,
        await workspaceA.conversations.executeTool(
          'brook_trigger_delete',
          { id: 'daily-review', revision: 1 },
          { conversationId: conversationA.id },
        ),
      );
      await workspaceA.conversations.decideConfirmation(
        conversationA.id,
        pendingDelete,
        'approve',
      );
      await expect(
        workspaceA.conversations.executeTool(
          'brook_trigger_delete',
          { id: 'daily-review', revision: 1 },
          { conversationId: conversationA.id },
        ),
      ).rejects.toMatchObject({ code: 'not_found', httpStatus: 404 });

      const detailB = (await workspaceB.conversations.executeTool('brook_trigger_get', {
        id: 'daily-review',
      })) as TriggerDetailView;
      expect(detailB).toMatchObject({ revision: 1, enabled: true });
    } finally {
      await manager.shutdown().catch(() => undefined);
    }
  });
});
