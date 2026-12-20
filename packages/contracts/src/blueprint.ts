import { z } from 'zod';
import {
  validationResultSchema,
  workflowDefinitionSchema,
  workflowNodeIdSchema,
} from './workflow.js';

export const blueprintIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'blueprint id must match ^[a-z0-9][a-z0-9-]*$');

export const blueprintRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});
export type BlueprintRef = z.infer<typeof blueprintRefSchema>;

export const blueprintSegmentSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'segment key must match ^[a-z0-9][a-z0-9-]*$'),
  name: z.string().min(1),
  /** Full snapshot of the source workflow revision. */
  workflow: workflowDefinitionSchema,
});
export type BlueprintSegment = z.infer<typeof blueprintSegmentSchema>;

export const blueprintEndpointSchema = z.object({
  segment: z.string().min(1),
  node: workflowNodeIdSchema,
});
export type BlueprintEndpoint = z.infer<typeof blueprintEndpointSchema>;

export const blueprintEdgeSchema = z.object({
  from: blueprintEndpointSchema,
  to: blueprintEndpointSchema,
});
export type BlueprintEdge = z.infer<typeof blueprintEdgeSchema>;

export const blueprintSchema = z.object({
  schema: z.literal('blueprint/v1'),
  id: blueprintIdSchema,
  name: z.string().min(1),
  description: z.string().optional(),
  segments: z.array(blueprintSegmentSchema).min(1),
  /** Additional edges across segments. Workflow-internal edges stay in snapshots. */
  handoffs: z.array(blueprintEdgeSchema).default([]),
  /** Cross-segment default rework targets for review nodes. */
  rework: z.array(blueprintEdgeSchema).default([]),
});
export type Blueprint = z.infer<typeof blueprintSchema>;

export const blueprintSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  segmentCount: z.number().int().nonnegative(),
  workflowCount: z.number().int().nonnegative(),
  /** Segments whose saved workflow snapshot is older than the source workflow. */
  availableUpdates: z
    .array(
      z.object({
        segment: z.string().min(1),
        workflowId: z.string().min(1),
        savedRevision: z.number().int().positive(),
        currentRevision: z.number().int().positive(),
      }),
    )
    .default([]),
  validation: validationResultSchema,
});
export type BlueprintSummary = z.infer<typeof blueprintSummarySchema>;
