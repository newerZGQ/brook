import { z } from 'zod';
import { environmentVariablesSchema, contextPathSchema } from './config.js';

export const contextFileKindSchema = z.enum([
  'input',
  'output',
  'parameter',
  'transfer',
]);
export type ContextFileKind = z.infer<typeof contextFileKindSchema>;

/**
 * One workspace-relative file or directory that an agent may access. File
 * declarations are owned by the agent definition but are managed and shown
 * together under the application Context.
 */
export const contextFileEntrySchema = z.object({
  agentId: z.string().min(1),
  agentName: z.string().min(1),
  kind: contextFileKindSchema,
  path: z.string().min(1),
  required: z.boolean().default(false),
  description: z.string().default(''),
});
export type ContextFileEntry = z.infer<typeof contextFileEntrySchema>;

export const contextAgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
  files: z.array(contextFileEntrySchema).default([]),
});
export type ContextAgent = z.infer<typeof contextAgentSchema>;

/**
 * Context is every resource an agent may access while it runs: environment
 * variables, external paths, and the workspace files declared for each agent.
 */
export const contextViewSchema = z.object({
  schema: z.literal('context/v1'),
  env: environmentVariablesSchema,
  paths: z.array(contextPathSchema),
  /** All accessible workspace files, flattened across agents. */
  files: z.array(contextFileEntrySchema),
  agents: z.array(contextAgentSchema),
});
export type ContextView = z.infer<typeof contextViewSchema>;

export const contextUpdateSchema = z.object({
  env: environmentVariablesSchema.optional(),
  paths: z.array(contextPathSchema).max(64).optional(),
});
export type ContextUpdate = z.infer<typeof contextUpdateSchema>;
