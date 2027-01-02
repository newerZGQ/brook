import { z } from 'zod';
import { askUserLevelSchema } from './question.js';
import { skillIdSchema } from './skill.js';
import { mcpBindingSchema } from './mcp.js';

export const passMethodSchema = z.enum(['owner_submit', 'ai_ready', 'review']);
export type PassMethod = z.infer<typeof passMethodSchema>;

export const ioSpecSchema = z.object({
  path: z.string().min(1),
  required: z.boolean().default(false),
  description: z.string().default(''),
});
export type IoSpec = z.infer<typeof ioSpecSchema>;

/**
 * A declared output file or directory produced by an automated agent.
 * Declared outputs are required; there is no per-output required flag.
 */
export const outputSpecSchema = z.object({
  path: z.string().min(1),
  description: z.string().default(''),
});
export type OutputSpec = z.infer<typeof outputSpecSchema>;

export const stringParameterSchema = z.object({
  name: z.string().min(1),
  value: z.string().default(''),
  description: z.string().default(''),
  required: z.boolean().default(false),
});
export type StringParameter = z.infer<typeof stringParameterSchema>;

/**
 * An agent's string parameters are stored together in one workspace JSON file.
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
  timeout_seconds: z.number().int().positive().optional(),
  /**
   * Workflow-agent or reusable-agent question policy. Missing means `off` for
   * legacy definitions; new definitions use an explicit level.
   */
  ask_user_level: askUserLevelSchema.optional(),
  /** Application-level skills selected for this agent. */
  skills: z.array(skillIdSchema).default([]),
  /** Application-level MCP servers selected for this agent and their tool grants. */
  mcp: z.array(mcpBindingSchema).default([]),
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
  timeout_seconds: z.number().int().positive().optional(),
});
export type TransferSpec = z.infer<typeof transferSpecSchema>;

export const workflowAgentIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'agent id must match ^[a-z0-9][a-z0-9-]*$');

export const workerTargetSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'worker name must match ^[a-z0-9][a-z0-9-]*$');

export const agentRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
});
export type AgentRef = z.infer<typeof agentRefSchema>;

export const workflowAgentSchema = z.object({
  id: workflowAgentIdSchema,
  title: z.string().min(1),
  pass_method: passMethodSchema,
  inputs: z.array(ioSpecSchema).default([]),
  outputs: z.array(outputSpecSchema).default([]),
  string_params: stringParametersSchema.optional(),
  ai: aiSpecSchema.optional(),
  script: scriptSpecSchema.optional(),
  push: transferSpecSchema.optional(),
  pull: transferSpecSchema.optional(),
  /** Provenance when this workflow agent was instantiated from a reusable agent. */
  agent_ref: agentRefSchema.optional(),
  /** Origin inside a reusable workflow before blueprint compilation. */
  source_segment: z.string().optional(),
  source_agent: z.string().optional(),
  /** Execution worker override. Absent uses the workflow default. */
  worker: workerTargetSchema.optional(),
});
export type WorkflowAgent = z.infer<typeof workflowAgentSchema>;

export const edgeSchema = z.object({
  from: workflowAgentIdSchema,
  to: workflowAgentIdSchema,
});
export type EdgeDefinition = z.infer<typeof edgeSchema>;

export const DEFAULT_AI_TIMEOUT_SECONDS = 1800;

export const DEFAULT_COORDINATOR_MAX_CALLS = 3;

/** Default upper bound for a workflow-level loop count. */
export const DEFAULT_MAX_LOOP_COUNT = 1000;

/** Defensive hard upper bound for workspace `workflow.maxLoopCount`. */
export const LOOP_COUNT_HARD_MAX = 1_000_000;

/**
 * Default upper bound for a workflow-level loop count. Workspace config
 * `workflow.maxLoopCount` overrides it; kept for existing importers.
 */
export const MAX_LOOP_COUNT = DEFAULT_MAX_LOOP_COUNT;

/**
 * Default gate return (send-back) limit for each triggering agent. Every
 * agent that triggers a return has its own quota; the authoritative used/bonus
 * counters live in `loops.yaml` as `gate_returns` / `gate_return_bonus`.
 */
export const DEFAULT_GATE_MAX_RETURNS = 3;

/** Hard upper bound for the coordinator gate return budget. */
export const MAX_GATE_RETURNS = 20;

