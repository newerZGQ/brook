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
