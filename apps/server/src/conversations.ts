import { randomBytes, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  agentConversationSchema,
  conversationIdSchema,
  conversationMessageSchema,
  conversationRecommendationSchema,
  type AgentConversation,
  type ConversationVariantBadge,
  type ConversationDetail,
  type ConversationMessage,
  type ConversationRecommendation,
  type ConversationSummary,
  type ConversationTarget,
  type ConversationTargetKind,
  type ConversationTargetSource,
  type CreateConversationInput,
  type OwnerConfirmation,
  type OwnerConfirmationDecision,
  type RecommendationCandidate,
  type SseEvent,
  type WorkflowVariantSummary,
} from '@brook/contracts';
import {
  AGENT_PROTOCOL_VERSION,
  type AgentRuntimeRegistry,
  type ConversationTurnHost,
  type ConversationTurnRequest,
  type ConversationTurnResult,
  type ResolvedAgentProfile,
} from '@brook/agent-runtime';
import {
  AppError,
  appendLinesFsync,
  atomicWrite,
  randomToken,
  toYaml,
  type ProductService,
} from '@brook/core';
import {
  AGENT_SKILLS,
  agentSkillCatalog,
  agentSkillsDir,
  seedAgentSkills,
} from './conversation-skills.js';
import { ConversationConfirmationStore } from './conversation-actions.js';
import { VariantService } from './variants.js';
import {
  ConversationToolbox,
  type BrookToolDefinition,
  type ConversationToolboxHooks,
  type ToolExecutionContext,
} from './conversation-tools.js';

interface ActiveTurn {
  turnId: string;
  token: string;
  controller: AbortController;
  startedAt: string;
}

