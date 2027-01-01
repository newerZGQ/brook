import { z } from 'zod';
import type { ProjectStatus } from './project.js';

export const TRIGGER_NAME_MAX = 80;
export const TRIGGER_DESCRIPTION_MAX = 200;
export const TRIGGER_MAX_FILTERS = 20;
export const TRIGGER_CRON_MAX = 256;
export const TRIGGER_FILTER_VALUE_MAX = 200;

/**
 * Trigger ids are also file names (`<workspace>/triggers/<id>.yaml` and
 * `<workspace>/triggers-activity/.../<id>`), so path separators, `..` and
 * percent escapes are never valid. The same regex validates stored files and
 * every path taken from a request.
 */
export const TRIGGER_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** Trigger sources available in this release. New sources are new kind definitions. */
export const triggerKindSchema = z.enum(['schedule', 'github']);
export type TriggerKind = z.infer<typeof triggerKindSchema>;

export const triggerTargetTypeSchema = z.enum(['workflow', 'blueprint']);
export type TriggerTargetType = z.infer<typeof triggerTargetTypeSchema>;

export const triggerTargetSchema = z.object({
  type: triggerTargetTypeSchema,
  id: z.string().min(1),
});
export type TriggerTarget = z.infer<typeof triggerTargetSchema>;

export const schedulePresetSchema = z.enum(['hourly', 'daily', 'weekly', 'custom']);
export type SchedulePreset = z.infer<typeof schedulePresetSchema>;

/** SEM-7: what happens when the previous run of this trigger is still active. */
export const triggerOverlapSchema = z.enum(['skip', 'buffer_one', 'parallel']);
export type TriggerOverlap = z.infer<typeof triggerOverlapSchema>;

// The schedule config schema only checks shape. Field-level semantics (required
// time/cron, HH:MM format, minute/weekday range, never-runs) are validated by
// the kind definition and reported as 422 with `details.field` + `details.reason`.
const looseTime = z.string().max(32).optional();
const looseCron = z.string().max(TRIGGER_CRON_MAX).optional();

export const scheduleTriggerConfigSchema = z.object({
  preset: schedulePresetSchema.default('daily'),
  minute: z.number().optional(),
  time: looseTime,
  weekday: z.number().optional(),
  cron: looseCron,
  timezone: z.string().min(1),
  overlap: triggerOverlapSchema.default('skip'),
  max_runs_per_hour: z.number().int().positive().max(1000).nullable().default(null),
});
export type ScheduleTriggerConfig = z.infer<typeof scheduleTriggerConfigSchema>;

export const githubEventSchema = z.enum(['pull_request', 'issues', 'release']);
export type GitHubEventName = z.infer<typeof githubEventSchema>;

export const githubFilterFieldSchema = z.enum([
  'author',
  'title',
  'body',
  'base_branch',
  'head_branch',
  'labels',
  'is_draft',
  'is_merged',
]);
export type GitHubFilterField = z.infer<typeof githubFilterFieldSchema>;

export const githubFilterOperatorSchema = z.enum([
  'equals',
  'contains',
  'starts_with',
  'one_of',
  'not_one_of',
  'matches_regex',
]);
export type GitHubFilterOperator = z.infer<typeof githubFilterOperatorSchema>;

export const githubFilterSchema = z.object({
  field: githubFilterFieldSchema,
  operator: githubFilterOperatorSchema,
  value: z.string().max(TRIGGER_FILTER_VALUE_MAX),
});
export type GitHubFilter = z.infer<typeof githubFilterSchema>;

export const githubTriggerConfigSchema = z.object({
  repository: z.string().max(200).default(''),
  event: githubEventSchema.default('pull_request'),
  action: z.string().min(1).nullable().default(null),
  filters: z.array(githubFilterSchema).max(TRIGGER_MAX_FILTERS).default([]),
  overlap: triggerOverlapSchema.default('skip'),
  max_runs_per_hour: z.number().int().positive().max(1000).nullable().default(null),
});
export type GithubTriggerConfig = z.infer<typeof githubTriggerConfigSchema>;

export const triggerKindConfigSchema = z.object({
  schedule: scheduleTriggerConfigSchema.optional(),
  github: githubTriggerConfigSchema.optional(),
});
export type TriggerKindConfig = z.infer<typeof triggerKindConfigSchema>;

/**
 * One trigger = one source (`kind`) + one target + one config state.
 * Stored as `<workspace>/triggers/<id>.yaml`; this schema also validates the
 * file when the library loads it (a bad file is skipped and logged).
 */
