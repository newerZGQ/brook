import { z } from 'zod';

export const environmentVariablesSchema = z.record(
  z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'environment variable names must match ^[A-Za-z_][A-Za-z0-9_]*$'),
  z.string().refine((value) => !value.includes('\0'), 'environment variable values must not contain NUL'),
);
export type EnvironmentVariables = z.infer<typeof environmentVariablesSchema>;

export const agentRuntimeConfigSchema = z.object({
  adapter: z.string(),
  options: z.record(z.unknown()).default({}),
});
export type AgentRuntimeConfig = z.infer<typeof agentRuntimeConfigSchema>;

export const agentProfileConfigSchema = z.object({
  runtime: z.string(),
  options: z.record(z.unknown()).default({}),
});
export type AgentProfileConfig = z.infer<typeof agentProfileConfigSchema>;

/**
 * One path an agent may access outside or inside the project workspace.
 * `write` paths are exposed to the runtime sandbox; `read` paths are shared as
 * context references without granting additional write access.
 */
export const contextPathSchema = z.object({
  path: z.string().trim().min(1),
  access: z.enum(['read', 'write']).default('write'),
  desc: z.string().trim().default(''),
});
export type ContextPath = z.infer<typeof contextPathSchema>;

/** Shared Context: the instance prompt and accessible paths. */
export const contextConfigSchema = z.object({
  prompt: z.string().default(''),
  paths: z.array(contextPathSchema).max(64).default([]),
});
export type ContextConfig = z.infer<typeof contextConfigSchema>;

/**
 * Default route for new Assistant conversations. Blank fields fall back to the
 * first registered runtime that declares `conversation: true` and to that
 * runtime's own provider/model defaults.
 */
export const assistantConfigSchema = z.object({
  runtime: z.string().trim().max(100).default(''),
  model: z.string().trim().max(300).default(''),
  provider: z.string().trim().max(300).default(''),
  reasoningEffort: z.string().trim().max(100).default(''),
});
export type AssistantConfig = z.infer<typeof assistantConfigSchema>;

export const appConfigSchema = z.object({
  schema: z.literal('app-config/v1').default('app-config/v1'),
  server: z
    .object({
      host: z.string().default('127.0.0.1'),
      port: z.number().int().positive().default(8787),
    })
    .default({}),
  agentRuntimes: z.record(z.string(), agentRuntimeConfigSchema).default({}),
  agentProfiles: z.record(z.string(), agentProfileConfigSchema).default({}),
  /** Shared non-secret environment variables available to scripts, prompts, and MCP. */
  environment: environmentVariablesSchema.default({}),
  /** Shared Context: instance prompt and accessible paths. */
  context: contextConfigSchema.default({}),
  /** Default runtime/model route for new Assistant conversations. */
  assistant: assistantConfigSchema.default({}),
  ai: z.object({ concurrency: z.number().int().positive().default(1) }).default({}),
  /**
   * External notification settings. Carried as `unknown` here so a damaged
   * `notifications` section can never make `loadAppConfig()` throw (which would
   * block startup); core's `parseNotificationsConfig()` validates it strictly
   * and degrades to disabled with a readable problem list.
   */
  notifications: z.unknown().optional(),
  paths: z
    .object({
      workflows: z.string().optional(),
      agents: z.string().optional(),
      blueprints: z.string().optional(),
      skills: z.string().optional(),
      mcpServers: z.string().optional(),
      projects: z.string().optional(),
    })
    .default({}),
});
export type AppConfig = z.infer<typeof appConfigSchema>;

/**
 * Optional file stored in the launch directory that redirects the next start to
 * another application data directory. `copyFrom` requests a one-time copy of
 * that source directory into this target before the target is used.
 */
export const appDataLocationFileSchema = z.object({
  schema: z.literal('app-data-location/v1').default('app-data-location/v1'),
  appDataDir: z.string().trim().min(1),
  copyFrom: z.string().trim().min(1).optional(),
});
export type AppDataLocationFile = z.infer<typeof appDataLocationFileSchema>;

export const appDataLocationInfoSchema = z.object({
  /** Directory the process was launched with (BROOK_APP_DATA or the default). */
  launchDir: z.string(),
  /** Directory currently serving the running process. */
  appDataDir: z.string(),
  /** Directory that the next start will use. */
  configuredAppDataDir: z.string(),
  /** Locator file in the launch directory. */
  locationFile: z.string(),
  /** Source directory to copy at the next start, if any. */
  pendingCopyFrom: z.string().nullable(),
  restartRequired: z.boolean(),
});
export type AppDataLocationInfo = z.infer<typeof appDataLocationInfoSchema>;

export const updateAppDataLocationSchema = z.object({
  appDataDir: z
    .string()
    .trim()
    .min(1)
    .refine((value) => !value.includes('\0'), 'app data directory must not contain NUL'),
  /** Copy the current data when the target has no config.yaml. Defaults to true. */
  copy: z.boolean().optional(),
});
export type UpdateAppDataLocation = z.infer<typeof updateAppDataLocationSchema>;
