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

/** One additional directory that AI node attempts may write to. */
export const nodeWritableRootSchema = z.object({
  path: z.string().trim().min(1),
  desc: z.string().trim().default(''),
});
export type NodeWritableRoot = z.infer<typeof nodeWritableRootSchema>;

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
  /** Owner-managed variables exposed to script workers and AI prompts. */
  env: environmentVariablesSchema.default({}),
  /**
   * Existing physical absolute directories outside the project workspace that
   * AI node attempts executed on this machine may also write to. Reads are
   * already unrestricted. Remote workers keep their own list in config.yaml;
   * script nodes are unsandboxed and do not consult this list.
   */
  nodeWritableRoots: z.array(nodeWritableRootSchema).max(64).default([]),
  ai: z.object({ concurrency: z.number().int().positive().default(1) }).default({}),
  paths: z
    .object({
      workflows: z.string().optional(),
      nodes: z.string().optional(),
      blueprints: z.string().optional(),
      skills: z.string().optional(),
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