export const triggerSchema = z
  .object({
    schema: z.literal('trigger/v1'),
    id: z.string().regex(TRIGGER_ID_PATTERN),
    name: z.string().trim().min(1).max(TRIGGER_NAME_MAX),
    description: z.string().max(TRIGGER_DESCRIPTION_MAX).default(''),
    kind: triggerKindSchema,
    kind_config: triggerKindConfigSchema,
    target: triggerTargetSchema,
    enabled: z.boolean().default(true),
    revision: z.number().int().positive(),
    created_at: z.string(),
    updated_at: z.string(),
    next_fire_at: z.string().nullable().default(null),
    pending_scheduled_at: z.string().nullable().default(null),
  })
  .superRefine((trigger, ctx) => {
    const hasSchedule = trigger.kind_config.schedule !== undefined;
    const hasGithub = trigger.kind_config.github !== undefined;
    const kindsMatch =
      trigger.kind === 'schedule' ? hasSchedule && !hasGithub : hasGithub && !hasSchedule;
    if (!kindsMatch) {
      ctx.addIssue({
        code: 'custom',
        path: ['kind_config'],
        message: 'kind_config must contain exactly the selected trigger kind',
      });
    }
    if ((trigger.kind === 'github' || !trigger.enabled) && trigger.next_fire_at !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['next_fire_at'],
        message: 'next_fire_at must be null',
      });
    }
    if (
      trigger.pending_scheduled_at !== null &&
      (trigger.kind !== 'schedule' || trigger.kind_config.schedule?.overlap !== 'buffer_one')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['pending_scheduled_at'],
        message: 'pending_scheduled_at is only valid for schedule triggers with overlap=buffer_one',
      });
    }
  });
export type Trigger = z.infer<typeof triggerSchema>;

/** Write-side outcome vocabulary. Reads accept any string (unknown values are shown as-is). */
export const triggerActivityOutcomeSchema = z.enum([
  'created',
  'failed',
  'filtered',
  'duplicate',
  'rate_limited',
  'skipped',
  'paused',
]);
export type TriggerActivityOutcome = z.infer<typeof triggerActivityOutcomeSchema>;

export const triggerActivitySourceSchema = z.enum(['schedule', 'github', 'manual']);
export type TriggerActivitySource = z.infer<typeof triggerActivitySourceSchema>;

export const triggerActivitySchema = z.object({
  id: z.string(),
  trigger_id: z.string(),
  at: z.string(),
  outcome: z.string(),
  reason: z.string().nullable().default(null),
  project_id: z.string().nullable().default(null),
  source: triggerActivitySourceSchema,
  dedupe_key: z.string().nullable().default(null),
  scheduled_at: z.string().nullable().default(null),
  delivery_id: z.string().nullable().default(null),
  payload_path: z.string().nullable().default(null),
});
export type TriggerActivity = z.infer<typeof triggerActivitySchema>;

/** One row of `GET /api/triggers` (the list page only reads these fields). */
export interface TriggerSummaryView {
  id: string;
  name: string;
  description: string;
  kind: TriggerKind;
  target: { type: TriggerTargetType; id: string; name: string | null };
  enabled: boolean;
  revision: number;
  next_fire_at: string | null;
  timezone: string | null;
  schedule_summary: string | null;
  receives_events: boolean;
  last_activity: {
    id: string;
    at: string;
    outcome: string;
    reason: string | null;
    project_id: string | null;
    project_status: ProjectStatus | null;
    source: TriggerActivitySource;
  } | null;
  created_at: string;
  updated_at: string;
}

export interface TriggerDetailView extends TriggerSummaryView {
  kind_config: TriggerKindConfig;
  pending_scheduled_at: string | null;
}

export interface TriggerActivityView extends Omit<TriggerActivity, 'outcome'> {
  outcome: string;
  project_status: ProjectStatus | null;
}

export interface TriggerActivityPage {
  activity: TriggerActivityView[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export interface TriggerPreviewResponse {
  next_fire_at: string | null;
  never_runs: boolean;
  schedule_cron: string | null;
  summary: string | null;
}

export interface TriggerListMeta {
  receives_events: boolean;
}

/** Request bodies. `kind_config` (and each inner config) is strict so typos are 400s. */
export const triggerKindConfigInputSchema = z
  .object({
    schedule: scheduleTriggerConfigSchema.strict().optional(),
    github: githubTriggerConfigSchema.strict().optional(),
  })
  .strict();

export const triggerCreateSchema = z.object({
  name: z.string().trim().min(1).max(TRIGGER_NAME_MAX),
  description: z.string().max(TRIGGER_DESCRIPTION_MAX).default(''),
  kind: triggerKindSchema,
  kind_config: triggerKindConfigInputSchema,
  target: triggerTargetSchema,
  enabled: z.boolean().default(true),
});

export const triggerUpdateSchema = z.object({
  name: z.string().trim().min(1).max(TRIGGER_NAME_MAX),
  description: z.string().max(TRIGGER_DESCRIPTION_MAX).default(''),
  kind: triggerKindSchema,
  kind_config: triggerKindConfigInputSchema,
  target: triggerTargetSchema,
});

export const triggerPreviewRequestSchema = z.object({
  schedule: scheduleTriggerConfigSchema.strict(),
});

export type TriggerCreateInput = z.infer<typeof triggerCreateSchema>;
export type TriggerUpdateInput = z.infer<typeof triggerUpdateSchema>;
export type TriggerCreateBody = z.input<typeof triggerCreateSchema>;
export type TriggerUpdateBody = z.input<typeof triggerUpdateSchema>;
export type TriggerPreviewRequest = z.infer<typeof triggerPreviewRequestSchema>;

/** `GET /api/triggers/:id/activity` filters. */
export const triggerActivityViewSchema = z.enum(['all', 'created', 'not_run']);
export type TriggerActivityViewFilter = z.infer<typeof triggerActivityViewSchema>;
export const triggerActivityOrderSchema = z.enum(['asc', 'desc']);
export type TriggerActivityOrder = z.infer<typeof triggerActivityOrderSchema>;
