import { z } from 'zod';
import { askUserLevelSchema } from './question.js';
import {
  agentSchema,
  edgeSchema,
  ioSpecSchema,
  outputSpecSchema,
  passMethodSchema,
  validationResultSchema,
  workflowAgentIdSchema,
  workflowLibraryEntrySchema,
  workflowRefSchema,
} from './workflow.js';

/** Per-agent field overrides for a temporary workflow variant. Only the listed fields are overridden; nothing is written to the library. */
export const workflowVariantAgentOverrideSchema = z
  .object({
    agent_id: workflowAgentIdSchema,
    /** Whole-list replacement (not a merge). */
    inputs: z.array(ioSpecSchema).optional(),
    /** Whole-list replacement. */
    outputs: z.array(outputSpecSchema).optional(),
    pass_method: passMethodSchema.optional(),
    /** Only prompt and ask_user_level may be overridden. */
    ai: z
      .object({
        prompt: z.string().min(1).optional(),
        ask_user_level: askUserLevelSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type WorkflowVariantAgentOverride = z.infer<typeof workflowVariantAgentOverrideSchema>;

const coordinatorGatePatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    max_returns: z.number().int().optional(),
  })
  .strict();

const coordinatorBudgetPatchSchema = z
  .object({
    max_calls: z.number().int().positive().optional(),
    max_tokens: z.number().int().positive().optional(),
  })
  .strict();

const coordinatorPatchSchema = z
  .object({
    agent: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    provider: z.string().min(1).optional(),
    reasoningEffort: z.string().min(1).optional(),
    maxTokens: z.number().int().positive().optional(),
    prompt: z.string().min(1).optional(),
    timeout_seconds: z.number().int().positive().optional(),
    budget: coordinatorBudgetPatchSchema.optional(),
    gate: coordinatorGatePatchSchema.optional(),
  })
  .strict();

const loopPatchSchema = z
  .object({
    count: z.number().int().positive().optional(),
    budget: coordinatorBudgetPatchSchema.optional(),
  })
  .strict();

/**
 * Variant modification instructions (create applies to the base entry; update
 * applies to the variant's current definition). Fixed application order:
 * add_agents -> remove_agents -> add_edges -> remove_edges -> coordinator ->
 * loop -> worker -> description -> agent_overrides.
 */
export const workflowVariantPatchSchema = z
  .object({
    add_agents: z.array(workflowAgentIdSchema).default([]),
    remove_agents: z.array(workflowAgentIdSchema).default([]),
    add_edges: z.array(edgeSchema).default([]),
    remove_edges: z.array(edgeSchema).default([]),
    coordinator: coordinatorPatchSchema.optional(),
    loop: loopPatchSchema.nullable().optional(),
    worker: z.string().min(1).max(80).nullable().optional(),
    description: z.string().max(2000).optional(),
    agent_overrides: z.array(workflowVariantAgentOverrideSchema).optional(),
  })
  .strict();
export type WorkflowVariantPatch = z.infer<typeof workflowVariantPatchSchema>;

export const workflowVariantDiffSchema = z.object({
  summary: z.string(),
  added_agents: z.array(z.string()).default([]),
  removed_agents: z.array(z.string()).default([]),
  added_edges: z.array(edgeSchema).default([]),
  removed_edges: z.array(edgeSchema).default([]),
  changed_agents: z
    .array(
      z.object({
        agent_id: z.string(),
        fields: z.array(z.string()),
        base_revision: z.number().int().positive().optional(),
      }),
    )
    .default([]),
  /**
   * Field differences for nodes added by `add_agents` that are also overridden
   * by `agent_overrides`, compared against the library definition in the
   * snapshot. Only fields that actually change appear here.
   */
  added_agents_overrides: z
    .array(
      z.object({
        agent_id: z.string(),
        fields: z.array(z.string()),
        base_revision: z.number().int().positive().optional(),
      }),
    )
    .default([]),
  coordinator_fields: z.array(z.string()).default([]),
  loop_fields: z.array(z.string()).default([]),
  worker_changed: z.boolean().default(false),
  description_changed: z.boolean().default(false),
  gate_affected: z.boolean(),
  cache_affected: z.boolean(),
});
export type WorkflowVariantDiff = z.infer<typeof workflowVariantDiffSchema>;

/** Readable YAML kept in the conversation directory: <workspace>/conversations/<conv>/variants/<id>.yaml */
export const workflowVariantSchema = z.object({
  schema: z.literal('workflow-variant/v1'),
  id: z.string().regex(/^var-[a-z0-9]{8,32}$/),
  conversation_id: z.string().min(1),
  base: workflowRefSchema,
  base_definition: workflowLibraryEntrySchema,
  /** Frozen agent snapshot covering every id in base_definition.agents union definition.agents. */
  base_agents: z.array(agentSchema).default([]),
  definition: workflowLibraryEntrySchema,
  agent_overrides: z.array(workflowVariantAgentOverrideSchema).default([]),
  diff: workflowVariantDiffSchema,
  validation: validationResultSchema,
  content_sha256: z.string(),
  status: z.enum(['draft', 'saved']),
  saved_workflow: workflowRefSchema.optional(),
  pending_save: z
    .object({
      workflow_name: z.string(),
      agent_names: z.array(z.string()).default([]),
      at: z.string(),
    })
    .optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type WorkflowVariant = z.infer<typeof workflowVariantSchema>;

/** Lightweight summary for lists and conversation details (no definition or snapshot). */
export const workflowVariantSummarySchema = z.object({
  id: z.string(),
  base: workflowRefSchema,
  summary: z.string(),
  gate_affected: z.boolean(),
  status: z.enum(['draft', 'saved']),
  saved_workflow: workflowRefSchema.optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type WorkflowVariantSummary = z.infer<typeof workflowVariantSummarySchema>;

/** Base drift status computed on read (never persisted). */
export const variantBaseStatusSchema = z.object({
  base_id: z.string(),
  base_name: z.string(),
  base_revision: z.number().int().positive(),
  current_revision: z.number().int().positive().nullable(),
  outdated: z.boolean(),
  available: z.boolean(),
});
export type VariantBaseStatus = z.infer<typeof variantBaseStatusSchema>;

/** One line of <workspace>/variants/events.jsonl (append-only, no credentials or file content). */
export const variantUseEventSchema = z.object({
  schema: z.literal('variant-event/v1'),
  at: z.string(),
  type: z.enum(['variant_project_created', 'variant_saved']),
  base: workflowRefSchema,
  variant_id: z.string(),
  variant_sha256: z.string(),
  conversation_id: z.string(),
  project_id: z.string().optional(),
  saved_workflow: workflowRefSchema.optional(),
  gate_affected: z.boolean(),
  summary: z.string(),
});
export type VariantUseEvent = z.infer<typeof variantUseEventSchema>;