/**
 * Coordinator gate: when enabled, automated agents that finish with
 * `pass_method: ai_ready` do not pass straight away. They enter `awaiting_gate`
 * and consult the segment coordinator, which may let the workflow proceed or
 * send an upstream agent back. Disabled by default (legacy workflows unchanged).
 */
export const coordinatorGateSchema = z.object({
  enabled: z.boolean().default(false),
  /**
   * Per triggering agent return limit: the base number of accepted returns
   * each agent that asks the coordinator to send an upstream agent back may
   * use. Each triggering agent also gets its own reopen bonus, so the
   * effective limit is `max_returns + gate_return_bonus[agentId]` with the
   * authoritative counters kept in `loops.yaml` (`gate_returns` /
   * `gate_return_bonus`). Only the number shape is parsed here; the allowed
   * range is checked by `validateWorkflowDefinition()` so violations report
   * `gate_max_returns_invalid`.
   */
  max_returns: z.number().default(DEFAULT_GATE_MAX_RETURNS),
});
export type CoordinatorGate = z.infer<typeof coordinatorGateSchema>;

export const loopBudgetSchema = z.object({
  /** Optional total coordinator calls allowed across every iteration. */
  max_calls: z.number().int().positive().optional(),
  /** Optional total coordinator tokens allowed across every iteration. */
  max_tokens: z.number().int().positive().optional(),
});
export type LoopBudget = z.infer<typeof loopBudgetSchema>;

/**
 * Workflow-level repetition. The whole workflow segment runs `count` times;
 * every agent, including owner gates, runs again on each iteration.
 */
export const loopSpecSchema = z.object({
  // The schema only rejects absurd values; the effective limit comes from the
  // workspace `workflow.maxLoopCount` and is checked by core validation.
  count: z.number().int().positive().max(LOOP_COUNT_HARD_MAX).default(1),
  budget: loopBudgetSchema.optional(),
});
export type LoopSpec = z.infer<typeof loopSpecSchema>;

export const coordinatorBudgetSchema = z.object({
  /** Coordinator invocations allowed for one agent failure episode. */
  max_calls: z.number().int().positive().default(DEFAULT_COORDINATOR_MAX_CALLS),
  /** Optional cumulative token budget for that same failure episode. */
  max_tokens: z.number().int().positive().optional(),
});
export type CoordinatorBudget = z.infer<typeof coordinatorBudgetSchema>;

/**
 * The per-workflow coordinator. It is a workflow-level role, not an agent in the
 * DAG; it never passes or fails and owns no inputs or outputs.
 */
export const coordinatorSpecSchema = z.object({
  /** Agent runtime id or a legacy logical agent-profile id. */
  agent: z.string().min(1),
  model: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  reasoningEffort: z.string().min(1).optional(),
  maxTokens: z.number().int().positive().optional(),
  prompt: z.string().min(1),
  timeout_seconds: z.number().int().positive().optional(),
  /** Per-agent failure episode budget; omitted uses the default. */
  budget: coordinatorBudgetSchema.optional(),
  /** Optional completion gate; omitted means the gate is off. */
  gate: coordinatorGateSchema.optional(),
});
export type CoordinatorSpec = z.infer<typeof coordinatorSpecSchema>;

export const projectCoordinatorSchema = coordinatorSpecSchema.extend({
  /** Segment key this coordinator belongs to (`main` for a single workflow). */
  segment: z.string().min(1),
  /** The source workflow description, used as coordinator context. */
  goal: z.string().optional(),
});
export type ProjectCoordinator = z.infer<typeof projectCoordinatorSchema>;

export const projectLoopSchema = loopSpecSchema.extend({
  /** Segment key this loop belongs to (`main` for a single workflow). */
  segment: z.string().min(1),
});
export type ProjectLoop = z.infer<typeof projectLoopSchema>;

export const workflowDefinitionSchema = z.object({
  schema: z.literal('workflow-definition/v1'),
  id: z.string().min(1).max(100),
  name: z.string().min(1),
  revision: z.number().int().positive().default(1),
  description: z.string().optional(),
  /** Default execution worker for automated agents. `local` when absent. */
  worker: workerTargetSchema.optional(),
  /** Workflow-level repetition; omitted means one execution. */
  loop: loopSpecSchema.optional(),
  agents: z.array(workflowAgentSchema).min(1),
  edges: z.array(edgeSchema).default([]),
  // Workflows authored through the library always carry a coordinator; the
  // resolved form keeps it optional so blueprint compilation can reuse the DAG
  // validator for a combined graph without inventing a blueprint-level role.
  coordinator: coordinatorSpecSchema.optional(),
});
export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;

