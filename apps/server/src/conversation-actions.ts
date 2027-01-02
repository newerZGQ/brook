import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  TRIGGER_ID_PATTERN,
  ownerConfirmationSchema,
  type ConversationActionLogEntry,
  type OwnerConfirmation,
  type OwnerConfirmationDecision,
} from '@brook/contracts';
import { AppError, randomId, sha256 } from '@brook/core';

/**
 * Conversation action audit log + owner confirmations for destructive tools
 * (D-2).
 *
 * Both files live in the conversation directory next to `conversation.yaml`:
 * - `actions.jsonl` — append-only, normally one line per tool call, never the
 *   arguments themselves (only their sha256 digest). An approved destructive
 *   call writes an `allowed`/`ok` intent line before its side effect and, if
 *   the action then fails, appends a correction line (`error`/`error`, same
 *   `confirmation_id`); readers take the last line per `confirmation_id`;
 * - `confirmations.json` — owner-side confirmation records for the destructive
 *   tools in `DESTRUCTIVE_CONVERSATION_TOOLS`.
 *
 * Neither writer creates the conversation directory: a tool call that finishes
 * after the owner deleted the conversation must never resurrect the directory.
 */

export const ACTIONS_FILE = 'actions.jsonl';
export const CONFIRMATIONS_FILE = 'confirmations.json';

/**
 * Destructive conversation tools: a call never applies until the owner
 * approved this exact tool + arguments. The set is the single place where the
 * list grows; today it holds only `brook_trigger_delete` (D-2 first slice).
 */
export const DESTRUCTIVE_CONVERSATION_TOOLS: ReadonlySet<string> = new Set([
  'brook_trigger_delete',
]);

/** A pending request the owner has not decided yet expires after this long. */
export const CONFIRMATION_PENDING_TTL_MS = 15 * 60 * 1000;
/** An owner decision (approve or reject) is valid for this long. */
export const CONFIRMATION_DECISION_TTL_MS = 10 * 60 * 1000;
/** Decided records are kept this long for reconciliation, then pruned. */
export const CONFIRMATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Canonical JSON: object keys sorted, no insignificant whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item ?? null)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const item = record[key];
    if (item === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
  }
  return `{${parts.join(',')}}`;
}

/**
 * sha256 over the canonical JSON of the tool arguments. The raw arguments are
 * never written to the action log or to the confirmation record.
 */
export function actionArgsDigest(args: unknown): string {
  return sha256(canonicalJson(args ?? {}));
}

export function conversationDirectory(workspaceRoot: string, conversationId: string): string {
  return path.join(workspaceRoot, 'conversations', conversationId);
}

export function conversationActionsPath(workspaceRoot: string, conversationId: string): string {
  return path.join(conversationDirectory(workspaceRoot, conversationId), ACTIONS_FILE);
}

export function conversationConfirmationsPath(
  workspaceRoot: string,
  conversationId: string,
): string {
  return path.join(conversationDirectory(workspaceRoot, conversationId), CONFIRMATIONS_FILE);
}

/**
 * Append one action-log line (append-only, fsync'd, one JSON object per line).
 * Deliberately opens the file directly instead of going through
 * `appendLinesFsync`: that helper calls `ensureDir`, which would recreate a
 * deleted conversation directory. When the directory is gone this rejects with
 * `ENOENT` and the caller decides (`required=false` skips, `required=true`
 * fails closed) without creating anything.
 */
