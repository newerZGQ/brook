import { promises as fs } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  conversationActionLogEntrySchema,
  type ConversationActionLogEntry,
  type ConversationDetail,
  type OwnerConfirmation,
  type TriggerDetailView,
  type ToolNeedsConfirmation,
} from '@brook/contracts';
import { AppError, loadAppConfig, type ProductService } from '@brook/core';
import { buildApp } from '../src/app.js';
import { createService } from '../src/bootstrap.js';
import { actionArgsDigest } from '../src/conversation-actions.js';
import type { ConversationManager } from '../src/conversations.js';
import { SseHub } from '../src/sse.js';

interface Harness {
  app: FastifyInstance;
  service: ProductService;
  conversations: ConversationManager;
  appDataDir: string;
  close: () => Promise<void>;
}

const harnesses: Harness[] = [];

async function setup(): Promise<Harness> {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-conversation-audit-'));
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

async function openConversation(harness: Harness): Promise<string> {
  const res = await harness.app.inject({
    method: 'POST',
    url: '/api/conversations',
    payload: { runtime: 'fake', model: 'fake-chat' },
  });
  expect(res.statusCode).toBe(200);
  return (res.json() as { id: string }).id;
}

async function callTool(
  harness: Pick<Harness, 'conversations'>,
  conversationId: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  return harness.conversations.executeTool(name, args, { conversationId, turnId: 'turn-test' });
}

function conversationDir(harness: Harness, conversationId: string): string {
  return path.join(harness.appDataDir, 'conversations', conversationId);
}

function actionsFile(harness: Harness, conversationId: string): string {
  return path.join(conversationDir(harness, conversationId), 'actions.jsonl');
}

function confirmationsFile(harness: Harness, conversationId: string): string {
  return path.join(conversationDir(harness, conversationId), 'confirmations.json');
}

function triggerFile(harness: Harness, id: string): string {
  return path.join(harness.appDataDir, 'triggers', `${id}.yaml`);
}

/** Every action-log line, validated against the contract schema. */
async function actionLog(
  harness: Harness,
  conversationId: string,
): Promise<ConversationActionLogEntry[]> {
  let raw: string;
  try {
    raw = await fs.readFile(actionsFile(harness, conversationId), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const entries: ConversationActionLogEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const parsed = conversationActionLogEntrySchema.safeParse(JSON.parse(line));
    expect(parsed.success, line).toBe(true);
    if (parsed.success) entries.push(parsed.data);
  }
  return entries;
}

async function conversationDetail(
  harness: Harness,
  conversationId: string,
): Promise<ConversationDetail> {
  const res = await harness.app.inject({
    method: 'GET',
    url: `/api/conversations/${conversationId}`,
  });
  expect(res.statusCode).toBe(200);
  return res.json() as ConversationDetail;
}

/** The owner reads the approval id from the conversation detail, not the model. */
async function pendingConfirmations(
  harness: Harness,
  conversationId: string,
): Promise<OwnerConfirmation[]> {
  const detail = await conversationDetail(harness, conversationId);
  return detail.pending_confirmations ?? [];
}

async function onlyPendingConfirmation(
  harness: Harness,
  conversationId: string,
): Promise<OwnerConfirmation> {
  const pending = await pendingConfirmations(harness, conversationId);
  expect(pending).toHaveLength(1);
  return pending[0];
}

async function decide(
  harness: Harness,
  conversationId: string,
  confirmationId: string,
  decision: 'approve' | 'reject',
): Promise<OwnerConfirmation> {
  const res = await harness.app.inject({
    method: 'POST',
    url: `/api/conversations/${conversationId}/confirmations/${confirmationId}/decision`,
    payload: { decision },
  });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { confirmation: OwnerConfirmation }).confirmation;
}

/** Move a stored confirmation's `expires_at` into the past (simulates waiting). */
async function expireConfirmation(
  harness: Harness,
  conversationId: string,
  confirmationId: string,
): Promise<void> {
  const file = confirmationsFile(harness, conversationId);
  const records = JSON.parse(await fs.readFile(file, 'utf8')) as OwnerConfirmation[];
  let found = false;
  for (const record of records) {
    if (record.id !== confirmationId) continue;
    found = true;
    record.expires_at = new Date(Date.now() - 1_000).toISOString();
  }
  expect(found).toBe(true);
  await fs.writeFile(file, `${JSON.stringify(records, null, 2)}\n`, 'utf8');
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

async function createTrigger(
  harness: Harness,
  conversationId: string,
  value: Record<string, unknown> = dailyValue,
): Promise<TriggerDetailView> {
  const created = (await callTool(harness, conversationId, 'brook_trigger_create', {
    value,
  })) as TriggerDetailView;
  expect(typeof created.id).toBe('string');
  return created;
}

function needsConfirmation(result: unknown): ToolNeedsConfirmation {
  const confirmation = result as ToolNeedsConfirmation;
  expect(confirmation).toMatchObject({
    needs_confirmation: true,
    tool: 'brook_trigger_delete',
    summary: expect.any(String),
    expires_at: expect.any(String),
    note: expect.any(String),
  });
  // CR-4: the approval id stays on the owner side; the model result has none.
  expect(Object.keys(confirmation)).not.toContain('confirmation_id');
  return confirmation;
}

async function snapshotTree(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isDirectory()) {
        out[`dir:${rel}`] = '';
        await walk(full);
      } else {
        const info = await stat(full);
        out[`file:${rel}`] = `${info.size}:${info.mtimeMs}`;
      }
    }
  };
  await walk(root);
  return out;
}

