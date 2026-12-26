import { z } from 'zod';
import { askUserLevelSchema } from './question.js';
import { skillIdSchema } from './skill.js';

export const passMethodSchema = z.enum(['owner_submit', 'ai_ready', 'review']);
export type PassMethod = z.infer<typeof passMethodSchema>;

export const ioSpecSchema = z.object({
  path: z.string().min(1),
  required: z.boolean().default(false),
  description: z.string().default(''),
});
export type IoSpec = z.infer<typeof ioSpecSchema>;

export const stringParameterSchema = z.object({
  name: z.string().min(1),
  value: z.string().default(''),
  description: z.string().default(''),
  required: z.boolean().default(false),
});
export type StringParameter = z.infer<typeof stringParameterSchema>;

/**
 * A node's string parameters are stored together in one workspace JSON file.
 * The file contains a flat object of parameter name to value; the entries here
 * define the names, initial values, and human-editable descriptions.
 */
export const stringParametersSchema = z.object({
  path: z.string().min(1),
  entries: z.array(stringParameterSchema).min(1),
});
export type StringParameters = z.infer<typeof stringParametersSchema>;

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
   * Workflow-node or reusable-node question policy. Missing means `off` for
   * legacy definitions; new definitions use an explicit level.
   */
  ask_user_level: askUserLevelSchema.optional(),
  /** Application-level skills selected for this node. */
  skills: z.array(skillIdSchema).default([]),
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

/**
 * A project-internal file handoff. A push copies from the execution worker's
 * workspace to the coordinator workspace; a pull copies from the coordinator
 * workspace to the execution worker's workspace. Paths use the same relative
 * layout on both sides; a trailing slash marks a directory. Existing targets
 * are overwritten in place (no version history).
 */
export const transferSpecSchema = z.object({
  source: z.string().min(1),
  target: z.string().min(1),
  retries: z.number().int().nonnegative().optional(),
  timeout_seconds: z.number().int().positive().optional(),
});
export type TransferSpec = z.infer<typeof transferSpecSchema>;

export const workflowNodeIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'node id must match ^[a-z0-9][a-z0-9-]*$');

export const workerTargetSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'worker name must match ^[a-z0-9][a-z0-9-]*$');

export const nodeRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
});
export type NodeRef = z.infer<typeof nodeRefSchema>;

export const workflowNodeSchema = z.object({
  id: workflowNodeIdSchema,
  title: z.string().min(1),
  pass_method: passMethodSchema,
  inputs: z.array(ioSpecSchema).default([]),
  string_params: stringParametersSchema.optional(),
  ai: aiSpecSchema.optional(),
  script: scriptSpecSchema.optional(),
  push: transferSpecSchema.optional(),
  pull: transferSpecSchema.optional(),
  max_rounds: z.number().int().positive().optional(),
  /** Provenance when this workflow node was instantiated from a reusable node. */
  node_ref: nodeRefSchema.optional(),
  /** Origin inside a reusable workflow before blueprint compilation. */
  source_segment: z.string().optional(),
  source_node: z.string().optional(),
  /** Execution worker override. Absent uses the workflow default. */
  worker: workerTargetSchema.optional(),
});
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;

export const edgeSchema = z.object({
  from: workflowNodeIdSchema,
  to: workflowNodeIdSchema,
});
export type EdgeDefinition = z.infer<typeof edgeSchema>;

export const DEFAULT_MAX_ROUNDS = 3;
export const DEFAULT_AI_RETRIES = 2;
export const DEFAULT_AI_TIMEOUT_SECONDS = 1800;

export const workflowDefinitionSchema = z.object({
  schema: z.literal('workflow-definition/v1'),
  id: z.string().min(1).max(100),
  name: z.string().min(1),
  revision: z.number().int().positive().default(1),
  description: z.string().optional(),
  /** Default execution worker for automated nodes. `local` when absent. */
  worker: workerTargetSchema.optional(),
  nodes: z.array(workflowNodeSchema).min(1),
  edges: z.array(edgeSchema).default([]),
  rework: z.record(z.string(), z.string()).default({}),
});
export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;

