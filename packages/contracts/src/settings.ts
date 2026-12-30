import { z } from 'zod';
import { environmentVariablesSchema, nodeWritableRootSchema } from './config.js';

export const agentApiKeySourceSchema = z.enum(['config', 'environment', 'credentials-file']);

/** Placeholder returned for secret-looking environment values. */
export const ENV_SECRET_MASK = '********';
export type AgentApiKeySource = z.infer<typeof agentApiKeySourceSchema>;

export const agentSettingsRuntimeSchema = z.object({
  id: z.string().min(1),
  adapter: z.string().min(1),
  /** Runtime options with secret values removed. */
  options: z.record(z.unknown()),
  /** Effective authentication, from any source. */
  apiKeyConfigured: z.boolean(),
  apiKeySource: agentApiKeySourceSchema.nullable(),
  /** Whether the key edited by this runtime's settings field is stored in config.yaml. */
  apiKeyStored: z.boolean(),
});
export type AgentSettingsRuntime = z.infer<typeof agentSettingsRuntimeSchema>;

export const agentSettingsProfileSchema = z.object({
  id: z.string().min(1),
  runtime: z.string().min(1),
  options: z.record(z.unknown()),
});
export type AgentSettingsProfile = z.infer<typeof agentSettingsProfileSchema>;

export const agentSettingsSchema = z.object({
  runtimes: z.array(agentSettingsRuntimeSchema),
  profiles: z.array(agentSettingsProfileSchema),
  /** Directories AI node attempts on this machine may write to beyond the workspace. */
  nodeWritableRoots: z.array(nodeWritableRootSchema).max(64).default([]),
  /** Secret-looking values are masked in API responses. */
  env: environmentVariablesSchema.default({}),
});
export type AgentSettings = z.infer<typeof agentSettingsSchema>;

export const agentProfileOptionsPatchSchema = z
  .object({
    provider: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    reasoningEffort: z.string().nullable().optional(),
    maxTokens: z.number().int().positive().nullable().optional(),
  })
  .passthrough();

export const agentSettingsRuntimeUpdateSchema = z.object({
  id: z.string().min(1),
  /** null clears the stored value, undefined keeps it, a string sets it. */
  apiKey: z.string().nullable().optional(),
  baseUrl: z.string().nullable().optional(),
  home: z.string().nullable().optional(),
  profileHome: z.string().nullable().optional(),
  workerProfile: z.string().nullable().optional(),
  /** DSH conversation workspace-write extras. null/[] clears them. */
  conversationWritableRoots: z.array(z.string().trim().min(1)).max(64).nullable().optional(),
});

export type AgentSettingsRuntimeUpdate = z.infer<typeof agentSettingsRuntimeUpdateSchema>;

export const agentSettingsProfileUpdateSchema = z.object({
  id: z.string().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'invalid profile id'),
  runtime: z.string().min(1),
  options: agentProfileOptionsPatchSchema.default({}),
});

export type AgentSettingsProfileUpdate = z.infer<typeof agentSettingsProfileUpdateSchema>;

export const agentSettingsUpdateSchema = z.object({
  runtimes: z.array(agentSettingsRuntimeUpdateSchema).default([]),
  profiles: z.array(agentSettingsProfileUpdateSchema).default([]),
  /** Replaces the full list when present; omitted preserves it. */
  nodeWritableRoots: z.array(nodeWritableRootSchema).max(64).nullable().optional(),
  /** Replaces the full variable map when present; omitted preserves it. */
  env: environmentVariablesSchema.optional(),
});
export type AgentSettingsUpdate = z.infer<typeof agentSettingsUpdateSchema>;