export interface ConversationManagerOptions {
  service: ProductService;
  runtimes: AgentRuntimeRegistry;
  /** Workspace this manager serves (server-bound; never an input). */
  workspaceId: string;
  /** `<appDataDir>/workspaces/<workspaceId>`: the data root of this manager. */
  workspaceRoot: string;
  toolApiBase: string;
  mcpServerPath: string;
  emitSse: (event: SseEvent) => void;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

export interface ActiveTurnCredentials {
  turnId: string;
  token: string;
}

const CONVERSATION_FILE = 'conversation.yaml';
const MESSAGES_FILE = 'messages.jsonl';
const RECOMMENDATIONS_FILE = 'recommendations.jsonl';
const TARGET_HISTORY_FILE = 'target_history.jsonl';

export interface SetTargetInternalInput {
  kind: ConversationTargetKind;
  id: string;
  source: ConversationTargetSource;
  recommendationId?: string;
}

export interface AddRecommendationInput {
  candidates: Array<{ kind: ConversationTargetKind; id: string; reason: string }>;
  note?: string;
}

interface TargetHistoryLine {
  at: string;
  from: ConversationTarget | null;
  to: ConversationTarget | null;
  source: ConversationTargetSource;
}

function latestRecommendations(
  records: ConversationRecommendation[],
): Map<string, ConversationRecommendation> {
  const latest = new Map<string, ConversationRecommendation>();
  for (const record of records) latest.set(record.id, record);
  return latest;
}

function currentOpenRecommendation(
  records: ConversationRecommendation[],
): ConversationRecommendation | null {
  for (const record of latestRecommendations(records).values()) {
    if (record.status === 'open') return record;
  }
  return null;
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function tokenMatches(expected: string, actual: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function deriveTitle(messages: ConversationMessage[]): string {
  const first = messages.find((message) => message.role === 'user');
  if (!first) return 'New conversation';
  const line = first.text.replace(/\s+/g, ' ').trim();
  if (!line) return 'New conversation';
  return line.length > 64 ? `${line.slice(0, 63)}…` : line;
}

/**
 * Selector order for conversation runtimes: DSH first, then Codex, then any
 * other runtime, with the simulated runtime last. Mirrors the Settings runtime
 * selector so the automatic default matches what the owner sees.
 */
function conversationRuntimeRank(id: string, adapter: string): number {
  if (id === 'dsh') return 0;
  if (id === 'codex') return 1;
  if (adapter === 'builtin:fake') return 99;
  return 50;
}

/**
 * File-backed lightweight conversation state.
 *
 * conversation.yaml stores the runtime/model route and SDK session pointer.
 * messages.jsonl is a presentation mirror only: it is never replayed as model
 * context. Tool calls are not replayed either, but they are audited: one line
 * per call in actions.jsonl (`at` / `tool` / `args_digest` / `decision` /
 * `result_status`; the arguments themselves are never stored) and, for
 * destructive tools, the owner confirmation in confirmations.json.
 */
export class ConversationManager {
  readonly toolbox: ConversationToolbox;
  readonly variants: VariantService;
  readonly confirmations: ConversationConfirmationStore;
  private readonly conversationsDir: string;
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly lastErrors = new Map<string, { code: string; message: string }>();
  private readonly stateQueues = new Map<string, Promise<void>>();
  private closed = false;

  constructor(private readonly options: ConversationManagerOptions) {
    this.conversationsDir = path.join(options.workspaceRoot, 'conversations');
    this.confirmations = new ConversationConfirmationStore(
      (id) => this.conversationDir(id),
      { ...(options.log ? { log: options.log } : {}) },
    );
    this.variants = new VariantService({
      service: options.service,
      workspaceRoot: options.workspaceRoot,
      log: options.log,
      enqueue: (id, task) => this.enqueueState(id, task),
      notify: (id) => this.notify(id),
      readTarget: (id) => this.getTarget(id),
      setTarget: async (id, input) => {
        await this.setTarget(id, { kind: input.kind, id: input.id, source: input.source });
      },
      conversationDir: (id) => this.conversationDir(id),
      assertConversation: async (id) => {
        await this.readMeta(id);
      },
    });
    const hooks: ConversationToolboxHooks = {
      confirmations: this.confirmations,
      resolveTarget: (id) => this.getTarget(id),
      bindTarget: async (id, input) => {
        const detail = await this.setTarget(id, {
          kind: input.kind,
          id: input.id,
          source: input.source,
        });
        if (!detail.target) {
          throw new AppError('internal_error', 'conversation target was not persisted', undefined, 500);
        }
        return detail.target;
      },
      submitRecommendation: (id, input) => this.addRecommendation(id, input),
      recordProject: (id, projectId) => this.addProjectRef(id, projectId),
      variants: {
        list: (id) => this.variants.list(id),
        get: (id, variantId) => this.variants.get(id, variantId),
        create: (id, input) => this.variants.create(id, input),
        update: (id, variantId, input) => this.variants.update(id, variantId, input),
        discard: (id, variantId) => this.variants.discard(id, variantId),
        saveAsWorkflow: (id, variantId, input) =>
          this.variants.saveAsWorkflow(id, variantId, input),
        baseStatusOf: (variant) => this.variants.baseStatusOf(variant),
        appendUseEvent: (event) => this.variants.appendUseEvent(event),
        listUseEvents: (filter) => this.variants.listUseEvents(filter),
      },
    };
    this.toolbox = new ConversationToolbox(
      options.service,
      options.workspaceRoot,
      options.log,
      hooks,
    );
  }

  async initialize(): Promise<void> {
    await fs.mkdir(this.conversationsDir, { recursive: true });
    await seedAgentSkills(this.options.workspaceRoot);
  }

  /** True when this workspace has a readable conversation directory for `id`. */
  async hasConversation(id: string): Promise<boolean> {
    if (!conversationIdSchema.safeParse(id).success) return false;
    return this.conversationExists(id);
  }

  /**
   * A conversation belongs to the workspace recorded in its metadata. Missing
   * metadata is a legacy file and belongs to the containing workspace; a
   * mismatching value means the directory was copied or misplaced, so the
   * conversation is refused (never listed, treated as not found).
   */
  private assertConversationOwner(id: string, meta: AgentConversation): void {
    if (meta.workspaceId === undefined) return;
    if (meta.workspaceId !== this.options.workspaceId) {
      this.options.log?.('conversation workspace mismatch', {
        conversationId: id,
        expected: this.options.workspaceId,
        found: meta.workspaceId,
      });
      throw new AppError('not_found', `conversation not found: ${id}`, undefined, 404);
    }
  }

  private conversationDir(id: string): string {
    if (!conversationIdSchema.safeParse(id).success) {
      throw new AppError('not_found', `conversation not found: ${id}`, undefined, 404);
    }
    return path.join(this.conversationsDir, id);
  }

  private metaPath(id: string): string {
    return path.join(this.conversationDir(id), CONVERSATION_FILE);
  }

  private messagesPath(id: string): string {
    return path.join(this.conversationDir(id), MESSAGES_FILE);
  }

  private recommendationsPath(id: string): string {
    return path.join(this.conversationDir(id), RECOMMENDATIONS_FILE);
  }

  private targetHistoryPath(id: string): string {
    return path.join(this.conversationDir(id), TARGET_HISTORY_FILE);
  }

  private async readMeta(id: string): Promise<AgentConversation> {
    let raw: string;
    try {
      raw = await fs.readFile(this.metaPath(id), 'utf8');
    } catch (error) {
      if (isEnoent(error)) {
        throw new AppError('not_found', `conversation not found: ${id}`, undefined, 404);
      }
      throw error;
    }
    let parsedJson: unknown;
    try {
      parsedJson = YAML.parse(raw);
    } catch (error) {
      throw new AppError(
        'bad_request',
        `conversation "${id}" is not valid YAML: ${(error as Error).message}`,
      );
    }
    const parsed = agentConversationSchema.safeParse(parsedJson);
    if (!parsed.success || parsed.data.id !== id) {
      throw new AppError('bad_request', `conversation "${id}" has invalid metadata`, {
        errors: parsed.success ? [] : parsed.error.issues,
      });
    }
    this.assertConversationOwner(id, parsed.data);
    return parsed.data;
  }

  private async writeMeta(meta: AgentConversation): Promise<void> {
    // The owning workspace is server-written on every persist (legacy files
    // without the field are backfilled).
    meta.workspaceId = this.options.workspaceId;
    await atomicWrite(this.metaPath(meta.id), toYaml(meta));
  }

  /** False once the conversation has been deleted; guards against recreating its files. */
  private async conversationExists(id: string): Promise<boolean> {
    try {
      await fs.access(this.metaPath(id));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Serialize every state mutation for one conversation (metadata, target,
   * recommendations, project references) so an asynchronous session_ref write
   * or a binding change cannot overwrite a newer file state.
   */
  private enqueueState<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.stateQueues.get(id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.stateQueues.set(id, tail);
    void tail.then(() => {
      if (this.stateQueues.get(id) === tail) this.stateQueues.delete(id);
    });
    return run;
  }

  private enqueueMeta(
    id: string,
    mutate: (meta: AgentConversation) => void,
  ): Promise<AgentConversation> {
    return this.enqueueState(id, async () => {
      const meta = await this.readMeta(id);
      mutate(meta);
      meta.updated_at = new Date().toISOString();
      await this.writeMeta(meta);
      return meta;
    });
  }

  private async readRecommendations(id: string): Promise<ConversationRecommendation[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.recommendationsPath(id), 'utf8');
    } catch (error) {
      if (isEnoent(error)) return [];
      throw error;
    }
    const records: ConversationRecommendation[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = conversationRecommendationSchema.safeParse(JSON.parse(line));
        if (parsed.success) {
          records.push(parsed.data);
        } else {
          this.options.log?.('skipping invalid recommendation line', {
            conversationId: id,
          });
        }
      } catch {
        this.options.log?.('skipping malformed recommendation line', { conversationId: id });
      }
    }
    return records;
  }

  private async appendRecommendation(
    id: string,
    record: ConversationRecommendation,
  ): Promise<void> {
    await appendLinesFsync(this.recommendationsPath(id), [JSON.stringify(record)]);
  }

  private async appendTargetHistory(id: string, entry: TargetHistoryLine): Promise<void> {
    await appendLinesFsync(this.targetHistoryPath(id), [JSON.stringify(entry)]);
  }

  private async readMessages(id: string): Promise<ConversationMessage[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.messagesPath(id), 'utf8');
    } catch (error) {
      if (isEnoent(error)) return [];
      throw error;
    }
    const messages: ConversationMessage[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = conversationMessageSchema.safeParse(JSON.parse(line));
        if (parsed.success) messages.push(parsed.data);
      } catch {
        // The UI mirror is best-effort; a malformed line never blocks resume.
      }
    }
    return messages;
  }

  private summary(
    meta: AgentConversation,
    messages: ConversationMessage[],
    badges?: ConversationVariantBadge[],
  ): ConversationSummary {
    return {
      id: meta.id,
      title: deriveTitle(messages),
      runtime: meta.runtime,
      ...(meta.model ? { model: meta.model } : {}),
      ...(meta.provider ? { provider: meta.provider } : {}),
      ...(meta.reasoning_effort ? { reasoning_effort: meta.reasoning_effort } : {}),
      ...(meta.project_id ? { project_id: meta.project_id } : {}),
      target: meta.target ?? null,
      projects: meta.projects ?? [],
      created_at: meta.created_at,
      updated_at: meta.updated_at,
      message_count: messages.length,
      running: this.activeTurns.has(meta.id),
      ...(badges && badges.length > 0 ? { variants: badges } : {}),
    };
  }

  async listConversations(): Promise<ConversationSummary[]> {
    let entries;
    try {
      entries = await fs.readdir(this.conversationsDir, { withFileTypes: true });
    } catch (error) {
      if (isEnoent(error)) return [];
      throw error;
    }
    const summaries: ConversationSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!conversationIdSchema.safeParse(entry.name).success) continue;
      try {
        const meta = await this.readMeta(entry.name);
        let badges: ConversationVariantBadge[] | undefined;
        try {
          badges = await this.variants.listBadges(entry.name);
        } catch (error) {
          this.options.log?.('skipping unreadable conversation variants', {
            conversationId: entry.name,
            error: String((error as Error).message ?? error),
          });
        }
        summaries.push(this.summary(meta, await this.readMessages(entry.name), badges));
      } catch (error) {
        this.options.log?.('skipping unreadable conversation', {
          conversationId: entry.name,
          error: String((error as Error).message ?? error),
        });
      }
    }
    summaries.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return summaries;
  }

  async getConversation(id: string): Promise<ConversationDetail> {
    const meta = await this.readMeta(id);
    const messages = await this.readMessages(id);
    const running = this.activeTurns.has(id);
    const error = this.lastErrors.get(id);
    const last = messages[messages.length - 1];
    const openRecommendation = currentOpenRecommendation(await this.readRecommendations(id));
    let variants: WorkflowVariantSummary[] | undefined;
    try {
      const list = await this.variants.list(id);
      if (list.length > 0) variants = list;
    } catch (listError) {
      this.options.log?.('failed to read conversation variants', {
        conversationId: id,
        error: String((listError as Error).message ?? listError),
      });
    }
    const { variants: _badges, ...base } = this.summary(meta, messages);
    let pendingConfirmations: OwnerConfirmation[] = [];
    try {
      pendingConfirmations = await this.confirmations.pending(id);
    } catch (confirmError) {
      this.options.log?.('failed to read conversation confirmations', {
        conversationId: id,
        error: String((confirmError as Error).message ?? confirmError),
      });
    }
    return {
      ...base,
      ...(variants ? { variants } : {}),
      messages,
      open_recommendation: openRecommendation,
      running,
      ...(pendingConfirmations.length > 0 ? { pending_confirmations: pendingConfirmations } : {}),
      ...(error ? { error } : {}),
      unanswered: !running && last?.role === 'user',
    };
  }

  /**
   * Owner decision on a destructive-action confirmation (D-2 F-2). Only the
   * owner-facing HTTP route reaches this; the conversation tools can neither
   * approve nor create a confirmation on the model's behalf.
   */
  async decideConfirmation(
    conversationId: string,
    confirmationId: string,
    decision: OwnerConfirmationDecision,
  ): Promise<OwnerConfirmation> {
    await this.readMeta(conversationId);
    const confirmation = await this.confirmations.decide(
      conversationId,
      confirmationId,
      decision,
    );
    this.notify(conversationId);
    return confirmation;
  }

  /**
   * Current execution target plus whether the conversation metadata exists.
   * Only a missing conversation maps to `exists: false`; other read errors
   * (corrupt YAML, IO) propagate so callers fail closed.
   */
  async getTarget(
    conversationId: string,
  ): Promise<{ exists: boolean; target: ConversationTarget | null }> {
    let meta: AgentConversation;
    try {
      meta = await this.readMeta(conversationId);
    } catch (error) {
      if (error instanceof AppError && error.code === 'not_found') {
        return { exists: false, target: null };
      }
      throw error;
    }
    return { exists: true, target: meta.target ?? null };
  }

  /**
   * Bind or rebind the conversation's execution target. The target must exist
   * and pass server-side validation. Rebinding appends to target_history.jsonl
   * and advances the open recommendation (accepted / superseded).
   */
  async setTarget(
    conversationId: string,
    input: SetTargetInternalInput,
  ): Promise<ConversationDetail> {
    await this.readMeta(conversationId);
    const { kind, id } = input;
    const resolved = await this.options.service.startCandidates({
      targets: [{ kind, id }],
      limit: 1,
    });
    const candidate = resolved.candidates[0];
    if (!candidate) {
      throw new AppError('bad_request', `${kind} not found: ${id}`, {
        reason: 'target_not_found',
        kind,
        id,
      });
    }
    if (!candidate.valid) {
      throw new AppError(
        'state_conflict',
        `${kind} "${id}" is not valid; fix its validation errors before binding it`,
        {
          reason: 'target_invalid',
          kind,
          id,
          validation: candidate.validation,
        },
        409,
      );
    }
    const next: ConversationTarget = {
      kind,
      id,
      name: candidate.name,
      revision: candidate.revision,
    };
    await this.enqueueState(conversationId, async () => {
      const meta = await this.readMeta(conversationId);
      const previous = meta.target ?? null;
      const changed =
        !previous ||
        previous.kind !== next.kind ||
        previous.id !== next.id ||
        previous.revision !== next.revision;
      const now = new Date().toISOString();
      if (changed) {
        meta.target = next;
        meta.updated_at = now;
        await this.writeMeta(meta);
        try {
          await this.appendTargetHistory(conversationId, {
            at: now,
            from: previous,
            to: next,
            source: input.source,
          });
        } catch (error) {
          this.options.log?.('target_history append failed', {
            conversationId,
            error: String((error as Error).message ?? error),
          });
        }
      }
      try {
        const open = currentOpenRecommendation(
          await this.readRecommendations(conversationId),
        );
        if (open) {
          const accepts =
            input.recommendationId === open.id &&
            open.candidates.some(
              (item) => item.kind === next.kind && item.id === next.id,
            );
          const decided = now;
          await this.appendRecommendation(conversationId, {
            ...open,
            status: accepts ? 'accepted' : 'superseded',
            decided_at: decided,
          });
        }
      } catch (error) {
        this.options.log?.('recommendation append failed', {
          conversationId,
          error: String((error as Error).message ?? error),
        });
      }
    });
    this.notify(conversationId);
    return this.getConversation(conversationId);
  }

  /** Remove the current binding. The change is recorded in target_history.jsonl. */
  async clearTarget(
    conversationId: string,
    input: { source?: ConversationTargetSource } = {},
  ): Promise<ConversationDetail> {
    await this.readMeta(conversationId);
    await this.enqueueState(conversationId, async () => {
      const meta = await this.readMeta(conversationId);
      const previous = meta.target ?? null;
      if (!previous) return;
      delete meta.target;
      const now = new Date().toISOString();
      meta.updated_at = now;
      await this.writeMeta(meta);
      try {
        await this.appendTargetHistory(conversationId, {
          at: now,
          from: previous,
          to: null,
          source: input.source ?? 'manual',
        });
      } catch (error) {
        this.options.log?.('target_history append failed', {
          conversationId,
          error: String((error as Error).message ?? error),
        });
      }
    });
    this.notify(conversationId);
    return this.getConversation(conversationId);
  }

  /**
   * Persist a structured recommendation. The server fills name, revision,
   * validation and entry inputs from the library; unknown or invalid targets
   * are rejected before anything is written. At most one open recommendation
   * exists per conversation.
   */
  async addRecommendation(
    conversationId: string,
    input: AddRecommendationInput,
  ): Promise<ConversationRecommendation> {
    await this.readMeta(conversationId);
    const rawCandidates = Array.isArray(input.candidates) ? input.candidates : [];
    if (rawCandidates.length < 1 || rawCandidates.length > 3) {
      throw new AppError('bad_request', 'candidates must contain 1 to 3 items');
    }
    if (input.note !== undefined && input.note !== null && input.note.length > 500) {
      throw new AppError('bad_request', 'note must be at most 500 characters');
    }
    const seen = new Set<string>();
    const requested: Array<{ kind: ConversationTargetKind; id: string; reason: string }> = [];
    for (const item of rawCandidates) {
      if (item?.kind !== 'workflow' && item?.kind !== 'blueprint') {
        throw new AppError('bad_request', 'candidate kind must be workflow or blueprint');
      }
      if (typeof item.id !== 'string' || !item.id.trim()) {
        throw new AppError('bad_request', 'candidate id must not be empty');
      }
      if (typeof item.reason !== 'string' || !item.reason.trim()) {
        throw new AppError('bad_request', 'candidate reason is required');
      }
      if (item.reason.length > 500) {
        throw new AppError('bad_request', 'candidate reason must be at most 500 characters');
      }
      const key = `${item.kind}\u0000${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      requested.push({ kind: item.kind, id: item.id, reason: item.reason });
    }
    const resolved = await this.options.service.startCandidates({
      targets: requested.map((item) => ({ kind: item.kind, id: item.id })),
      limit: requested.length,
    });
    const byKey = new Map(
      resolved.candidates.map((candidate) => [
        `${candidate.kind}\u0000${candidate.id}`,
        candidate,
      ]),
    );
    // Preserve the caller's order: the first candidate is the primary one.
    const candidates: RecommendationCandidate[] = [];
    for (const item of requested) {
      const found = byKey.get(`${item.kind}\u0000${item.id}`);
      if (!found) {
        throw new AppError('bad_request', `${item.kind} not found: ${item.id}`, {
          reason: 'target_not_found',
          kind: item.kind,
          id: item.id,
        });
      }
      if (!found.valid) {
        throw new AppError(
          'state_conflict',
          `${item.kind} "${item.id}" is not valid and cannot be recommended`,
          {
            reason: 'target_invalid',
            kind: item.kind,
            id: item.id,
            validation: found.validation,
          },
          409,
        );
      }
      candidates.push({
        kind: item.kind,
        id: item.id,
        name: found.name,
        revision: found.revision,
        reason: item.reason,
        entry_inputs: found.entry_inputs.map((entry) => ({ ...entry })),
        entry_inputs_status: found.entry_inputs_status,
      });
    }
    const note = input.note ?? null;
    const record = await this.enqueueState(conversationId, async () => {
      const now = new Date().toISOString();
      const open = currentOpenRecommendation(await this.readRecommendations(conversationId));
      if (open) {
        await this.appendRecommendation(conversationId, {
          ...open,
          status: 'superseded',
          decided_at: now,
        });
      }
      const created: ConversationRecommendation = {
        id: `rec-${randomBytes(6).toString('hex')}`,
        at: now,
        status: 'open',
        candidates,
        ...(note !== null ? { note } : {}),
      };
      await this.appendRecommendation(conversationId, created);
      return created;
    });
    this.notify(conversationId);
    return record;
  }

  /** Close the current open recommendation with status `dismissed`. */
  async dismissRecommendation(
    conversationId: string,
    recommendationId: string,
  ): Promise<ConversationDetail> {
    await this.readMeta(conversationId);
    await this.enqueueState(conversationId, async () => {
      const records = await this.readRecommendations(conversationId);
      const current = latestRecommendations(records).get(recommendationId);
      if (!current) {
        throw new AppError('not_found', `recommendation not found: ${recommendationId}`, undefined, 404);
      }
      if (current.status !== 'open') {
        throw new AppError(
          'state_conflict',
          `recommendation ${recommendationId} is not open (status: ${current.status})`,
          { status: current.status },
          409,
        );
      }
      await this.appendRecommendation(conversationId, {
        ...current,
        status: 'dismissed',
        decided_at: new Date().toISOString(),
      });
    });
    this.notify(conversationId);
    return this.getConversation(conversationId);
  }

  /** Record a project created or started from this conversation (FR-10). */
  async addProjectRef(conversationId: string, projectId: string): Promise<void> {
    await this.enqueueState(conversationId, async () => {
      const meta = await this.readMeta(conversationId);
      const projects = meta.projects ?? [];
      if (projects.includes(projectId)) return;
      meta.projects = [...projects, projectId].slice(-200);
      meta.updated_at = new Date().toISOString();
      await this.writeMeta(meta);
    });
    this.notify(conversationId);
  }

  /** Registered runtimes that declare conversation support, in selector order. */
  private conversationRuntimeIds(): string[] {
    const agentRuntimes = this.options.service.getConfig().agentRuntimes;
    const entries: Array<{ id: string; adapter: string }> = [];
    for (const id of this.options.runtimes.ids()) {
      const runtime = this.options.runtimes.get(id);
      if (!runtime) continue;
      if (runtime.describe().capabilities.conversation !== true) continue;
      entries.push({ id, adapter: agentRuntimes[id]?.adapter ?? '' });
    }
    entries.sort(
      (a, b) =>
        conversationRuntimeRank(a.id, a.adapter) - conversationRuntimeRank(b.id, b.adapter) ||
        a.id.localeCompare(b.id),
    );
    return entries.map((entry) => entry.id);
  }

  /**
   * The route a new conversation starts with. A request that names a runtime
   * uses that runtime; otherwise the Assistant defaults from Settings apply.
   * Omitted model/provider/reasoning effort inherit the configured default when
   * the conversation runs on the runtime the owner configured.
   */
  private resolveConversationRoute(input: CreateConversationInput): {
    runtime: string;
    model?: string;
    provider?: string;
    reasoning_effort?: string;
  } {
    const assistant = this.options.service.getConfig().assistant;
    const defaultRuntime =
      assistant.runtime.trim() || this.conversationRuntimeIds()[0] || '';
    if (!input.runtime && !defaultRuntime) {
      throw new AppError(
        'bad_request',
        'no conversation runtime is available; choose an Assistant runtime in Settings',
      );
    }
    const runtime = input.runtime ?? defaultRuntime;
    const inheritsDefaults = runtime === defaultRuntime;
    const pick = (explicit: string | undefined, configured: string): string | undefined => {
      if (explicit) return explicit;
      const value = configured.trim();
      return inheritsDefaults && value ? value : undefined;
    };
    return {
      runtime,
      model: pick(input.model, assistant.model),
      provider: pick(input.provider, assistant.provider),
      reasoning_effort: pick(input.reasoning_effort, assistant.reasoningEffort),
    };
  }

  async createConversation(input: CreateConversationInput): Promise<ConversationDetail> {
    const route = this.resolveConversationRoute(input);
    const runtime = this.options.runtimes.get(route.runtime);
    if (!runtime) {
      throw new AppError(
        'bad_request',
        input.runtime
          ? `agent runtime not found: ${route.runtime}`
          : `the Assistant runtime configured in Settings is not available: ${route.runtime}`,
      );
    }
    if (runtime.describe().capabilities.conversation !== true) {
      throw new AppError(
        'bad_request',
        `agent runtime "${route.runtime}" does not support conversations`,
      );
    }
    if (input.project_id) {
      const exists = (await this.options.service.listProjects()).some(
        (project) => project.id === input.project_id,
      );
      if (!exists) {
        throw new AppError('bad_request', `project not found: ${input.project_id}`);
      }
    }
    const id = `conv-${randomBytes(8).toString('hex')}`;
    const now = new Date().toISOString();
    const meta = agentConversationSchema.parse({
      schema: 'agent-conversation/v1',
      id,
      runtime: route.runtime,
      ...(route.model ? { model: route.model } : {}),
      ...(route.provider ? { provider: route.provider } : {}),
      ...(route.reasoning_effort ? { reasoning_effort: route.reasoning_effort } : {}),
      ...(input.project_id ? { project_id: input.project_id } : {}),
      workspaceId: this.options.workspaceId,
      created_at: now,
      updated_at: now,
    });
    await fs.mkdir(this.conversationDir(id), { recursive: true });
    await this.writeMeta(meta);
    this.notify(id);
    return this.getConversation(id);
  }

  /**
   * Append the user's display message, close the per-conversation turn lock in
   * memory, and start the runtime turn. The HTTP response does not wait for
   * model work; clients observe progress through running + conversation.changed.
   */
  async sendMessage(id: string, text: string): Promise<{ turnId: string }> {
    await this.readMeta(id);
    if (this.activeTurns.has(id)) {
      throw new AppError(
        'state_conflict',
        'a reply is already being generated in this conversation',
        undefined,
        409,
      );
    }
    if (!text.trim()) {
      throw new AppError('bad_request', 'message text must not be empty');
    }
    const turnId = `turn-${randomBytes(8).toString('hex')}`;
    const active: ActiveTurn = {
      turnId,
      token: randomToken(),
      controller: new AbortController(),
      startedAt: new Date().toISOString(),
    };
    this.activeTurns.set(id, active);
    this.lastErrors.delete(id);
    try {
      await appendLinesFsync(this.messagesPath(id), [
        JSON.stringify({ role: 'user', text, at: new Date().toISOString() }),
      ]);
      await this.enqueueMeta(id, () => undefined);
    } catch (error) {
      this.activeTurns.delete(id);
      throw error;
    }
    this.notify(id);
    void this.runTurn(id, turnId, text, active).catch((error) => {
      this.options.log?.('conversation turn crashed', {
        conversationId: id,
        turnId,
        error: String((error as Error).message ?? error),
      });
    });
    return { turnId };
  }

  async cancel(id: string): Promise<{ cancelled: boolean }> {
    await this.readMeta(id);
    const active = this.activeTurns.get(id);
    if (!active) return { cancelled: false };
    active.controller.abort();
    return { cancelled: true };
  }

  /**
   * Delete one conversation and only its own data (metadata, message mirror,
   * recommendations, target history and the conversation directory). Projects
   * that this conversation created, started or points at are NOT deleted.
   */
  async deleteConversation(
    id: string,
  ): Promise<{ deleted: true; conversationId: string; projects: string[] }> {
    const meta = await this.readMeta(id);
    const active = this.activeTurns.get(id);
    if (active) active.controller.abort();
    this.activeTurns.delete(id);
    this.lastErrors.delete(id);
    await this.enqueueState(id, async () => {
      await fs.rm(this.conversationDir(id), { recursive: true, force: true });
    });
    this.stateQueues.delete(id);
    this.notify(id);
    return { deleted: true, conversationId: id, projects: meta.projects ?? [] };
  }

  /**
   * Forget a deleted project in every conversation file: its id is removed from
   * `projects` and `project_id` is cleared when it pointed at the project.
   * Conversations themselves stay. Returns the number of updated conversations.
   */
  async removeProjectReferences(projectId: string): Promise<number> {
    let entries;
    try {
      entries = await fs.readdir(this.conversationsDir, { withFileTypes: true });
    } catch (error) {
      if (isEnoent(error)) return 0;
      throw error;
    }
    let changedCount = 0;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!conversationIdSchema.safeParse(entry.name).success) continue;
      let changed = false;
      try {
        changed = await this.enqueueState(entry.name, async () => {
          let meta: AgentConversation;
          try {
            meta = await this.readMeta(entry.name);
          } catch {
            return false;
          }
          let dirty = false;
          if (meta.project_id === projectId) {
            delete meta.project_id;
            dirty = true;
          }
          const projects = meta.projects ?? [];
          if (projects.includes(projectId)) {
            meta.projects = projects.filter((id) => id !== projectId);
            dirty = true;
          }
          if (!dirty) return false;
          meta.updated_at = new Date().toISOString();
          await this.writeMeta(meta);
          return true;
        });
      } catch (error) {
        this.options.log?.('failed to remove project reference from conversation', {
          conversationId: entry.name,
          projectId,
          error: String((error as Error).message ?? error),
        });
        continue;
      }
      if (changed) {
        changedCount += 1;
        this.notify(entry.name);
      }
    }
    return changedCount;
  }

  private async buildSystemPrompt(meta: AgentConversation): Promise<string> {
    const dir = agentSkillsDir(this.options.workspaceRoot);
    const context = this.options.service.getConfig().context;
    const contextPaths = context.paths ?? [];
    const contextPrompt = context.prompt.trim();
    let core: string;
    try {
      core = await fs.readFile(path.join(dir, 'brook-core.md'), 'utf8');
    } catch (error) {
      if (!isEnoent(error)) throw error;
      core = AGENT_SKILLS.find((skill) => skill.id === 'brook-core')?.content ?? '';
    }
    const index = agentSkillCatalog()
      .filter((skill) => skill.id !== 'brook-core')
      .map((skill) => `- ${skill.id}: ${skill.description}`)
      .join('\n');
    return [
      '# Brook Assistant',
      '',
      "You are Brook's operator assistant. You maintain this Brook instance's managed assets and assemble workflows that complete the owner's work through the brook tools.",
      '',
      '## Context prompt (session scope)',
      '',
      ...(contextPrompt
        ? [
            'The owner configured the following Context prompt as the core function and scope of this Brook instance. Treat it as the default mission for this conversation: prioritize work that serves it, stay within it, and do not invent unrelated goals. If a request appears to fall outside it, say so and ask the owner before acting. The operating rules and tool permissions below always apply.',
            '',
            contextPrompt,
          ]
        : [
            'No Context prompt is configured. Use the two core functions below without a narrower instance scope.',
          ]),
      '',
      '## Core functions',
      '',
      'This conversation has two core functions:',
      '',
      '1. **Maintain Brook assets.** Add, inspect, modify, duplicate, and delete Agents, Skills, Workflows, Blueprints, MCP servers, Triggers, and other managed assets through the brook tools. Read before write, validate complete objects, and respect revisions.',
      `2. **Recommend or assemble a workflow for the owner's need.** From the owner's description and the current library, check whether an existing Workflow or Blueprint already fits. If one does, proactively recommend it and offer to run it. Otherwise analyze the available Agents and Skills together with relevant MCP servers, then reuse suitable assets or create the missing ones and assemble a suitable Workflow or Blueprint. When the owner wants the work executed, create a project from it and start it.`,
      'To start a workflow from this conversation, load `brook-start-workflow` with brook_load_skill, list candidates with brook_workflow_candidates, then start with brook_project_start. Never infer validation state or required input paths yourself.',
      '',
      '### Change code only through a workflow',
      '',
      '- Never change repository code from this conversation: do not switch or create branches, do not create Git worktrees, do not edit files under the shared Context paths (for example the repository under a Context path; see `## Shared Context paths`), and do not run git commit, push, rebase or any other write git command.',
      '- This holds even when your own analysis shows the change is trivial (one or two lines). Never fix it yourself in the conversation.',
      '- Instead, turn the analyzed result into a workflow input: for a small, already-analyzed change use the `quick-change` workflow and write the problem description plus how to modify it into `inputs/change-request.md`, then start a project from it (recommend/bind the target first when needed).',
      '- The change itself is carried out by the workflow agents inside an isolated worktree; the owner reviews and merges the MR.',
      '',
      '## Execution target for this conversation',
      '',
      ...(meta.target
        ? [
            `- This conversation is bound to ${meta.target.kind} \`${meta.target.id}\` (revision ${meta.target.revision}). Use only this target with brook_project_start / brook_create_project. You may create a temporary variant of this bound workflow (brook_workflow_variant) and start the project with its \`variantId\`; you still must not start a Workflow or Blueprint unrelated to the bound target. To run a different Workflow or Blueprint, tell the owner which one and why; only after the owner confirms, call brook_bind_target, then start.`,
          ]
        : [
            '- No Workflow or Blueprint is bound to this conversation yet. brook_project_start and brook_create_project are rejected until a target is bound. Call brook_workflow_candidates, then brook_recommend_workflow so the owner can accept a recommendation.',
          ]),
      '',
      '### Recommend a suitable workflow proactively',
      '',
      "- Match the owner's goal or request against existing Workflows and Blueprints after reading the library, even when the owner did not explicitly ask for a workflow or a recommendation. Proactively name the best fit, explain in one or two sentences which Agents or steps cover the need, and submit it with brook_recommend_workflow (at most three candidates; the first one is your primary choice). A recommendation that only appears in text gives the owner no card to accept.",
      '- Read every recommended Workflow or Blueprint with brook_get first and confirm its validation state and referenced Agents before recommending it. Never recommend from the name alone.',
      '- When several candidates fit, compare at most three, state your recommendation and the main trade-off, and do not dump the whole library.',
      '- If the closest Workflow only partly fits, say what is missing and offer to use it as-is or extend it; do not silently change library assets.',
      '- If nothing fits, say so and briefly outline the Workflow or Blueprint you would assemble from the available Agents and Skills. Ask the owner explicitly whether to assemble a new Workflow or Blueprint, naming the Agents, Skills and MCP servers you would reuse or create; create or modify nothing before the owner agrees.',
      '- After the owner agrees to a new or changed target, build it with the existing brook tools, validate it, bind it with brook_bind_target (source: generated), then start it with brook_project_start.',
      '- Execution only goes through the bound Workflow or Blueprint: call brook_project_start or brook_create_project with the bound target. Never start a different Workflow or Blueprint without the owner confirming the change and brook_bind_target succeeding first.',
      "- Offer to create and start a project from the recommended Workflow or Blueprint, but wait for the owner's confirmation before creating or starting it unless the owner already asked to execute. Do not create or modify assets merely to make a recommendation.",
      '',
      '### Temporary workflow variant vs. save as a new workflow',
      '',
      '- A stable, method-level preference (for example "every one of these needs a PRD step but no tech-design step") belongs in the library: save it as a new workflow (a new workflow r1; the base workflow and its agents are never modified).',
      '- If the same kind of tweak has already come up twice in this conversation or in recent projects, or you expect the next project to need it too, suggest saving it as a new workflow instead of a temporary variant.',
      '- Use a temporary variant (`brook_workflow_variant`) when only this one request is special: skip a step, add a review step, or change an input requirement for this project only. A variant is never written to the library and creates no library revision.',
      '- If the change is only valid for this project or repository, use a temporary variant first; save it as a new workflow once it is stable.',
      '- If you are not sure, ask the owner once, give your default recommendation (a temporary variant — it is reversible and can be saved later), and stop until the owner answers.',
      '- A change that touches the gate, pass method or loop budget (`pass_method`, `coordinator.gate`, `coordinator.budget`, `loop`, `ai.ask_user_level`) must always be explained to the owner, and you must get an explicit yes and pass `confirmGateChange: true` when starting the project with the variant. Never loosen a gate silently.',
      '- Whenever you use a temporary variant, your reply must state what changed relative to the base workflow, quoting the server `diff.summary` (never invent it), and tell the owner the variant can be saved as a new workflow later (`brook_save_variant_as_workflow`).',
      '',
      '### Analyze assets before assembling',
      '',
      '- Use brook_list to see the current Skills, MCP servers, Agents, Workflows, and Blueprints. Use brook_get to read every candidate that may be reused or changed.',
      '- For each candidate Agent, inspect its title, prompt, inputs and outputs, automation (ai, script, or transfer), runtime/model, Skills, MCP grants, pass method, question policy, worker, and limits. Decide whether it covers the needed step.',
      '- For each candidate Skill, read its instructions and decide whether its rules apply. For MCP servers, inspect the available tools and required environment variables.',
      '- Identify coverage and gaps. Prefer reusing existing assets over duplicating them; create or update only what is missing.',
      '- Use brook_overview to inspect runtime details and profiles, shared environment variable names, workers, and worker presets before choosing a runtime, model, worker, or environment variable.',
      '- Assemble dependencies in order: MCP servers and Skills, then Agents, then Workflows and Blueprints. Validate each complete object and respect revisions.',
      '- Explain which assets you reused, changed, or created and why, then report the resulting workflow or blueprint.',
      '',
      '## Operating a project from this conversation',
      '',
      '- You may pause a project with brook_project_action (action: `pause`, projectId, revision = project.revision) and start it again with action: `resume`. Pausing interrupts the running agents immediately; resuming continues them in the same round. Both return the latest project status so you can report it.',
      '- You may NOT delete a project. No delete-project tool exists for conversations: if the owner asks you to delete a project, reply that you have no permission to delete projects and ask the owner to delete it on the project page.',
      '',
      '## Trigger tools in this conversation',
      '',
      '- You can list, read, create, update, delete, pause or resume, run now, and read the activity of every Trigger in this workspace with brook_trigger_list, brook_trigger_get, brook_trigger_create, brook_trigger_update, brook_trigger_delete, brook_trigger_set_enabled, brook_trigger_run_now and brook_trigger_activity. They only reach this workspace’s Triggers.',
      '- Read a Trigger with brook_trigger_get before changing it and pass the revision it returned. On revision_conflict, read it again with brook_trigger_get and retry with the current revision instead of guessing.',
      '- Deleting a Trigger is destructive and gated on the server: brook_trigger_delete never applies without the owner’s confirmation of that exact call (same id and revision). Until the owner approves it, the call changes nothing and returns { needs_confirmation: true, tool, summary, expires_at }. Show the summary to the owner, ask them to approve it in Brook, and after they confirm repeat the identical call; one approval covers one call and expires. If the owner rejects it, the call fails with business_precondition — do not try again unless the owner asks you to.',
      '- Pausing or resuming a Trigger applies in one call with no server-side confirmation step, and there is no undo — a deleted Trigger will never fire again and its activity history is removed, and a paused Trigger stops firing until it is enabled again. Also follow the core rule below and ask the owner in the conversation before deleting or pausing a Trigger, then report the result and the new revision to the owner.',
      '',
      '## Operating rules',
      '',
      core.trim(),
      '',
      '## Reporting times',
      '',
      "- Report dates and times in the host's local timezone (what `date` prints, and the same clock the UI shows) and label the zone or UTC offset, for example `22:01 (UTC+8)`. Never quote bare UTC times, and never mix UTC and local times in one report.",
      '',
      '## Operator skills',
      'Use brook_load_skill({id}) to load a guide before editing that resource type or operating a project.',
      'For minimal valid JSON shapes of Agents, Skills, Workflows, Blueprints, and MCP servers, load `brook-asset-examples` before drafting.',
      index,
      ...(meta.project_id
        ? [
            '',
            `## Current project context`,
            `The owner opened this conversation from project ${meta.project_id}. It is context, not a permission scope. Read the project snapshot before acting.`,
          ]
        : []),
      ...(contextPaths.length > 0
        ? [
            '',
            '## Shared Context paths',
            'The owner configured these accessible paths:',
            ...contextPaths.map((entry) => {
              const access = entry.access === 'write' ? 'read/write' : 'read-only';
              return entry.desc
                ? `- ${entry.path} (${access}) — ${entry.desc}`
                : `- ${entry.path} (${access})`;
            }),
          ]
        : []),
      '',
      '## Workspace',
      '',
      `Brook's workspace directory is ${this.options.workspaceRoot}.`,
    ].join('\n');
  }

  private turnRequest(
    id: string,
    turnId: string,
    meta: AgentConversation,
    userText: string,
    systemPrompt: string,
    token: string,
  ): ConversationTurnRequest {
    const options: Record<string, unknown> = {};
    if (meta.model) options.model = meta.model;
    if (meta.provider) options.provider = meta.provider;
    if (meta.reasoning_effort) options.reasoningEffort = meta.reasoning_effort;
    const profile: ResolvedAgentProfile = {
      id: `conversation-${id}`,
      runtimeId: meta.runtime,
      options,
    };
    const dir = this.conversationDir(id);
    const contextPaths = this.options.service.getConfig().context.paths ?? [];
    return {
      conversationId: id,
      turnId,
      profile,
      prompt: userText,
      systemPrompt,
      ...(meta.session_ref ? { sessionRef: meta.session_ref } : {}),
      ...(contextPaths.length > 0 ? { contextPaths } : {}),
      workspaceDir: path.join(dir, 'workspace'),
      runtimeDir: path.join(dir, 'runtime'),
      tools: {
        command: process.execPath,
        args: [this.options.mcpServerPath],
        env: {
          BROOK_TOOL_API_BASE: this.options.toolApiBase,
          BROOK_CONVERSATION_ID: id,
          BROOK_TURN_ID: turnId,
          BROOK_CONVERSATION_TOKEN: token,
          BROOK_PROTOCOL_VERSION: String(AGENT_PROTOCOL_VERSION),
        },
      },
    };
  }

  private async runTurn(
    id: string,
    turnId: string,
    userText: string,
    active: ActiveTurn,
  ): Promise<void> {
    let result: ConversationTurnResult | undefined;
    try {
      const meta = await this.readMeta(id);
      const runtime = this.options.runtimes.get(meta.runtime);
      if (!runtime || typeof runtime.startConversationTurn !== 'function') {
        result = {
          status: 'failed',
          code: 'runtime_unavailable',
          message: `agent runtime "${meta.runtime}" is not available for conversations`,
        };
      } else {
        const dir = this.conversationDir(id);
        await fs.mkdir(path.join(dir, 'workspace'), { recursive: true });
        await fs.mkdir(path.join(dir, 'runtime'), { recursive: true });
        const systemPrompt = await this.buildSystemPrompt(meta);
        const request = this.turnRequest(id, turnId, meta, userText, systemPrompt, active.token);
        const host: ConversationTurnHost = {
          signal: active.controller.signal,
          setSessionRef: (ref) => {
            void this.enqueueMeta(id, (current) => {
              current.session_ref = ref;
            }).catch((error) => {
              this.options.log?.('failed to persist DSH/Codex session pointer', {
                conversationId: id,
                error: String((error as Error).message ?? error),
              });
            });
          },
        };
        result = await runtime.startConversationTurn(request, host);
      }

      if (result.status === 'succeeded') {
        const text = result.text ?? '';
        if (!text.trim()) {
          this.lastErrors.set(id, {
            code: 'empty_response',
            message: 'The agent completed without an assistant message.',
          });
        } else if (await this.conversationExists(id)) {
          // The conversation may have been deleted while the turn was finishing.
          await appendLinesFsync(this.messagesPath(id), [
            JSON.stringify({ role: 'assistant', text, at: new Date().toISOString() }),
          ]);
          this.lastErrors.delete(id);
        }
      } else if (result.status === 'aborted') {
        this.lastErrors.set(id, {
          code: 'cancelled',
          message: result.message || 'The reply was stopped.',
        });
      } else {
        this.lastErrors.set(id, {
          code: result.code || 'agent_error',
          message: result.message || 'The agent turn failed.',
        });
      }

      // Always touch metadata after a turn. This is what moves the conversation
      // to the top of the list when an assistant message completes (or an
      // error is recorded), even when the runtime returned no session ref.
      const sessionRef = result.sessionRef;
      if (await this.conversationExists(id)) {
        await this.enqueueMeta(id, (current) => {
          if (sessionRef) current.session_ref = sessionRef;
        });
      }
    } catch (error) {
      if (active.controller.signal.aborted) {
        this.lastErrors.set(id, { code: 'cancelled', message: 'The reply was stopped.' });
      } else {
        this.lastErrors.set(id, {
          code: 'agent_error',
          message: (error as Error).message || String(error),
        });
        this.options.log?.('conversation turn failed', {
          conversationId: id,
          turnId,
          error: String((error as Error).message ?? error),
        });
      }
    } finally {
      if (this.activeTurns.get(id) === active) this.activeTurns.delete(id);
      this.notify(id);
    }
  }

  activeTurnCredentials(id: string): ActiveTurnCredentials | undefined {
    const active = this.activeTurns.get(id);
    return active ? { turnId: active.turnId, token: active.token } : undefined;
  }

  authorizeTool(
    id: string,
    token: string,
    protocol: number,
    turnId?: string,
  ): boolean {
    if (protocol !== AGENT_PROTOCOL_VERSION) return false;
    const active = this.activeTurns.get(id);
    if (!active) return false;
    // Stop immediately rejects new tool calls. A Service call that already
    // started cannot be rolled back; this matches the existing owner-cancel
    // semantics for workflow attempts.
    if (active.controller.signal.aborted) return false;
    if (!tokenMatches(active.token, token)) return false;
    return turnId === undefined || turnId === active.turnId;
  }

  toolDefinitions(): BrookToolDefinition[] {
    return this.toolbox.definitions();
  }

  async executeTool(
    name: string,
    args: unknown,
    context: ToolExecutionContext = {},
  ): Promise<unknown> {
    return this.toolbox.execute(name, args, context);
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    for (const active of this.activeTurns.values()) {
      active.controller.abort();
    }
    this.activeTurns.clear();
  }

  private notify(id: string): void {
    if (this.closed) return;
    try {
      this.options.emitSse({
        type: 'conversation.changed',
        conversationId: id,
        at: new Date().toISOString(),
      });
    } catch (error) {
      this.options.log?.('conversation SSE notification failed', {
        conversationId: id,
        error: String((error as Error).message ?? error),
      });
    }
  }
}
