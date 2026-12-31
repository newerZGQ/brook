import { z } from 'zod';
import { blueprintSummarySchema } from './blueprint.js';
import { agentSummarySchema, validationResultSchema } from './workflow.js';
import { skillSummarySchema } from './skill.js';
import { mcpServerSummarySchema } from './mcp.js';
import { workerInfoSchema } from './worker.js';
import { contextPathSchema } from './config.js';

/**
 * Components are a read-only projection of the existing application-level
 * libraries and configuration. The enum order is the Component secondary tab
 * order in the UI.
 */
export const componentTypeSchema = z.enum([
  'blueprint',
  'workflow',
  'agent',
  'skill',
  'mcp',
  'context',
  'worker',
]);
export type ComponentType = z.infer<typeof componentTypeSchema>;
export const COMPONENT_TYPES = componentTypeSchema.options;
export const CONTEXT_COMPONENT_ID = 'context';

// ---- summary: list entries (GET /api/components) ----

export const blueprintComponentSchema = blueprintSummarySchema.extend({
  type: z.literal('blueprint'),
  valid: z.boolean(),
});
export type BlueprintComponent = z.infer<typeof blueprintComponentSchema>;

export const workflowComponentSchema = z.object({
  type: z.literal('workflow'),
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  revision: z.number().int().positive(),
  valid: z.boolean(),
  agentCount: z.number().int().nonnegative(),
  agentIds: z.array(z.string()),
  loopCount: z.number().int().nonnegative(),
  usedByBlueprints: z.number().int().nonnegative(),
});
export type WorkflowComponent = z.infer<typeof workflowComponentSchema>;

export const agentComponentSchema = agentSummarySchema.extend({
  type: z.literal('agent'),
  /**
   * AgentSummary omits the on-disk `schema` literal; the component detail
   * carries it so its fields match `GET /api/agents/:id` (AC-1.6).
   */
  schema: z.literal('agent/v1'),
  valid: z.boolean(),
});
export type AgentComponent = z.infer<typeof agentComponentSchema>;

export const skillComponentSchema = skillSummarySchema.extend({
  type: z.literal('skill'),
});
export type SkillComponent = z.infer<typeof skillComponentSchema>;

export const mcpComponentSchema = mcpServerSummarySchema.extend({
  type: z.literal('mcp'),
});
export type McpComponent = z.infer<typeof mcpComponentSchema>;

export const contextComponentSchema = z.object({
  type: z.literal('context'),
  id: z.literal(CONTEXT_COMPONENT_ID),
  name: z.literal('Context'),
  prompt: z.string(),
  paths: z.array(contextPathSchema),
  appDataDir: z.string(),
});
export type ContextComponent = z.infer<typeof contextComponentSchema>;

export const workerComponentSchema = z.object({
  type: z.literal('worker'),
  id: z.string().min(1),
  name: z.string().min(1),
  online: z.boolean(),
});
export type WorkerComponent = z.infer<typeof workerComponentSchema>;

export const componentSummarySchema = z.discriminatedUnion('type', [
  blueprintComponentSchema,
  workflowComponentSchema,
  agentComponentSchema,
  skillComponentSchema,
  mcpComponentSchema,
  contextComponentSchema,
  workerComponentSchema,
]);
export type ComponentSummary = z.infer<typeof componentSummarySchema>;

// ---- detail: GET /api/components/:type/:id ----

export const componentDetailSchema = z.discriminatedUnion('type', [
  blueprintComponentSchema.extend({ validation: validationResultSchema }),
  workflowComponentSchema.extend({ validation: validationResultSchema }),
  agentComponentSchema,
  skillComponentSchema,
  mcpComponentSchema,
  contextComponentSchema,
  workerComponentSchema.extend({ instances: z.array(workerInfoSchema) }),
]);
export type ComponentDetail = z.infer<typeof componentDetailSchema>;

// ---- list request / response ----

export const componentListQuerySchema = z.object({
  type: componentTypeSchema.optional(),
  q: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export type ComponentListQuery = z.infer<typeof componentListQuerySchema>;

export const componentListSchema = z.object({
  components: z.array(componentSummarySchema),
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ComponentList = z.infer<typeof componentListSchema>;
