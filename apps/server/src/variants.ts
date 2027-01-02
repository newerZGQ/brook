import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  conversationIdSchema,
  variantUseEventSchema,
  workflowVariantPatchSchema,
  workflowVariantSchema,
  type AgentDefinition,
  type ConversationVariantBadge,
  type ConversationTarget,
  type ProjectSource,
  type VariantBaseStatus,
  type VariantUseEvent,
  type WorkflowRef,
  type WorkflowLibraryEntry,
  type WorkflowVariant,
  type WorkflowVariantPatch,
  type WorkflowVariantSummary,
} from '@brook/contracts';
import {
  AppError,
  appendLinesFsync,
  atomicWrite,
  ensureDir,
  toYaml,
  variantBaseStatus,
  variantContentSha256,
  variantAgentSnapshotOrder,
  mergeAgentSnapshot,
  applyVariantPatch,
  type ProductService,
} from '@brook/core';

const VARIANT_ID_PATTERN = /^var-[a-z0-9]{8,32}$/;

export interface VariantServiceDeps {
  service: ProductService;
  workspaceRoot: string;
  log?: (message: string, details?: Record<string, unknown>) => void;
  /** Same-conversation serialization queue. NOT re-entrant: never call setTarget inside a task. */
  enqueue: <T>(conversationId: string, task: () => Promise<T>) => Promise<T>;
  notify: (conversationId: string) => void;
  /** Current conversation target (does not queue). */
  readTarget: (conversationId: string) => Promise<{
    exists: boolean;
    target: ConversationTarget | null;
  }>;
  /** Rebind the conversation. Only call OUTSIDE an enqueue task. */
  setTarget: (
    conversationId: string,
    input: { kind: 'workflow'; id: string; source: 'generated' },
  ) => Promise<void>;
  /** Validated conversation directory (ConversationManager.conversationDir). */
  conversationDir: (conversationId: string) => string;
  /** Conversation accessibility check (ConversationManager.readMeta). */
  assertConversation: (conversationId: string) => Promise<void>;
}

export interface CreateVariantInput {
  baseWorkflowId: string;
  baseRevision?: number;
  patch?: WorkflowVariantPatch;
}

export interface UpdateVariantInput {
  patch: WorkflowVariantPatch;
}

export interface SaveVariantAsWorkflowInput {
  name?: string;
  description?: string;
}

export interface SaveAsWorkflowResult {
  workflow: WorkflowLibraryEntry | null;
  new_agents: AgentDefinition[];
  variant: WorkflowVariant;
  already_saved: boolean;
  saved_workflow_missing?: boolean;
  recovered?: boolean;
}

function variantNotFound(): AppError {
  return new AppError('not_found', 'variant not found', { reason: 'variant_not_found' }, 404);
}

function newVariantId(): string {
  return `var-${randomBytes(6).toString('hex')}`;
}

/** Validate a variant id and resolve its file inside the conversation's variants dir. */
export function variantFilePath(dir: string, variantId: string): string {
  if (typeof variantId !== 'string' || !VARIANT_ID_PATTERN.test(variantId)) {
    throw variantNotFound();
  }
  const base = path.resolve(dir);
  const resolved = path.resolve(base, `${variantId}.yaml`);
  if (path.dirname(resolved) !== base || !resolved.startsWith(base + path.sep)) {
    throw variantNotFound();
  }
  return resolved;
}

/**
 * Session-scoped temporary workflow variants: readable YAML files under
 * `<workspace>/conversations/<id>/variants/<variantId>.yaml`, plus the
 * workspace-level append-only usage event log.
 */
export class VariantService {
  constructor(private readonly deps: VariantServiceDeps) {}

  /** Guard 0: the conversation must be accessible in this workspace. */
  private async assertConversationAccess(conversationId: string): Promise<void> {
    try {
      await this.deps.assertConversation(conversationId);
    } catch (err) {
      if (err instanceof AppError && err.code === 'not_found') {
        throw new AppError(
          'not_found',
          `conversation not found: ${conversationId}`,
          { reason: 'conversation_not_found' },
          404,
        );
      }
      throw err;
    }
  }

  /** Defense in depth: reject ids outside the conversation id pattern as not found. */
  private assertConversationId(conversationId: string): void {
    if (!conversationIdSchema.safeParse(conversationId).success) {
      throw new AppError(
        'not_found',
        `conversation not found: ${conversationId}`,
        { reason: 'variant_not_found' },
        404,
      );
    }
  }

