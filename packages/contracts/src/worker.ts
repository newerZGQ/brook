import { z } from 'zod';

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
