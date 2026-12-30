import { z } from 'zod';

export const skillIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'skill id must match ^[a-z0-9][a-z0-9-]*$');
export type SkillId = z.infer<typeof skillIdSchema>;

/**
 * A reusable block of instructions selected by AI agents. Skills are stored in
 * the application-level skill library and are resolved into project snapshots
 * when a project is created.
 */
export const skillSchema = z.object({
  schema: z.literal('skill/v1'),
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  revision: z.number().int().positive().default(1),
  description: z.string().optional(),
  instructions: z.string().min(1).max(100_000),
});
export type Skill = z.infer<typeof skillSchema>;

export const skillSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
  description: z.string().optional(),
  instructionsBytes: z.number().int().nonnegative(),
  usedByAgents: z.number().int().nonnegative().default(0),
});
export type SkillSummary = z.infer<typeof skillSummarySchema>;
