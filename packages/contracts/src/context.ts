import { z } from 'zod';
import { contextPathSchema } from './config.js';

/**
 * Context is the information shared by every AI interaction in this Brook
 * instance: the owner-written prompt that describes the instance's core
 * function, the accessible paths, and the application data directory.
 */
export const contextViewSchema = z.object({
  schema: z.literal('context/v2'),
  prompt: z.string(),
  paths: z.array(contextPathSchema),
  /** Current application data directory (projects, libraries, and settings). */
  appDataDir: z.string(),
});
export type ContextView = z.infer<typeof contextViewSchema>;

export const contextUpdateSchema = z.object({
  prompt: z.string().optional(),
  paths: z.array(contextPathSchema).max(64).optional(),
});
export type ContextUpdate = z.infer<typeof contextUpdateSchema>;
