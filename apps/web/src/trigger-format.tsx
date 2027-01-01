import type { ReactNode } from 'react';
import {
  DuplicateIcon,
  FailedIcon,
  FilterIcon,
  NotRunIcon,
  PassedIcon,
  PauseIcon,
  StoppedIcon,
} from './icons';

export interface OutcomeDisplay {
  icon: ReactNode;
  tone: 'green' | 'red' | 'amber' | 'muted';
  label: string;
}

/**
 * Display dictionary for one trigger decision. Unknown outcomes are shown
 * verbatim (the row is never hidden).
 */
export function describeOutcome(outcome: string, reason: string | null): OutcomeDisplay {
  switch (outcome) {
    case 'created':
      return { icon: <PassedIcon />, tone: 'green', label: 'Created project' };
    case 'failed':
      return { icon: <FailedIcon />, tone: 'red', label: `Failed: ${reason ?? 'Unknown error'}` };
    case 'filtered':
      return { icon: <FilterIcon />, tone: 'muted', label: 'Filtered out' };
    case 'duplicate':
      return { icon: <DuplicateIcon />, tone: 'muted', label: 'Duplicate delivery' };
    case 'rate_limited':
      return { icon: <PauseIcon />, tone: 'amber', label: 'Rate limited' };
    case 'skipped':
      return { icon: <StoppedIcon />, tone: 'muted', label: 'Skipped — previous run still active' };
    case 'paused':
      return { icon: <PauseIcon />, tone: 'muted', label: 'Ignored — trigger is paused' };
    default:
      return { icon: <NotRunIcon />, tone: 'muted', label: outcome };
  }
}

/** `in 3h` / `3h ago` — relative distance that keeps its direction. */
export function formatRelativeSigned(value: string | null | undefined, nowMs = Date.now()): string {
  if (!value) return '—';
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value;
  const diff = ms - nowMs;
  const abs = Math.abs(diff);
  let unit: string;
  if (abs < 60_000) unit = `${Math.max(1, Math.round(abs / 1000))}s`;
  else if (abs < 3_600_000) unit = `${Math.round(abs / 60_000)}m`;
  else if (abs < 86_400_000) unit = `${Math.round(abs / 3_600_000)}h`;
  else unit = `${Math.round(abs / 86_400_000)}d`;
  return diff >= 0 ? `in ${unit}` : `${unit} ago`;
}

/** Absolute wall time in the trigger's time zone, e.g. `Jan 3, 2026, 09:00`. */
export function formatDateTimeInZone(
  value: string | null | undefined,
  timeZone: string | null | undefined,
): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat('en-US', {
      ...(timeZone ? { timeZone } : {}),
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

/**
 * `Next run` value shared by the list card, the Configuration card and the
 * editor preview. All three ingredients (absolute time, relative time, IANA
 * time zone) are part of the visible text.
 */
export function formatNextRun(options: {
  kind: 'schedule' | 'github';
  enabled: boolean;
  nextFireAt: string | null;
  timezone: string | null;
  receivesEvents?: boolean;
}): string {
  const { kind, enabled, nextFireAt, timezone } = options;
  if (kind === 'github') return options.receivesEvents ? 'Waiting for events' : 'Not receiving events';
  if (!enabled) return '—';
  if (!nextFireAt) return 'No upcoming run';
  const absolute = formatDateTimeInZone(nextFireAt, timezone);
  const relative = formatRelativeSigned(nextFireAt);
  return timezone ? `${absolute} (${relative}) · ${timezone}` : `${absolute} (${relative})`;
}

const FILTER_FIELD_LABELS: Record<string, string> = {
  author: 'Author',
  title: 'Title',
  body: 'Body',
  base_branch: 'Base branch',
  head_branch: 'Head branch',
  labels: 'Labels',
  is_draft: 'Is draft',
  is_merged: 'Is merged',
};

const FILTER_OPERATOR_LABELS: Record<string, string> = {
  equals: 'equals',
  contains: 'contains',
  starts_with: 'starts with',
  one_of: 'is one of',
  not_one_of: 'is not one of',
  matches_regex: 'matches regex',
};

export function filterFieldLabel(field: string): string {
  return FILTER_FIELD_LABELS[field] ?? field;
}

export function filterOperatorLabel(operator: string): string {
  return FILTER_OPERATOR_LABELS[operator] ?? operator;
}

export const GITHUB_EVENT_LABELS: Record<string, string> = {
  pull_request: 'Pull request',
  issues: 'Issue',
  release: 'Release',
};

export const GITHUB_EVENT_ACTIONS: Record<string, string[]> = {
  pull_request: ['opened', 'synchronize', 'closed', 'reopened'],
  issues: ['opened', 'edited', 'closed'],
  release: ['published'],
};

export function githubEventLabel(event: string): string {
  return GITHUB_EVENT_LABELS[event] ?? event;
}

export const SCHEDULE_PRESET_LABELS: Record<string, string> = {
  hourly: 'Every hour',
  daily: 'Every day',
  weekly: 'Every week',
  custom: 'Custom cron',
};

export const WEEKDAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 1, label: 'Monday' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
  { value: 6, label: 'Saturday' },
  { value: 0, label: 'Sunday' },
];

export const OVERLAP_LABELS: Record<string, string> = {
  skip: 'Skip this run',
  buffer_one: 'Queue one run',
  parallel: 'Run in parallel',
};
