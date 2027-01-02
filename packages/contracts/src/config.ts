import { z } from 'zod';
import { DEFAULT_MAX_LOOP_COUNT, LOOP_COUNT_HARD_MAX } from './workflow.js';

/** Mirrors `MAX_AI_CONCURRENCY` in settings.ts (kept here to avoid a module cycle). */
const MAX_AI_CONCURRENCY_LIMIT = 64;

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

/**
 * Deployment-level configuration (`<app-data>/config.yaml`, `app-config/v2`).
 * It only carries deployment-scoped sections: server listener, runtime registry
 * and model profiles. Workspace-scoped sections (`context`, `environment`,
 * `assistant`, `ai.concurrency`, `paths`) belong to
 * `workspaces/<workspaceId>/config.yaml`.
 */
export const appConfigSchema = z
  .object({
    schema: z.literal('app-config/v2').default('app-config/v2'),
    server: z
      .object({
        host: z.string().default('127.0.0.1'),
        port: z.number().int().positive().default(8787),
      })
      .default({}),
    agentRuntimes: z.record(z.string(), agentRuntimeConfigSchema).default({}),
    agentProfiles: z.record(z.string(), agentProfileConfigSchema).default({}),
    /** Reserved for a deployment-wide attempt cap (FR-17, P2). */
    ai: z
      .object({
        maxConcurrency: z
          .number()
          .int()
          .positive()
          .max(MAX_AI_CONCURRENCY_LIMIT)
          .optional(),
      })
      .strict()
      .default({}),
  })
  .strict();
export type DeploymentConfig = z.infer<typeof appConfigSchema>;

/** Legacy `app-config/v1` file, read only by the one-time workspace migration. */
export const legacyAppConfigSchema = z
  .object({
    schema: z.string().optional(),
    server: z
      .object({
        host: z.string().default('127.0.0.1'),
        port: z.number().int().positive().default(8787),
      })
      .default({}),
    agentRuntimes: z.record(z.string(), agentRuntimeConfigSchema).default({}),
    agentProfiles: z.record(z.string(), agentProfileConfigSchema).default({}),
    environment: environmentVariablesSchema.default({}),
    context: contextConfigSchema.default({}),
    assistant: assistantConfigSchema.default({}),
    ai: z.object({ concurrency: z.number().int().positive().default(1) }).default({}),
    paths: z
      .object({
        workflows: z.string().optional(),
        agents: z.string().optional(),
        blueprints: z.string().optional(),
        skills: z.string().optional(),
        mcpServers: z.string().optional(),
        projects: z.string().optional(),
        triggers: z.string().optional(),
      })
      .default({}),
    notifications: z.unknown().optional(),
  })
  .passthrough();
export type LegacyAppConfig = z.infer<typeof legacyAppConfigSchema>;

/** `paths.*` in a workspace config are declared relative to the workspace root. */
export const workspacePathsSchema = z.object({
  workflows: z.string().optional(),
  agents: z.string().optional(),
  blueprints: z.string().optional(),
  skills: z.string().optional(),
  mcpServers: z.string().optional(),
  projects: z.string().optional(),
  triggers: z.string().optional(),
});
export type WorkspacePathsConfig = z.infer<typeof workspacePathsSchema>;

/**
 * A workspace's override of the deployment `agentRuntimes` registry. Only
 * `options` may be overridden (credentials / model routing / profileHome);
 * `adapter` belongs to the deployment.
 */
export const workspaceRuntimeOverrideSchema = z.object({
  options: z.record(z.unknown()).default({}),
});
export type WorkspaceRuntimeOverride = z.infer<typeof workspaceRuntimeOverrideSchema>;

/** `<app-data>/workspaces/<workspaceId>/config.yaml` (`workspace-config/v1`). */
export const workspaceConfigSchema = z.object({
  schema: z.literal('workspace-config/v1').default('workspace-config/v1'),
  context: contextConfigSchema.default({}),
  environment: environmentVariablesSchema.default({}),
  assistant: assistantConfigSchema.default({}),
  ai: z
    .object({
      concurrency: z.number().int().positive().max(MAX_AI_CONCURRENCY_LIMIT).default(1),
    })
    .default({}),
  workflow: z
    .object({
      maxLoopCount: z
        .number()
        .int()
        .positive()
        .max(LOOP_COUNT_HARD_MAX)
        .default(DEFAULT_MAX_LOOP_COUNT),
    })
    .default({}),
  paths: workspacePathsSchema.default({}),
  agentRuntimes: z.record(z.string(), workspaceRuntimeOverrideSchema).optional(),
  /**
   * External notification settings. Carried as `unknown` here so a damaged
   * `notifications` section can never make the workspace config unreadable
   * (which would block startup); core's `parseNotificationsConfig()` validates
   * it strictly and degrades to disabled with a readable problem list.
   */
  notifications: z.unknown().optional(),
});
export type WorkspaceConfig = z.infer<typeof workspaceConfigSchema>;

/** Fully resolved runtime configuration handed to one workspace's instances. */
export interface ResolvedWorkspacePaths {
  workflows: string;
  agents: string;
  blueprints: string;
  skills: string;
  mcpServers: string;
  projects: string;
  triggers: string;
}

export interface RuntimeConfig {
  schema: 'app-config/v1' | 'app-config/v2';
  server: { host: string; port: number };
  agentRuntimes: Record<string, AgentRuntimeConfig>;
  agentProfiles: Record<string, AgentProfileConfig>;
  /** Workspace-scoped sections (effective values). */
  environment: EnvironmentVariables;
  context: ContextConfig;
  assistant: AssistantConfig;
  ai: { concurrency: number; maxConcurrency?: number };
  /** Workspace-scoped workflow limits (`workflow.maxLoopCount`). */
  workflow?: { maxLoopCount?: number };
  paths: ResolvedWorkspacePaths;
  workspaceId: string;
  workspaceRoot: string;
  /** Deployment root: diagnostics and logs only; never exposed to models. */
  appDataDir: string;
  /** Workspace-scoped external notification settings (validated by core). */
  notifications?: unknown;
}

/**
 * Effective configuration shape used by `ProductService` and friends. In a
 * workspace-scoped deployment this is a `RuntimeConfig`; single-workspace
 * embedding (tests, library use) may build the same shape directly.
 */
export type AppConfig = RuntimeConfig;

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