  private variantsDir(conversationId: string): string {
    return path.join(this.deps.conversationDir(conversationId), 'variants');
  }

  private eventsFile(): string {
    return path.join(this.deps.workspaceRoot, 'variants', 'events.jsonl');
  }

  private async readVariant(conversationId: string, variantId: string): Promise<WorkflowVariant> {
    const file = variantFilePath(this.variantsDir(conversationId), variantId);
    let raw: string;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw variantNotFound();
      throw err;
    }
    let data: unknown;
    try {
      data = YAML.parse(raw);
    } catch (err) {
      this.deps.log?.('variant unreadable', {
        conversationId,
        variantId,
        error: String((err as Error).message ?? err),
      });
      throw variantNotFound();
    }
    const parsed = workflowVariantSchema.safeParse(data);
    if (!parsed.success) {
      this.deps.log?.('variant unreadable', { conversationId, variantId });
      throw variantNotFound();
    }
    return parsed.data;
  }

  private toSummary(variant: WorkflowVariant): WorkflowVariantSummary {
    return {
      id: variant.id,
      base: variant.base,
      summary: variant.diff.summary,
      gate_affected: variant.diff.gate_affected,
      status: variant.status,
      ...(variant.saved_workflow ? { saved_workflow: variant.saved_workflow } : {}),
      created_at: variant.created_at,
      updated_at: variant.updated_at,
    };
  }

  /** Read every readable variant file in one conversation. Unreadable files are skipped. */
  private async readAll(conversationId: string): Promise<WorkflowVariant[]> {
    let entries;
    try {
      entries = await fs.readdir(this.variantsDir(conversationId));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: WorkflowVariant[] = [];
    for (const name of entries) {
      if (!name.endsWith('.yaml')) continue;
      const variantId = name.slice(0, -'.yaml'.length);
      if (!VARIANT_ID_PATTERN.test(variantId)) continue;
      try {
        const parsed = workflowVariantSchema.safeParse(
          YAML.parse(await fs.readFile(path.join(this.variantsDir(conversationId), name), 'utf8')),
        );
        if (parsed.success) {
          out.push(parsed.data);
        } else {
          this.deps.log?.('variant unreadable', { conversationId, variantId });
        }
      } catch (err) {
        this.deps.log?.('variant unreadable', {
          conversationId,
          variantId,
          error: String((err as Error).message ?? err),
        });
      }
    }
    out.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return out;
  }

  async list(conversationId: string): Promise<WorkflowVariantSummary[]> {
    await this.assertConversationAccess(conversationId);
    this.assertConversationId(conversationId);
    return (await this.readAll(conversationId)).map((variant) => this.toSummary(variant));
  }

  async listBadges(conversationId: string): Promise<ConversationVariantBadge[]> {
    await this.assertConversationAccess(conversationId);
    this.assertConversationId(conversationId);
    return (await this.readAll(conversationId)).map((variant) => ({
      id: variant.id,
      base: variant.base,
      status: variant.status,
    }));
  }

  async get(conversationId: string, variantId: string): Promise<WorkflowVariant> {
    await this.assertConversationAccess(conversationId);
    this.assertConversationId(conversationId);
    return this.readVariant(conversationId, variantId);
  }

  async create(conversationId: string, input: CreateVariantInput): Promise<WorkflowVariant> {
    await this.assertConversationAccess(conversationId);
    this.assertConversationId(conversationId);
    const base = await this.deps.service.snapshotWorkflowBase(input.baseWorkflowId);
    if (!base.validation.valid) {
      throw new AppError('business_precondition', 'the base workflow is invalid', {
        reason: 'variant_base_unavailable',
        validation: base.validation,
      }, 422);
    }
    if (input.baseRevision !== undefined && input.baseRevision !== base.entry.revision) {
      throw new AppError('state_conflict', 'base workflow revision does not match the library', {
        reason: 'variant_base_revision_mismatch',
        requested: input.baseRevision,
        actual: base.entry.revision,
      }, 409);
    }
    const patch = input.patch ?? workflowVariantPatchSchema.parse({});
    const definition = applyVariantPatch(base.entry, patch);
    const overrides = patch.agent_overrides ?? [];
    const missingIds = variantAgentSnapshotOrder(definition, base.entry).filter(
      (id) => !base.agents.some((agent) => agent.id === id),
    );
    const extra = await this.deps.service.snapshotAgents(missingIds);
    const baseAgents = mergeAgentSnapshot(base.agents, extra, definition, base.entry);
    const baseRef = {
      id: base.entry.id,
      name: base.entry.name,
      revision: base.entry.revision,
    };
    const resolution = await this.deps.service.resolveWorkflowVariant({
      base: baseRef,
      base_definition: base.entry,
      base_agents: baseAgents,
      definition,
      agent_overrides: overrides,
    });
    if (!resolution.validation.valid || !resolution.diff) {
      throw new AppError('business_precondition', 'workflow variant is invalid', {
        reason: 'variant_invalid',
        errors: resolution.validation.errors,
        ...(resolution.base_validation.valid ? {} : { base_invalid: true }),
        warnings: resolution.validation.warnings,
      }, 422);
    }
    const now = new Date().toISOString();
    const variant: WorkflowVariant = {
      schema: 'workflow-variant/v1',
      id: newVariantId(),
      conversation_id: conversationId,
      base: baseRef,
      base_definition: base.entry,
      base_agents: baseAgents,
      definition,
      agent_overrides: overrides,
      diff: resolution.diff,
      validation: resolution.validation,
      content_sha256: variantContentSha256({
        base: baseRef,
        base_definition: base.entry,
        base_agents: baseAgents,
        definition,
        agent_overrides: overrides,
      }),
      status: 'draft',
      created_at: now,
      updated_at: now,
    };
    const dir = this.variantsDir(conversationId);
    const file = variantFilePath(dir, variant.id);
    await this.deps.enqueue(conversationId, async () => {
      await this.assertConversationAccess(conversationId);
      await ensureDir(dir);
      await atomicWrite(file, toYaml(variant));
    });
    this.deps.notify(conversationId);
    this.deps.log?.('variant created', {
      conversationId,
      variantId: variant.id,
      baseId: variant.base.id,
      baseRevision: variant.base.revision,
    });
    return variant;
  }

  async update(
    conversationId: string,
    variantId: string,
    input: UpdateVariantInput,
  ): Promise<WorkflowVariant> {
    await this.assertConversationAccess(conversationId);
    this.assertConversationId(conversationId);
    const next = await this.deps.enqueue(conversationId, async () => {
      const existing = await this.readVariant(conversationId, variantId);
      if (existing.status === 'saved') {
        throw new AppError('state_conflict', 'a saved variant cannot be changed', {
          reason: 'variant_already_saved',
        }, 409);
      }
      if (existing.pending_save) {
        throw new AppError(
          'state_conflict',
          'a previous save did not finish; retry saving the variant first',
          { reason: 'variant_save_incomplete' },
          409,
        );
      }
      const definition = applyVariantPatch(existing.definition, input.patch);
      const overrides =
        input.patch.agent_overrides ??
        existing.agent_overrides.filter((override) =>
          definition.agents.includes(override.agent_id),
        );
      const missingIds = variantAgentSnapshotOrder(definition, existing.base_definition).filter(
        (id) => !existing.base_agents.some((agent) => agent.id === id),
      );
      const extra = await this.deps.service.snapshotAgents(missingIds);
      const baseAgents = mergeAgentSnapshot(
        existing.base_agents,
        extra,
        definition,
        existing.base_definition,
      );
      const resolution = await this.deps.service.resolveWorkflowVariant({
        base: existing.base,
        base_definition: existing.base_definition,
        base_agents: baseAgents,
        definition,
        agent_overrides: overrides,
      });
      if (!resolution.validation.valid || !resolution.diff) {
        throw new AppError('business_precondition', 'workflow variant is invalid', {
          reason: 'variant_invalid',
          errors: resolution.validation.errors,
          ...(resolution.base_validation.valid ? {} : { base_invalid: true }),
        }, 422);
      }
      const { pending_save: _pending, ...rest } = existing;
      const candidate: WorkflowVariant = {
        ...rest,
        definition,
        agent_overrides: overrides,
        base_agents: baseAgents,
        diff: resolution.diff,
        validation: resolution.validation,
        content_sha256: variantContentSha256({
          base: existing.base,
          base_definition: existing.base_definition,
          base_agents: baseAgents,
          definition,
          agent_overrides: overrides,
        }),
        updated_at: new Date().toISOString(),
      };
      await atomicWrite(
        variantFilePath(this.variantsDir(conversationId), variantId),
        toYaml(candidate),
      );
      return candidate;
    });
    this.deps.notify(conversationId);
    this.deps.log?.('variant updated', { conversationId, variantId });
    return next;
  }

  async discard(conversationId: string, variantId: string): Promise<void> {
    await this.assertConversationAccess(conversationId);
    this.assertConversationId(conversationId);
    const file = variantFilePath(this.variantsDir(conversationId), variantId);
    await this.deps.enqueue(conversationId, async () => {
      try {
        await fs.unlink(file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw variantNotFound();
        throw err;
      }
    });
    this.deps.notify(conversationId);
    this.deps.log?.('variant discarded', { conversationId, variantId });
  }

  async saveAsWorkflow(
    conversationId: string,
    variantId: string,
    input: SaveVariantAsWorkflowInput,
  ): Promise<SaveAsWorkflowResult> {
    await this.assertConversationAccess(conversationId);
    this.assertConversationId(conversationId);
    const file = variantFilePath(this.variantsDir(conversationId), variantId);

    const staged = await this.deps.enqueue(conversationId, async () => {
      const variant = await this.readVariant(conversationId, variantId);
      const now = () => new Date().toISOString();

      // (a) Idempotent short-circuit for an already saved variant.
      if (variant.status === 'saved' && variant.saved_workflow) {
        let workflow: WorkflowLibraryEntry | null = null;
        let missing = false;
        try {
          workflow = (await this.deps.service.getWorkflow(variant.saved_workflow.id)).workflow;
        } catch (err) {
          if (err instanceof AppError && err.code === 'not_found') missing = true;
          else throw err;
        }
        return {
          variant,
          needsRebind: false,
          result: {
            workflow,
            new_agents: [],
            variant,
            already_saved: true,
            ...(missing ? { saved_workflow_missing: true } : {}),
          } as SaveAsWorkflowResult,
        };
      }

      // (b) Recover an interrupted save that wrote the library but did not reach `saved`.
      let base: WorkflowVariant = variant;
      if (variant.pending_save) {
        const sameName = (await this.deps.service.listWorkflowRefs()).filter(
          (workflow) => workflow.name === variant.pending_save!.workflow_name,
        );
        if (sameName.length > 1) {
          throw new AppError('state_conflict', 'ambiguous variant save recovery', {
            reason: 'variant_save_recovery_ambiguous',
            workflow_name: variant.pending_save.workflow_name,
            candidates: sameName.map((workflow) => workflow.id),
          }, 409);
        }
        if (sameName.length === 1) {
          const workflow = (await this.deps.service.getWorkflow(sameName[0].id)).workflow;
          const { pending_save: _pending, ...rest } = variant;
          const next: WorkflowVariant = {
            ...rest,
            status: 'saved',
            saved_workflow: {
              id: workflow.id,
              name: workflow.name,
              revision: workflow.revision,
            },
            updated_at: now(),
          };
          await atomicWrite(file, toYaml(next));
          return {
            variant: next,
            needsRebind: true,
            result: {
              workflow,
              new_agents: [],
              variant: next,
              already_saved: true,
              recovered: true,
            } as SaveAsWorkflowResult,
          };
        }
        const { pending_save: _pending, ...rest } = variant;
        base = { ...rest };
        await atomicWrite(file, toYaml(base));
      }

      // (c) Normal save: record the intent before writing to the library.
      const saved = await this.deps.service.saveVariantAsWorkflow({
        base: base.base,
        base_definition: base.base_definition,
        base_agents: base.base_agents,
        definition: base.definition,
        agent_overrides: base.agent_overrides,
        ...(input.name ? { name: input.name } : {}),
        ...(input.description ? { description: input.description } : {}),
        onBeforeWrite: async (plan) => {
          await atomicWrite(
            file,
            toYaml({
              ...base,
              pending_save: {
                workflow_name: plan.workflow_name,
                agent_names: plan.agent_names,
                at: now(),
              },
              updated_at: now(),
            }),
          );
        },
      });

      const { pending_save: _pending, ...baseRest } = base;
      const next: WorkflowVariant = {
        ...baseRest,
        status: 'saved',
        saved_workflow: {
          id: saved.workflow.id,
          name: saved.workflow.name,
          revision: saved.workflow.revision,
        },
        updated_at: now(),
      };
      try {
        await atomicWrite(file, toYaml(next));
      } catch (err) {
        // Compensate: remove the freshly written library workflow, then its agents.
        await this.deps.service.deleteWorkflow(saved.workflow.id).catch((e: unknown) => {
          this.deps.log?.('variant save compensation failed', {
            conversationId,
            variantId,
            workflowId: saved.workflow.id,
            error: String((e as Error).message ?? e),
          });
        });
        for (const agent of [...saved.new_agents].reverse()) {
          await this.deps.service.deleteAgent(agent.id).catch((e: unknown) => {
            this.deps.log?.('variant save compensation failed', {
              conversationId,
              variantId,
              agentId: agent.id,
              error: String((e as Error).message ?? e),
            });
          });
        }
        await atomicWrite(file, toYaml(base)).catch(() => undefined);
        throw err;
      }
      try {
        await this.appendUseEvent({
          schema: 'variant-event/v1',
          at: next.updated_at,
          type: 'variant_saved',
          base: base.base,
          variant_id: base.id,
          variant_sha256: base.content_sha256,
          conversation_id: conversationId,
          saved_workflow: next.saved_workflow,
          gate_affected: base.diff.gate_affected,
          summary: base.diff.summary,
        });
      } catch (err) {
        this.deps.log?.('variant event append failed', {
          conversationId,
          variantId,
          error: String((err as Error).message ?? err),
        });
      }
      return {
        variant: next,
        needsRebind: true,
        result: {
          workflow: saved.workflow,
          new_agents: saved.new_agents,
          variant: next,
          already_saved: false,
        } as SaveAsWorkflowResult,
      };
    });

    // Stage 2: rebind outside the queue (setTarget enqueues its own state write).
    if (staged.needsRebind && staged.result.workflow) {
      const resolved = await this.deps.readTarget(conversationId);
      if (
        resolved.exists &&
        resolved.target?.kind === 'workflow' &&
        resolved.target.id === staged.variant.base.id
      ) {
        await this.deps.setTarget(conversationId, {
          kind: 'workflow',
          id: staged.result.workflow.id,
          source: 'generated',
        });
      }
    }
    this.deps.notify(conversationId);
    return staged.result;
  }

  /** Base drift status for one variant (computed against the current library). */
  async baseStatusOf(variant: WorkflowVariant): Promise<VariantBaseStatus> {
    const refs = await this.deps.service.listWorkflowRefs();
    const current = refs.find((ref) => ref.id === variant.base.id) ?? null;
    return variantBaseStatus(variant.base, current);
  }

  /**
   * Base drift status for every variant segment of a project source.
   * Pass `refs` when the caller already listed the library refs so the whole
   * project list is answered with a single `listWorkflowRefs()` call.
   */
  async projectVariantBaseStatus(
    source: ProjectSource,
    refs?: WorkflowRef[],
  ): Promise<VariantBaseStatus[]> {
    const variants = source.segments.filter((segment) => segment.variant);
    if (variants.length === 0) return [];
    const list = refs ?? (await this.deps.service.listWorkflowRefs());
    return variants.map((segment) =>
      variantBaseStatus(
        segment.workflow,
        list.find((ref) => ref.id === segment.workflow.id) ?? null,
      ),
    );
  }

  async appendUseEvent(event: VariantUseEvent): Promise<void> {
    await ensureDir(path.dirname(this.eventsFile()));
    await appendLinesFsync(this.eventsFile(), [JSON.stringify(event)]);
  }

  async listUseEvents(filter: { baseId?: string; limit?: number } = {}): Promise<VariantUseEvent[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.eventsFile(), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const events: VariantUseEvent[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = variantUseEventSchema.safeParse(JSON.parse(line));
        if (!parsed.success) {
          this.deps.log?.('variant event line invalid');
          continue;
        }
        if (filter.baseId && parsed.data.base.id !== filter.baseId) continue;
        events.push(parsed.data);
      } catch {
        this.deps.log?.('variant event line malformed');
      }
    }
    const limit = filter.limit ?? 50;
    return events.slice(-limit);
  }
}
