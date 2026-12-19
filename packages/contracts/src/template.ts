import { z } from 'zod';
import { askUserLevelSchema } from './question.js';

export const passMethodSchema = z.enum(['owner_submit', 'ai_ready', 'review']);
export type PassMethod = z.infer<typeof passMethodSchema>;

export const ioSpecSchema = z.object({
  path: z.string().min(1),
  required: z.boolean().default(false),
  description: z.string().optional(),
  /**
   * Output-only marker. When true, the current file is snapshotted and sent to
   * the target node when this node creates or triggers a rework request.
   */
  rework_carry: z.boolean().optional(),
});
export type IoSpec = z.infer<typeof ioSpecSchema>;

export const initialInputTypeSchema = z.enum(['file', 'string']);
export type InitialInputType = z.infer<typeof initialInputTypeSchema>;

/**
 * An initial input that every project created from the template starts with.
 *
 * - `file` inputs carry a workspace-relative `path` and are materialized under
 *   `workspace/` at project creation. Text documents use UTF-8; uploaded
 *   binaries use base64.
 * - `string` inputs carry a literal `value` and a unique `name`. They are not
 *   written to the workspace; node prompts can reference them as `{{name}}`.
 *
 * Entries without a `type` are legacy file inputs.
 */
export const initialInputDocumentSchema = z.object({
  type: initialInputTypeSchema.default('file'),
  /** Workspace-relative destination path for file inputs. */
  path: z.string().optional(),
  /** Variable name for string inputs. */
  name: z.string().optional(),
  description: z.string().optional(),
  /** File input content (UTF-8 text or base64 binary). */
  content: z.string().default(''),
  /** Literal value for string inputs. */
  value: z.string().optional(),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
});
export type InitialInputDocument = z.infer<typeof initialInputDocumentSchema>;

export const aiSpecSchema = z.object({
  /**
   * Agent runtime id (for example `codex`, `dsh`, or `fake`). Legacy definitions
   * may still contain an old logical agent-profile id; the service resolves
   * that id through `agentProfiles` as a fallback.
   */
  agent: z.string().min(1),
  /** Optional model id passed to the selected agent runtime. */
  model: z.string().min(1).optional(),
  /** Optional provider id (used by runtimes such as DSH). */
  provider: z.string().min(1).optional(),
  /** Optional reasoning effort for runtimes that support it. */
  reasoningEffort: z.string().min(1).optional(),
  /** Optional token cap for runtimes that support it. */
  maxTokens: z.number().int().positive().optional(),
  prompt: z.string().min(1),
  retries: z.number().int().nonnegative().optional(),
  timeout_seconds: z.number().int().positive().optional(),
  /**
   * Card/node-level agent question policy. Missing means `off` for legacy
   * definitions; new AI cards/nodes are created with an explicit level.
   */
  ask_user_level: askUserLevelSchema.optional(),
});
export type AiSpec = z.infer<typeof aiSpecSchema>;

/**
 * A TypeScript stage script. The source is executed by Brook in the attempt
 * material directory; configured environment variables are available through
 * `process.env` and the script context.
 */
export const scriptSpecSchema = z.object({
  language: z.literal('typescript').default('typescript'),
  source: z.string(),
  retries: z.number().int().nonnegative().optional(),
  timeout_seconds: z.number().int().positive().optional(),
});
export type ScriptSpec = z.infer<typeof scriptSpecSchema>;

export const nodeIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'node id must match ^[a-z0-9][a-z0-9-]*$');

export const nodeCardRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
});
export type NodeCardRef = z.infer<typeof nodeCardRefSchema>;

export const nodeDefSchema = z.object({
  id: nodeIdSchema,
  title: z.string().min(1),
  pass_method: passMethodSchema,
  inputs: z.array(ioSpecSchema).default([]),
  outputs: z.array(ioSpecSchema).default([]),
  ai: aiSpecSchema.optional(),
  script: scriptSpecSchema.optional(),
  max_rounds: z.number().int().positive().optional(),
  /** Provenance when the node was instantiated from a reusable node card. */
  card: nodeCardRefSchema.optional(),
});
export type NodeDefinition = z.infer<typeof nodeDefSchema>;

