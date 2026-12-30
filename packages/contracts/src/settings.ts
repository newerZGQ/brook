import { z } from 'zod';
import { environmentVariablesSchema } from './config.js';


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
});
export type AgentSettingsUpdate = z.infer<typeof agentSettingsUpdateSchema>;

/**
 * Default route new Assistant conversations start with. Blank means "leave it
 * to the runtime": blank runtime picks the first conversation-capable runtime,
 * blank model/provider/reasoningEffort use the runtime's own defaults.
 */
export const assistantSettingsSchema = z.object({
  runtime: z.string(),
  model: z.string(),
  provider: z.string(),
  reasoningEffort: z.string(),
});
export type AssistantSettings = z.infer<typeof assistantSettingsSchema>;

export const assistantSettingsUpdateSchema = z
  .object({
    runtime: z.string().trim().max(100).optional(),
    model: z.string().trim().max(300).optional(),
    provider: z.string().trim().max(300).optional(),
    reasoningEffort: z.string().trim().max(100).optional(),
  })
  .strict();
export type AssistantSettingsUpdate = z.infer<typeof assistantSettingsUpdateSchema>;

/** Application-level environment variables (secrets are masked by the API). */
export const environmentSettingsSchema = z.object({
  env: environmentVariablesSchema,
});
export type EnvironmentSettings = z.infer<typeof environmentSettingsSchema>;

export const environmentSettingsUpdateSchema = z.object({
  env: environmentVariablesSchema,
});
export type EnvironmentSettingsUpdate = z.infer<typeof environmentSettingsUpdateSchema>;
