import { z } from 'zod';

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
  ai: z.object({ concurrency: z.number().int().positive().default(1) }).default({}),
  paths: z
    .object({
      templates: z.string().optional(),
      nodeCards: z.string().optional(),
      projects: z.string().optional(),
    })
    .default({}),
});
export type AppConfig = z.infer<typeof appConfigSchema>;