export const edgeSchema = z.object({
  from: nodeIdSchema,
  to: nodeIdSchema,
});
export type EdgeDefinition = z.infer<typeof edgeSchema>;

export const workflowDefaultsSchema = z.object({
  max_rounds: z.number().int().positive().default(3),
  ai_retries: z.number().int().nonnegative().default(2),
  ai_timeout_seconds: z.number().int().positive().default(1800),
});
export type WorkflowDefaults = z.infer<typeof workflowDefaultsSchema>;

export const templateSchema = z.object({
  schema: z.literal('workflow-template/v1'),
  id: z.string().min(1).max(100),
  name: z.string().min(1),
  revision: z.number().int().positive().default(1),
  description: z.string().optional(),
  /** Documents copied into `workspace/` whenever a project is created. */
  initial_inputs: z.array(initialInputDocumentSchema).default([]),
  defaults: workflowDefaultsSchema.optional(),
  nodes: z.array(nodeDefSchema).min(1),
  edges: z.array(edgeSchema).default([]),
  rework: z.record(z.string(), z.string()).default({}),
});
export type WorkflowTemplate = z.infer<typeof templateSchema>;

export const templateRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
});
export type TemplateRef = z.infer<typeof templateRefSchema>;

/**
 * Reusable node card template. A card holds the reusable configuration of one
 * workflow node (pass method, declared I/O, AI prompt, default agent profile,
 * limits). Adding a card to a workflow instantiates one node; the node can
 * then override fields, including which agent profile it uses.
 */
export const nodeCardSchema = z.object({
  schema: z.literal('node-card/v1'),
  id: z.string().min(1).max(100),
  name: z.string().min(1),
  revision: z.number().int().positive().default(1),
  description: z.string().optional(),
  pass_method: passMethodSchema,
  inputs: z.array(ioSpecSchema).default([]),
  outputs: z.array(ioSpecSchema).default([]),
  ai: aiSpecSchema.optional(),
  script: scriptSpecSchema.optional(),
  max_rounds: z.number().int().positive().optional(),
});
export type NodeCardTemplate = z.infer<typeof nodeCardSchema>;


export const workflowSchema = z.object({
  schema: z.literal('workflow/v1'),
  name: z.string().min(1),
  description: z.string().optional(),
  source_template: templateRefSchema,
  defaults: workflowDefaultsSchema,
  nodes: z.array(nodeDefSchema).min(1),
  edges: z.array(edgeSchema).default([]),
  rework: z.record(z.string(), z.string()).default({}),
});
export type WorkflowDefinition = z.infer<typeof workflowSchema>;

export const templateValidationIssueSchema = z.object({
  code: z.string(),
  message: z.string(),
  nodeId: z.string().optional(),
  path: z.string().optional(),
  severity: z.enum(['error', 'warning']).default('error'),
});
export type TemplateValidationIssue = z.infer<typeof templateValidationIssueSchema>;

export const templateValidationResultSchema = z.object({
  valid: z.boolean(),
  errors: z.array(templateValidationIssueSchema),
  warnings: z.array(templateValidationIssueSchema),
});
export type TemplateValidationResult = z.infer<typeof templateValidationResultSchema>;

export const nodeCardSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
  description: z.string().optional(),
  pass_method: passMethodSchema,
  inputs: z.array(ioSpecSchema).default([]),
  outputs: z.array(ioSpecSchema).default([]),
  ai: aiSpecSchema.optional(),
  script: scriptSpecSchema.optional(),
  max_rounds: z.number().int().positive().optional(),
  hasAi: z.boolean(),
  hasScript: z.boolean(),
  defaultAgent: z.string().optional(),
  validation: templateValidationResultSchema,
});
export type NodeCardSummary = z.infer<typeof nodeCardSummarySchema>;
