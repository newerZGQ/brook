import { z } from 'zod';

export const workerNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(
    /^[a-z0-9][a-z0-9-]*$/,
    'worker name must match ^[a-z0-9][a-z0-9-]*$',
  );

export const workerPresetSchema = z.object({
  name: workerNameSchema.refine(
    (name) => name !== 'local',
    'worker name "local" is reserved',
  ),
});
export type WorkerPreset = z.infer<typeof workerPresetSchema>;

export const workerInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  registeredAt: z.string(),
  online: z.boolean(),
  local: z.boolean().default(false),
  runtimes: z.array(z.string()).default([]),
  concurrency: z.number().int().positive().default(1),
  activeAttempts: z.number().int().nonnegative().default(0),
  lastSeen: z.string().nullable().default(null),
  version: z.string().optional(),
  protocolVersion: z.number().int().positive().optional(),
});
export type WorkerInfo = z.infer<typeof workerInfoSchema>;