export const workflowRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
});
export type WorkflowRef = z.infer<typeof workflowRefSchema>;

/**
 * Reusable node definition. It holds the reusable configuration of one
 * workflow node (pass method, declared I/O, AI prompt, agent runtime, limits).
 * Adding it to a workflow instantiates one node; the instantiated workflow
 * node can then override fields.
 */
export const nodeSchema = z.object({
  schema: z.literal('node/v1'),
  id: z.string().min(1).max(100),
  name: z.string().min(1),
  revision: z.number().int().positive().default(1),
  description: z.string().optional(),
  pass_method: passMethodSchema,
  inputs: z.array(ioSpecSchema).default([]),
  string_params: stringParametersSchema.optional(),
  ai: aiSpecSchema.optional(),
  script: scriptSpecSchema.optional(),
  push: transferSpecSchema.optional(),
  pull: transferSpecSchema.optional(),
  max_rounds: z.number().int().positive().optional(),
  /** Execution worker override. Absent uses the workflow default. */
  worker: workerTargetSchema.optional(),
});
export type NodeDefinition = z.infer<typeof nodeSchema>;

/**
 * Application-level workflow definition. It stores only references to nodes
 * from the node library; node definitions are resolved when validating,
 * compiling, or creating a project.
 */
export const workflowLibraryEntrySchema = z.object({
  schema: z.literal('workflow-definition/v2'),
  id: z.string().min(1).max(100),
  name: z.string().min(1),
  revision: z.number().int().positive().default(1),
  description: z.string().optional(),
  /** Default execution worker for automated nodes. `local` when absent. */
  worker: workerTargetSchema.optional(),
  /** Node-library ids in this workflow. Each node may appear at most once. */
  nodes: z.array(workflowNodeIdSchema).min(1),
  edges: z.array(edgeSchema).default([]),
  rework: z.record(z.string(), z.string()).default({}),
});
export type WorkflowLibraryEntry = z.infer<typeof workflowLibraryEntrySchema>;

export const workflowDetailSchema = z.object({
  workflow: workflowLibraryEntrySchema,
  nodes: z.array(nodeSchema),
});
export type WorkflowDetail = z.infer<typeof workflowDetailSchema>;


export const projectWorkflowSchema = z.object({
  schema: z.literal('workflow/v1'),
  name: z.string().min(1),
  description: z.string().optional(),
  nodes: z.array(workflowNodeSchema).min(1),
  edges: z.array(edgeSchema).default([]),
  rework: z.record(z.string(), z.string()).default({}),
});
export type ProjectWorkflow = z.infer<typeof projectWorkflowSchema>;

export const validationIssueSchema = z.object({
  code: z.string(),
  message: z.string(),
  nodeId: z.string().optional(),
  path: z.string().optional(),
  severity: z.enum(['error', 'warning']).default('error'),
});
export type ValidationIssue = z.infer<typeof validationIssueSchema>;

export const validationResultSchema = z.object({
  valid: z.boolean(),
  errors: z.array(validationIssueSchema),
  warnings: z.array(validationIssueSchema),
});
export type ValidationResult = z.infer<typeof validationResultSchema>;

export const nodeSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
  description: z.string().optional(),
  pass_method: passMethodSchema,
  inputs: z.array(ioSpecSchema).default([]),
  string_params: stringParametersSchema.optional(),
  ai: aiSpecSchema.optional(),
  script: scriptSpecSchema.optional(),
  push: transferSpecSchema.optional(),
  pull: transferSpecSchema.optional(),
  max_rounds: z.number().int().positive().optional(),
  worker: workerTargetSchema.optional(),
  hasAi: z.boolean(),
  hasScript: z.boolean(),
  hasPush: z.boolean(),
  hasPull: z.boolean(),
  defaultAgent: z.string().optional(),
  /** Number of workflow-library entries currently referencing this node. */
  usedByWorkflows: z.number().int().nonnegative().optional(),
  validation: validationResultSchema,
});
export type NodeSummary = z.infer<typeof nodeSummarySchema>;