export async function appendConversationAction(
  workspaceRoot: string,
  conversationId: string,
  entry: ConversationActionLogEntry,
): Promise<void> {
  // The tool name comes from the model, so keep the line inside the contract
  // bounds instead of writing a line readers would discard (CR-6).
  const safeEntry: ConversationActionLogEntry = {
    ...entry,
    tool: entry.tool.slice(0, 100) || 'unknown',
    ...(entry.turn_id !== undefined ? { turn_id: entry.turn_id.slice(0, 200) } : {}),
    ...(entry.error_code !== undefined ? { error_code: entry.error_code.slice(0, 100) } : {}),
    ...(entry.confirmation_id !== undefined
      ? { confirmation_id: entry.confirmation_id.slice(0, 200) }
      : {}),
  };
  const handle = await fs.open(conversationActionsPath(workspaceRoot, conversationId), 'a');
  try {
    await handle.writeFile(`${JSON.stringify(safeEntry)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Single-line description of a destructive call for the owner. Only a strictly
 * valid Trigger id is quoted; anything else is described without touching the
 * raw argument text.
 */
export function summarizeDestructiveToolCall(tool: string, args: Record<string, unknown>): string {
  if (tool === 'brook_trigger_delete') {
    const rawId = typeof args.id === 'string' ? args.id : '';
    const safeId = rawId.length <= 64 && TRIGGER_ID_PATTERN.test(rawId) ? rawId : null;
    const revision =
      typeof args.revision === 'number' && Number.isInteger(args.revision) ? args.revision : null;
    if (!safeId) return 'Delete a Trigger';
    return revision === null
      ? `Delete Trigger "${safeId}"`
      : `Delete Trigger "${safeId}" (revision ${revision})`;
  }
  return `Run destructive tool ${tool}`;
}

export type ConfirmationLookupState = 'none' | 'pending' | 'approved' | 'rejected';

export interface ConfirmationLookup {
  /** The owner decision that currently applies to this exact tool + arguments. */
  state: ConfirmationLookupState;
  confirmation: OwnerConfirmation | null;
}

/** The confirmation operations the tool layer needs (see ConversationToolboxHooks). */
export type ToolConfirmationHooks = Pick<
  ConversationConfirmationStore,
  'lookup' | 'request' | 'consume'
>;

export interface ConfirmationStoreOptions {
  log?: (message: string, details?: Record<string, unknown>) => void;
}

/**
 * Owner-side confirmations for destructive conversation tools, persisted in
 * `conversations/<id>/confirmations.json`. Every read-modify-write runs
 * through a per-conversation queue, so one approval can never be consumed
 * twice and a decision is durable before the tool runs.
 */
export class ConversationConfirmationStore {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly dirOf: (conversationId: string) => string,
    private readonly options: ConfirmationStoreOptions = {},
  ) {}

  private file(conversationId: string): string {
    return path.join(this.dirOf(conversationId), CONFIRMATIONS_FILE);
  }

  private enqueue<T>(conversationId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(conversationId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(conversationId, tail);
    void tail.then(() => {
      if (this.queues.get(conversationId) === tail) this.queues.delete(conversationId);
    });
    return run;
  }

  private alive(record: OwnerConfirmation, nowMs: number): boolean {
    if (record.status === 'consumed') return false;
    const expires = Date.parse(record.expires_at);
    // An unparseable deadline is treated as expired (fail closed), matching keep().
    return Number.isFinite(expires) && expires > nowMs;
  }

  private keep(record: OwnerConfirmation, nowMs: number): boolean {
    const expires = Date.parse(record.expires_at);
    if (!Number.isFinite(expires)) return false;
    // Keep unexpired records and decided records still inside the retention window.
    return expires + CONFIRMATION_RETENTION_MS > nowMs;
  }

  private async read(conversationId: string): Promise<OwnerConfirmation[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file(conversationId), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.options.log?.('ignoring unreadable conversation confirmations file', {
        conversationId,
      });
      return [];
    }
    if (!Array.isArray(parsed)) {
      this.options.log?.('ignoring malformed conversation confirmations file', {
        conversationId,
      });
      return [];
    }
    const records: OwnerConfirmation[] = [];
    for (const item of parsed) {
      const result = ownerConfirmationSchema.safeParse(item);
      if (result.success) records.push(result.data);
      else this.options.log?.('skipping invalid confirmation record', { conversationId });
    }
    return records;
  }

  /**
   * Atomic write inside the existing conversation directory. Unlike
   * `atomicWrite` this never `ensureDir`s: a late confirmation write must not
   * recreate a conversation the owner deleted.
   */
  private async write(conversationId: string, records: OwnerConfirmation[]): Promise<void> {
    const file = this.file(conversationId);
    const dir = path.dirname(file);
    const tmp = path.join(
      dir,
      `.tmp-${path.basename(file)}-${process.pid}-${randomBytes(6).toString('hex')}`,
    );
    const handle = await fs.open(tmp, 'w');
    try {
      await handle.writeFile(`${JSON.stringify(records, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.rename(tmp, file);
    } catch (error) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
    try {
      const dh = await fs.open(dir, 'r');
      try {
        await dh.sync();
      } finally {
        await dh.close();
      }
    } catch {
      // Directory fsync is not available on every platform/filesystem.
    }
  }

  /** Records still waiting for the owner. */
  async pending(conversationId: string, now: Date = new Date()): Promise<OwnerConfirmation[]> {
    const nowMs = now.getTime();
    const records = (await this.read(conversationId)).filter(
      (record) =>
        record.conversation_id === conversationId &&
        record.status === 'pending' &&
        this.alive(record, nowMs),
    );
    records.sort((a, b) => a.created_at.localeCompare(b.created_at));
    return records;
  }

  /**
   * What the owner has decided for this exact tool + arguments: an approved or
   * rejected decision still inside its window, a pending request, or nothing.
   */
  async lookup(
    conversationId: string,
    tool: string,
    argsDigest: string,
    now: Date = new Date(),
  ): Promise<ConfirmationLookup> {
    const nowMs = now.getTime();
    const candidates = (await this.read(conversationId))
      .filter(
        (record) =>
          record.conversation_id === conversationId &&
          record.tool === tool &&
          record.args_digest === argsDigest &&
          this.alive(record, nowMs),
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    const approved = candidates.find((record) => record.status === 'approved');
    if (approved) return { state: 'approved', confirmation: approved };
    const pending = candidates.find((record) => record.status === 'pending');
    if (pending) return { state: 'pending', confirmation: pending };
    const rejected = candidates.find((record) => record.status === 'rejected');
    if (rejected) return { state: 'rejected', confirmation: rejected };
    return { state: 'none', confirmation: null };
  }

  /**
   * Ask the owner to confirm one destructive call. An open request for the
   * same tool + arguments is reused instead of creating a second one.
   */
  async request(
    conversationId: string,
    input: { tool: string; args_digest: string; summary: string },
    now: Date = new Date(),
  ): Promise<OwnerConfirmation> {
    return this.enqueue(conversationId, async () => {
      const nowMs = now.getTime();
      const records = (await this.read(conversationId)).filter((record) =>
        this.keep(record, nowMs),
      );
      const existing = records.find(
        (record) =>
          record.conversation_id === conversationId &&
          record.tool === input.tool &&
          record.args_digest === input.args_digest &&
          record.status === 'pending' &&
          this.alive(record, nowMs),
      );
      if (existing) return existing;
      const record = ownerConfirmationSchema.parse({
        schema: 'owner-confirmation/v1',
        id: randomId('confirm'),
        conversation_id: conversationId,
        tool: input.tool,
        args_digest: input.args_digest,
        summary: input.summary,
        status: 'pending',
        created_at: now.toISOString(),
        expires_at: new Date(nowMs + CONFIRMATION_PENDING_TTL_MS).toISOString(),
        decided_at: null,
        consumed_at: null,
      });
      records.push(record);
      await this.write(conversationId, records);
      return record;
    });
  }

  /**
   * Owner decision (only the owner-facing HTTP route calls this). Approving
   * re-arms `expires_at` so the decision covers the next call for a short
   * window instead of lasting forever.
   */
  async decide(
    conversationId: string,
    confirmationId: string,
    decision: OwnerConfirmationDecision,
    now: Date = new Date(),
  ): Promise<OwnerConfirmation> {
    return this.enqueue(conversationId, async () => {
      const nowMs = now.getTime();
      const records = (await this.read(conversationId)).filter((record) =>
        this.keep(record, nowMs),
      );
      const record = records.find(
        (item) => item.id === confirmationId && item.conversation_id === conversationId,
      );
      if (!record) {
        throw new AppError('not_found', `confirmation not found: ${confirmationId}`, undefined, 404);
      }
      const nextStatus = decision === 'approve' ? 'approved' : 'rejected';
      if (record.status === nextStatus) return record;
      if (record.status !== 'pending') {
        throw new AppError(
          'state_conflict',
          `confirmation is already ${record.status}`,
          { reason: 'confirmation_already_decided', status: record.status },
          409,
        );
      }
      if (Date.parse(record.expires_at) <= nowMs) {
        throw new AppError(
          'state_conflict',
          'confirmation has expired; the assistant has to request it again',
          { reason: 'confirmation_expired' },
          409,
        );
      }
      record.status = nextStatus;
      record.decided_at = now.toISOString();
      record.expires_at = new Date(nowMs + CONFIRMATION_DECISION_TTL_MS).toISOString();
      await this.write(conversationId, records);
      return record;
    });
  }

  /**
   * Spend an approval: returns the consumed record, or null when the approval
   * is unknown, already used or expired. One approval covers exactly one call.
   */
  async consume(
    conversationId: string,
    confirmationId: string,
    now: Date = new Date(),
  ): Promise<OwnerConfirmation | null> {
    return this.enqueue(conversationId, async () => {
      const nowMs = now.getTime();
      const records = (await this.read(conversationId)).filter((record) =>
        this.keep(record, nowMs),
      );
      const record = records.find(
        (item) => item.id === confirmationId && item.conversation_id === conversationId,
      );
      if (!record || record.status !== 'approved' || !this.alive(record, nowMs)) return null;
      record.status = 'consumed';
      record.consumed_at = now.toISOString();
      await this.write(conversationId, records);
      return record;
    });
  }
}