export const workflowRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
});
export type WorkflowRef = z.infer<typeof workflowRefSchema>;

/**
 * Reusable agent definition. It holds the reusable configuration of one
 * workflow agent (pass method, declared I/O, AI prompt, agent runtime, limits).
 * Adding it to a workflow instantiates one agent; the instantiated workflow
 * agent can then override fields.
 */
export const agentSchema = z.object({
  schema: z.literal('agent/v1'),
  id: z.string().min(1).max(100),
  name: z.string().min(1),
  revision: z.number().int().positive().default(1),
  description: z.string().optional(),
  pass_method: passMethodSchema,
  inputs: z.array(ioSpecSchema).default([]),
  outputs: z.array(outputSpecSchema).default([]),
  string_params: stringParametersSchema.optional(),
  ai: aiSpecSchema.optional(),
  script: scriptSpecSchema.optional(),
  push: transferSpecSchema.optional(),
  pull: transferSpecSchema.optional(),
  /** Execution worker override. Absent uses the workflow default. */
  worker: workerTargetSchema.optional(),
});
export type AgentDefinition = z.infer<typeof agentSchema>;

/**
 * Application-level workflow definition. It stores only references to agents
 * from the agent library; agent definitions are resolved when validating,
 * compiling, or creating a project.
 */
export const workflowLibraryEntrySchema = z.object({
  schema: z.literal('workflow-definition/v2'),
  id: z.string().min(1).max(100),
  name: z.string().min(1),
  revision: z.number().int().positive().default(1),
  description: z.string().optional(),
  /** Default execution worker for automated agents. `local` when absent. */
  worker: workerTargetSchema.optional(),
  /** Workflow-level repetition; omitted means one execution. */
  loop: loopSpecSchema.optional(),
  /** Agent-library ids in this workflow. Each agent may appear at most once. */
  agents: z.array(workflowAgentIdSchema).min(1),
  edges: z.array(edgeSchema).default([]),
  coordinator: coordinatorSpecSchema,
});
export type WorkflowLibraryEntry = z.infer<typeof workflowLibraryEntrySchema>;

export const workflowDetailSchema = z.object({
  workflow: workflowLibraryEntrySchema,
  agents: z.array(agentSchema),
});
export type WorkflowDetail = z.infer<typeof workflowDetailSchema>;


export const projectWorkflowSchema = z.object({
  schema: z.literal('workflow/v1'),
  name: z.string().min(1),
  description: z.string().optional(),
  agents: z.array(workflowAgentSchema).min(1),
  edges: z.array(edgeSchema).default([]),
  /** One bound coordinator for every compiled workflow segment. */
  coordinators: z.array(projectCoordinatorSchema).min(1),
  /** One bound loop policy for every compiled workflow segment. */
  loops: z.array(projectLoopSchema).optional(),
});
export type ProjectWorkflow = z.infer<typeof projectWorkflowSchema>;

export const validationIssueSchema = z.object({
  code: z.string(),
  message: z.string(),
  agentId: z.string().optional(),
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

export const agentSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
  description: z.string().optional(),
  pass_method: passMethodSchema,
  inputs: z.array(ioSpecSchema).default([]),
  outputs: z.array(outputSpecSchema).default([]),
  string_params: stringParametersSchema.optional(),
  ai: aiSpecSchema.optional(),
  script: scriptSpecSchema.optional(),
  push: transferSpecSchema.optional(),
  pull: transferSpecSchema.optional(),
  worker: workerTargetSchema.optional(),
  hasAi: z.boolean(),
  hasScript: z.boolean(),
  hasPush: z.boolean(),
  hasPull: z.boolean(),
  defaultAgent: z.string().optional(),
  /** Number of workflow-library entries currently referencing this agent. */
  usedByWorkflows: z.number().int().nonnegative().optional(),
  validation: validationResultSchema,
});
export type AgentSummary = z.infer<typeof agentSummarySchema>;