describe('conversation action log and destructive-action confirmations (D-2)', () => {
  it('does not delete a Trigger before the owner confirms, and logs needs_confirmation', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    const created = await createTrigger(harness, conversationId);
    expect(created.id).toBe('daily-review');

    const file = triggerFile(harness, 'daily-review');
    const contentBefore = await fs.readFile(file, 'utf8');
    const statBefore = await stat(file);

    const pendingResult = needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    expect(pendingResult.summary).toBe('Delete Trigger "daily-review" (revision 1)');

    // AC-1: the Trigger file is untouched — same bytes and same mtime.
    expect(await fs.readFile(file, 'utf8')).toBe(contentBefore);
    expect((await stat(file)).mtimeMs).toBe(statBefore.mtimeMs);
    const stillThere = (await callTool(harness, conversationId, 'brook_trigger_get', {
      id: 'daily-review',
    })) as TriggerDetailView;
    expect(stillThere).toMatchObject({ id: 'daily-review', revision: 1, enabled: true });

    // The owner sees the pending confirmation (with its id) in the conversation
    // detail; the model never receives the approval id.
    const detail = await conversationDetail(harness, conversationId);
    expect(detail.pending_confirmations).toHaveLength(1);
    const pending = detail.pending_confirmations![0];
    expect(pending).toMatchObject({
      id: expect.stringMatching(/^confirm_/),
      tool: 'brook_trigger_delete',
      status: 'pending',
      summary: 'Delete Trigger "daily-review" (revision 1)',
    });
    expect(JSON.stringify(pendingResult)).not.toContain(pending.id);

    // The call wrote exactly one line: decision=needs_confirmation, no side effect.
    const entries = await actionLog(harness, conversationId);
    const deleteLines = entries.filter((entry) => entry.tool === 'brook_trigger_delete');
    expect(deleteLines).toHaveLength(1);
    expect(deleteLines[0]).toMatchObject({
      tool: 'brook_trigger_delete',
      decision: 'needs_confirmation',
      result_status: 'ok',
      args_digest: actionArgsDigest({ id: 'daily-review', revision: 1 }),
      confirmation_id: pending.id,
      turn_id: 'turn-test',
    });
  });

  it('deletes after the owner confirms, records allowed/ok, and spends the approval once', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    await createTrigger(harness, conversationId);

    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    const pending = await onlyPendingConfirmation(harness, conversationId);
    const approved = await decide(harness, conversationId, pending.id, 'approve');
    expect(approved).toMatchObject({ status: 'approved', decided_at: expect.any(String) });

    const removed = await callTool(harness, conversationId, 'brook_trigger_delete', {
      id: 'daily-review',
      revision: 1,
    });
    expect(removed).toEqual({ deleted: true, id: 'daily-review' });
    await expect(stat(triggerFile(harness, 'daily-review'))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const allowed = (await actionLog(harness, conversationId)).filter(
      (entry) => entry.tool === 'brook_trigger_delete' && entry.decision === 'allowed',
    );
    expect(allowed).toHaveLength(1);
    expect(allowed[0]).toMatchObject({
      decision: 'allowed',
      result_status: 'ok',
      confirmation_id: pending.id,
    });

    // Consumed: the stored record is spent, and the conversation has nothing
    // left to confirm.
    const stored = JSON.parse(
      await fs.readFile(confirmationsFile(harness, conversationId), 'utf8'),
    ) as OwnerConfirmation[];
    expect(stored.find((record) => record.id === pending.id)).toMatchObject({
      status: 'consumed',
      consumed_at: expect.any(String),
    });
    const detail = await conversationDetail(harness, conversationId);
    expect(detail.pending_confirmations).toBeUndefined();
    const secondApproval = await harness.app.inject({
      method: 'POST',
      url: `/api/conversations/${conversationId}/confirmations/${pending.id}/decision`,
      payload: { decision: 'approve' },
    });
    expect(secondApproval.statusCode).toBe(409);
    expect(secondApproval.json()).toMatchObject({
      error: { details: { reason: 'confirmation_already_decided' } },
    });

    // The same approval cannot be reused: recreating the Trigger with the very
    // same id/revision and calling again asks for a new confirmation instead.
    const recreated = await createTrigger(harness, conversationId);
    expect(recreated).toMatchObject({ id: 'daily-review', revision: 1 });
    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    const again = await onlyPendingConfirmation(harness, conversationId);
    expect(again.id).not.toBe(pending.id);
    expect(await fs.readFile(triggerFile(harness, 'daily-review'), 'utf8')).toContain(
      'name: Daily review',
    );
  });

  it('binds the confirmation to tool + arguments and rejects an expired one', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    const alpha = await createTrigger(harness, conversationId, { ...dailyValue, name: 'Alpha' });
    const beta = await createTrigger(harness, conversationId, { ...dailyValue, name: 'Beta' });
    expect(alpha.id).toBe('alpha');
    expect(beta.id).toBe('beta');

    // An approval for Alpha never authorises the Beta call.
    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'alpha',
        revision: 1,
      }),
    );
    const alphaPending = await onlyPendingConfirmation(harness, conversationId);
    await decide(harness, conversationId, alphaPending.id, 'approve');
    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'beta',
        revision: 1,
      }),
    );
    const betaPending = await onlyPendingConfirmation(harness, conversationId);
    expect(betaPending.id).not.toBe(alphaPending.id);
    expect(betaPending.summary).toBe('Delete Trigger "beta" (revision 1)');
    expect(await fs.readFile(triggerFile(harness, 'beta'), 'utf8')).toContain('name: Beta');

    // Alpha's own approval still applies to Alpha (and only once).
    const alphaRemoved = await callTool(harness, conversationId, 'brook_trigger_delete', {
      id: 'alpha',
      revision: 1,
    });
    expect(alphaRemoved).toEqual({ deleted: true, id: 'alpha' });

    // Expired approvals are refused: Beta survives and a new request is opened.
    await decide(harness, conversationId, betaPending.id, 'approve');
    await expireConfirmation(harness, conversationId, betaPending.id);
    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'beta',
        revision: 1,
      }),
    );
    const expiredPending = await onlyPendingConfirmation(harness, conversationId);
    expect(expiredPending.id).not.toBe(betaPending.id);
    expect(await fs.readFile(triggerFile(harness, 'beta'), 'utf8')).toContain('name: Beta');

    // A rejected confirmation is reported as denied and changes nothing.
    await decide(harness, conversationId, expiredPending.id, 'reject');
    const denied = await toolError(
      callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'beta',
        revision: 1,
      }),
    );
    expect(denied).toMatchObject({
      code: 'business_precondition',
      httpStatus: 422,
      details: { reason: 'confirmation_rejected' },
    });
    expect(denied.details).toEqual({ reason: 'confirmation_rejected' });
    expect(await fs.readFile(triggerFile(harness, 'beta'), 'utf8')).toContain('name: Beta');
    const deniedLines = (await actionLog(harness, conversationId)).filter(
      (entry) => entry.decision === 'denied',
    );
    expect(deniedLines).toHaveLength(1);
    expect(deniedLines[0]).toMatchObject({ decision: 'denied', result_status: 'error' });
  });

  it('never writes tool arguments or secrets into the action log', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    const secret = 'fake-token-假令牌-SECRET123';

    await expect(
      callTool(harness, conversationId, 'brook_get', { kind: 'skills', id: secret }),
    ).rejects.toBeInstanceOf(AppError);
    await callTool(harness, conversationId, 'brook_validate', {
      kind: 'skills',
      value: { name: 'Audit probe', description: secret, instructions: 'Use it.' },
    });

    // An invalid Trigger id is refused before any confirmation is opened, and
    // the error never echoes the raw value.
    const badId = await toolError(
      callTool(harness, conversationId, 'brook_trigger_delete', { id: secret, revision: 1 }),
    );
    expect(badId).toMatchObject({ code: 'bad_request', httpStatus: 400 });
    expect(JSON.stringify(badId)).not.toContain(secret);
    expect(JSON.stringify(badId)).not.toContain('假令牌');
    expect(await fs.readdir(conversationDir(harness, conversationId))).not.toContain(
      'confirmations.json',
    );

    // A long but well-formed id is not echoed into the owner-facing summary either.
    const longId = 'a'.repeat(80);
    const pendingResult = needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: longId,
        revision: 1,
      }),
    );
    expect(pendingResult.summary).toBe('Delete a Trigger');
    const pending = await onlyPendingConfirmation(harness, conversationId);
    expect(pending.summary).toBe('Delete a Trigger');
    expect(JSON.stringify(pending)).not.toContain(longId);

    const raw = await fs.readFile(actionsFile(harness, conversationId), 'utf8');
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain('假令牌');
    expect(raw).not.toContain('fake-token');
    expect(raw).not.toContain('Audit probe');
    expect(raw).not.toContain(longId);
    // Only digests identify the arguments.
    expect(raw).toContain(actionArgsDigest({ kind: 'skills', id: secret }));
    expect(raw).toContain(
      actionArgsDigest({
        kind: 'skills',
        value: { name: 'Audit probe', description: secret, instructions: 'Use it.' },
      }),
    );

    // Example log line: complete and never carrying argument text (AC-3).
    const entries = await actionLog(harness, conversationId);
    expect(entries).toHaveLength(4);
    for (const entry of entries) {
      expect(Object.keys(entry)).toEqual(
        expect.arrayContaining(['at', 'tool', 'args_digest', 'decision', 'result_status']),
      );
      expect(entry.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(entry.args_digest).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(entries[0]).toMatchObject({
      tool: 'brook_get',
      decision: 'error',
      result_status: 'error',
      error_code: 'not_found',
    });
    expect(entries[2]).toMatchObject({
      tool: 'brook_trigger_delete',
      decision: 'error',
      result_status: 'error',
      error_code: 'bad_request',
    });
  });

  it('does not backfill existing conversation directories', async () => {
    const harness = await setup();
    const legacy = await openConversation(harness);
    const active = await openConversation(harness);

    // A legacy conversation directory: metadata + the old files only.
    const legacyDir = conversationDir(harness, legacy);
    await fs.writeFile(
      path.join(legacyDir, 'messages.jsonl'),
      `${JSON.stringify({ role: 'user', text: 'hello', at: '2026-12-01T00:00:00.000Z' })}\n`,
      'utf8',
    );
    await fs.mkdir(path.join(legacyDir, 'workspace'), { recursive: true });
    await fs.mkdir(path.join(legacyDir, 'runtime'), { recursive: true });

    const before = await snapshotTree(legacyDir);
    expect(Object.keys(before)).not.toContain('file:actions.jsonl');
    expect(Object.keys(before)).not.toContain('file:confirmations.json');

    // Reading a conversation never writes to it.
    const detail = await harness.app.inject({
      method: 'GET',
      url: `/api/conversations/${legacy}`,
    });
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as ConversationDetail).pending_confirmations).toBeUndefined();
    const list = await harness.app.inject({ method: 'GET', url: '/api/conversations' });
    expect(list.statusCode).toBe(200);
    const inbox = await harness.app.inject({ method: 'GET', url: '/api/inbox' });
    expect(inbox.statusCode).toBe(200);
    expect(await snapshotTree(legacyDir)).toEqual(before);
    expect(await fs.readdir(conversationDir(harness, active))).not.toContain('actions.jsonl');

    // Only the conversation that actually runs a tool gets the log file.
    await callTool(harness, active, 'brook_trigger_list', {});
    expect(await fs.readdir(legacyDir)).not.toContain('actions.jsonl');
    expect(await fs.readdir(conversationDir(harness, active))).toContain('actions.jsonl');
    expect(await fs.readdir(legacyDir)).not.toContain('confirmations.json');
    expect(await snapshotTree(legacyDir)).toEqual(before);
  });

  it('writes one line per call for ordinary tools and keeps their result when the log fails', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    await createTrigger(harness, conversationId);
    const before = (await actionLog(harness, conversationId)).length;

    const listed = (await callTool(harness, conversationId, 'brook_trigger_list', {})) as {
      triggers: unknown[];
    };
    expect(listed.triggers).toHaveLength(1);
    const entries = await actionLog(harness, conversationId);
    expect(entries).toHaveLength(before + 1);
    expect(entries.at(-1)).toMatchObject({
      tool: 'brook_trigger_list',
      decision: 'allowed',
      result_status: 'ok',
      args_digest: actionArgsDigest({}),
    });

    // An unwritable log never swallows a read-only result …
    const broken = await openConversation(harness);
    await fs.mkdir(actionsFile(harness, broken), { recursive: true });
    const stillListed = (await callTool(harness, broken, 'brook_trigger_list', {})) as {
      triggers: unknown[];
    };
    expect(stillListed.triggers).toHaveLength(1);

    // … but a destructive call that needs a confirmation fails closed before
    // asking the owner when the log cannot be written (the approved branch is
    // covered by the dedicated test below).
    const nightly = await createTrigger(harness, broken, {
      ...dailyValue,
      name: 'Nightly review',
    });
    expect(nightly.id).toBe('nightly-review');
    const file = triggerFile(harness, 'nightly-review');
    const contentBefore = await fs.readFile(file, 'utf8');
    const failed = await toolError(
      callTool(harness, broken, 'brook_trigger_delete', { id: 'nightly-review', revision: 1 }),
    );
    expect(failed).toMatchObject({
      code: 'internal_error',
      httpStatus: 500,
      details: { reason: 'action_log_unavailable' },
    });
    expect(await fs.readFile(file, 'utf8')).toBe(contentBefore);
  });

  it('fails closed before deleting when an approved call cannot write the action log', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    await createTrigger(harness, conversationId);
    const file = triggerFile(harness, 'daily-review');

    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    const pending = await onlyPendingConfirmation(harness, conversationId);
    await decide(harness, conversationId, pending.id, 'approve');

    // The owner approved, then the action log becomes unwritable (a directory).
    const actions = actionsFile(harness, conversationId);
    await fs.rm(actions);
    await fs.mkdir(actions, { recursive: true });

    const contentBefore = await fs.readFile(file, 'utf8');
    const mtimeBefore = (await stat(file)).mtimeMs;
    const failed = await toolError(
      callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    expect(failed).toMatchObject({
      code: 'internal_error',
      httpStatus: 500,
      details: { reason: 'action_log_unavailable' },
    });

    // The approved call never touched the Trigger: same bytes and same mtime.
    expect(await fs.readFile(file, 'utf8')).toBe(contentBefore);
    expect((await stat(file)).mtimeMs).toBe(mtimeBefore);

    // The approval was spent at most once, before the log write attempt, and
    // never executed: the stored record is consumed and no allowed line for it
    // exists anywhere.
    const stored = JSON.parse(
      await fs.readFile(confirmationsFile(harness, conversationId), 'utf8'),
    ) as OwnerConfirmation[];
    expect(stored.find((record) => record.id === pending.id)).toMatchObject({
      status: 'consumed',
      consumed_at: expect.any(String),
    });

    // Restore the log path: the spent approval is not reused. The next call asks
    // for a fresh confirmation and the Trigger is still untouched.
    await fs.rm(actions, { recursive: true, force: true });
    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    const next = await onlyPendingConfirmation(harness, conversationId);
    expect(next.id).not.toBe(pending.id);
    expect(await fs.readFile(file, 'utf8')).toBe(contentBefore);
    const afterRetry = await actionLog(harness, conversationId);
    expect(
      afterRetry.filter(
        (entry) => entry.confirmation_id === pending.id && entry.decision === 'allowed',
      ),
    ).toHaveLength(0);

    // The fresh approval works exactly once.
    await decide(harness, conversationId, next.id, 'approve');
    expect(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    ).toEqual({ deleted: true, id: 'daily-review' });
    const finalEntries = await actionLog(harness, conversationId);
    expect(
      finalEntries.filter(
        (entry) =>
          entry.confirmation_id === next.id &&
          entry.decision === 'allowed' &&
          entry.result_status === 'ok',
      ),
    ).toHaveLength(1);
  });

  it('pairs an allowed/ok intent line with an error/error correction when an approved delete fails', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    await createTrigger(harness, conversationId);

    // A stale revision: approved, but the real call must fail with revision_conflict.
    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 7,
      }),
    );
    const pending = await onlyPendingConfirmation(harness, conversationId);
    await decide(harness, conversationId, pending.id, 'approve');

    const failed = await toolError(
      callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 7,
      }),
    );
    expect(failed).toMatchObject({ code: 'revision_conflict', httpStatus: 412 });

    // The Trigger was not deleted.
    expect(await fs.readFile(triggerFile(harness, 'daily-review'), 'utf8')).toContain(
      'name: Daily review',
    );

    // After the needs_confirmation line, two lines share the confirmation_id:
    // the pre-side-effect intent line and the correction line carrying the real
    // outcome. Readers must use the last.
    const lines = (await actionLog(harness, conversationId)).filter(
      (entry) => entry.tool === 'brook_trigger_delete' && entry.confirmation_id === pending.id,
    );
    expect(lines.map((entry) => `${entry.decision}/${entry.result_status}`)).toEqual([
      'needs_confirmation/ok',
      'allowed/ok',
      'error/error',
    ]);
    expect(lines[1]).toMatchObject({
      decision: 'allowed',
      result_status: 'ok',
      confirmation_id: pending.id,
    });
    expect(lines[2]).toMatchObject({
      decision: 'error',
      result_status: 'error',
      error_code: 'revision_conflict',
      confirmation_id: pending.id,
    });
  });

  it('rejects invalid destructive arguments before opening a confirmation', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);

    const missingRevision = await toolError(
      callTool(harness, conversationId, 'brook_trigger_delete', { id: 'daily-review' }),
    );
    expect(missingRevision).toMatchObject({ code: 'bad_request' });
    const badId = await toolError(
      callTool(harness, conversationId, 'brook_trigger_delete', { id: '../escape', revision: 1 }),
    );
    expect(badId).toMatchObject({
      code: 'bad_request',
      httpStatus: 400,
      message: 'invalid trigger id',
    });

    expect(await fs.readdir(conversationDir(harness, conversationId))).not.toContain(
      'confirmations.json',
    );
    expect(await pendingConfirmations(harness, conversationId)).toHaveLength(0);
    const entries = await actionLog(harness, conversationId);
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        tool: 'brook_trigger_delete',
        decision: 'error',
        result_status: 'error',
        error_code: 'bad_request',
      });
    }
  });

  it('keeps action-log lines inside the contract for an over-long unknown tool name', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    const longName = `brook_unknown_${'x'.repeat(200)}`;
    await expect(callTool(harness, conversationId, longName, {})).rejects.toMatchObject({
      code: 'bad_request',
    });
    const entries = await actionLog(harness, conversationId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      tool: longName.slice(0, 100),
      decision: 'error',
      result_status: 'error',
      error_code: 'bad_request',
    });
  });

  it('ignores corrupted confirmation records and records owned by another conversation', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    await createTrigger(harness, conversationId);
    const file = triggerFile(harness, 'daily-review');

    // Invalid JSON: treated as no confirmation at all; a new pending one opens.
    await fs.writeFile(confirmationsFile(harness, conversationId), '{not json', 'utf8');
    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    const first = await onlyPendingConfirmation(harness, conversationId);
    expect(await fs.readFile(file, 'utf8')).toContain('name: Daily review');

    // An approved record that belongs to another conversation never authorises
    // this one (even with the matching tool + args_digest).
    const forged: OwnerConfirmation = {
      ...first,
      id: 'confirm_forged',
      conversation_id: 'conv-otherowner01',
      status: 'approved',
      decided_at: '2027-01-02T09:00:00.000Z',
      expires_at: '2099-01-01T00:00:00.000Z',
    };
    await fs.writeFile(
      confirmationsFile(harness, conversationId),
      `${JSON.stringify([forged], null, 2)}\n`,
      'utf8',
    );
    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    const next = await onlyPendingConfirmation(harness, conversationId);
    expect(next.id).not.toBe(first.id);
    const storedAfterForged = JSON.parse(
      await fs.readFile(confirmationsFile(harness, conversationId), 'utf8'),
    ) as OwnerConfirmation[];
    expect(storedAfterForged.find((record) => record.id === 'confirm_forged')).toMatchObject({
      status: 'approved',
    });

    // A record with an unparseable expiry is dropped (fail closed) and never
    // authorises a deletion.
    const invalidExpiry: OwnerConfirmation = {
      ...forged,
      id: 'confirm_badexpiry',
      conversation_id: conversationId,
      expires_at: 'not-a-date',
    };
    await fs.writeFile(
      confirmationsFile(harness, conversationId),
      `${JSON.stringify([...storedAfterForged, invalidExpiry], null, 2)}\n`,
      'utf8',
    );
    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    // The existing pending confirmation is reused; nothing was consumed.
    const afterInvalidExpiry = await onlyPendingConfirmation(harness, conversationId);
    expect(afterInvalidExpiry.id).toBe(next.id);
    expect(await fs.readFile(file, 'utf8')).toContain('name: Daily review');
  });

  it('spends one approval at most once under concurrent identical calls', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    await createTrigger(harness, conversationId);
    needsConfirmation(
      await callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    const pending = await onlyPendingConfirmation(harness, conversationId);
    await decide(harness, conversationId, pending.id, 'approve');

    const results = await Promise.allSettled([
      callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
      callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    ]);
    const fulfilled = results.filter(
      (result): result is PromiseFulfilledResult<unknown> => result.status === 'fulfilled',
    );
    expect(fulfilled).toHaveLength(2);
    const deleted = fulfilled.filter(
      (result) => JSON.stringify(result.value) === JSON.stringify({ deleted: true, id: 'daily-review' }),
    );
    expect(deleted).toHaveLength(1);
    const askedAgain = fulfilled.filter(
      (result) => (result.value as { needs_confirmation?: boolean }).needs_confirmation === true,
    );
    expect(askedAgain).toHaveLength(1);

    const lines = (await actionLog(harness, conversationId)).filter(
      (entry) => entry.confirmation_id === pending.id && entry.decision === 'allowed',
    );
    expect(lines).toHaveLength(1);
    await expect(stat(triggerFile(harness, 'daily-review'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('does not recreate a deleted conversation directory for late or in-flight tool calls', async () => {
    const harness = await setup();
    const conversationId = await openConversation(harness);
    await createTrigger(harness, conversationId);
    const dir = conversationDir(harness, conversationId);
    expect(await fs.readdir(dir)).toContain('conversation.yaml');

    const deleted = await harness.app.inject({
      method: 'DELETE',
      url: `/api/conversations/${conversationId}`,
      payload: {},
    });
    expect(deleted.statusCode).toBe(200);
    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });

    // A non-destructive call that was already authorised still returns its
    // result, but the missing action log is skipped instead of recreated.
    const listed = (await callTool(harness, conversationId, 'brook_trigger_list', {})) as {
      triggers: unknown[];
    };
    expect(listed.triggers).toHaveLength(1);
    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });

    // A destructive call fails closed without creating the directory either.
    const failed = await toolError(
      callTool(harness, conversationId, 'brook_trigger_delete', {
        id: 'daily-review',
        revision: 1,
      }),
    );
    expect(failed).toMatchObject({
      code: 'not_found',
      httpStatus: 404,
      details: { reason: 'conversation_not_found' },
    });
    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(actionsFile(harness, conversationId))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(stat(confirmationsFile(harness, conversationId))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    // Nothing orphans the conversation back into the listing.
    const list = (await harness.app.inject({ method: 'GET', url: '/api/conversations' })).json() as {
      conversations: Array<{ id: string }>;
    };
    expect(list.conversations.some((item) => item.id === conversationId)).toBe(false);
  });
});
