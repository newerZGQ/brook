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
  /** Where the effective options come from: this workspace or the deployment default. */
  optionsSource: z.enum(['workspace', 'deployment']).optional(),
  /** Option keys overridden by the current workspace config. */
  overriddenKeys: z.array(z.string()).optional(),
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

/**
 * Upper bound for the global AI attempt limit. It matches the worker
 * concurrency cap so one machine is never asked to run more attempts than a
 * registered worker may declare.
 */
export const MAX_AI_CONCURRENCY = 64;

/**
 * Global limit on concurrently running AI attempts (`ai.concurrency`). Raising
 * it starts queued attempts immediately; lowering it lets in-flight attempts
 * finish and only blocks new ones.
 */
export const aiSettingsSchema = z.object({
  concurrency: z.number().int().positive(),
});
export type AiSettings = z.infer<typeof aiSettingsSchema>;

export const aiSettingsUpdateSchema = z
  .object({
    concurrency: z
      .number()
      .int()
      .min(1, 'AI concurrency must be at least 1')
      .max(MAX_AI_CONCURRENCY, `AI concurrency must be at most ${MAX_AI_CONCURRENCY}`),
  })
  .strict();
export type AiSettingsUpdate = z.infer<typeof aiSettingsUpdateSchema>;

/**
 * Read-only workspace workflow settings. Returns the effective
 * `workflow.maxLoopCount` (default `DEFAULT_MAX_LOOP_COUNT`).
 */
export const workflowSettingsSchema = z.object({
  maxLoopCount: z.number().int().positive(),
});
export type WorkflowSettings = z.infer<typeof workflowSettingsSchema>;

/** Application-level environment variables (secrets are masked by the API). */
export const environmentSettingsSchema = z.object({
  env: environmentVariablesSchema,
});
export type EnvironmentSettings = z.infer<typeof environmentSettingsSchema>;

export const environmentSettingsUpdateSchema = z.object({
  env: environmentVariablesSchema,
});
export type EnvironmentSettingsUpdate = z.infer<typeof environmentSettingsUpdateSchema>;
