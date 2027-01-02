/**
 * Pure derivation for the board page. No React, no queries, no sorting that the
 * server already did — every rule here mirrors the single definition in the
 * interaction design (§3 / §9.2 / §9.3) and is covered by unit tests.
 */
import { phaseLabels } from '@brook/contracts';
import type { InboxItem, InboxItemKind } from '@brook/contracts';
import { kindLabels } from '../../agent-labels';
import { formatDateTime, relativeTime } from '../../components';
import type { StreamConnectionState } from '../../streamStatus';
import type { ProjectSummary } from '../../types';

export type BoardBucket = 'needs_you' | 'running' | 'paused' | 'not_started' | 'passed';

/** Display order (IA-17 / UI-R-16). Must not be re-ordered. */
export const BOARD_BUCKET_ORDER: readonly BoardBucket[] = [
  'needs_you',
  'running',
  'paused',
  'not_started',
  'passed',
];

export const BOARD_BUCKET_LABELS: Record<BoardBucket, string> = {
  needs_you: 'Needs you',
  running: 'Running',
  paused: 'Paused',
  not_started: 'Not started',
  passed: 'Passed',
};

/** Default render cap (UI-R-63 / IX-11 / IS-16). */
export const BOARD_ROW_LIMIT = 50;

/** Group inbox items by projectId, keeping the server order untouched. */
export function pendingByProject(
  items: readonly InboxItem[] | null,
): Map<string, InboxItem[]> {
  const byProject = new Map<string, InboxItem[]>();
  if (!items) return byProject;
  for (const item of items) {
    const existing = byProject.get(item.projectId);
    if (existing) existing.push(item);
    else byProject.set(item.projectId, [item]);
  }
  return byProject;
}

/**
 * The single bucket rule (mutually exclusive, exhaustive):
 * Needs you → Paused → Running → Not started → Passed (fallback).
 */
export function bucketOf(
  project: Pick<ProjectSummary, 'status'>,
  pendingCount: number,
  inboxAvailable: boolean,
): BoardBucket {
  if (
    inboxAvailable
      ? pendingCount > 0 || project.status === 'failed'
      : project.status === 'failed'
  ) {
    return 'needs_you';
  }
  if (project.status === 'paused') return 'paused';
  if (project.status === 'running') return 'running';
  if (project.status === 'not_run') return 'not_started';
  return 'passed';
}

export function countBuckets(
  projects: readonly ProjectSummary[],
  pending: ReadonlyMap<string, readonly InboxItem[]>,
  inboxAvailable: boolean,
): Record<BoardBucket, number> {
  const counts: Record<BoardBucket, number> = {
    needs_you: 0,
    running: 0,
    paused: 0,
    not_started: 0,
    passed: 0,
  };
  for (const project of projects) {
    const bucket = bucketOf(project, pending.get(project.id)?.length ?? 0, inboxAvailable);
    counts[bucket] += 1;
  }
  return counts;
}

export interface BoardRowModel {
  project: ProjectSummary;
  bucket: BoardBucket;
  pending: readonly InboxItem[];
  pendingCount: number;
  /** pending[0]?.kind; when there is no pending item and status='failed' → 'agent_failed'. */
  dominantKind: InboxItemKind | null;
  source: { text: string; title: string | null };
  /** total === 0 → the page shows `No agents` (AC-30). */
  progress: { passed: number; total: number };
  failedCount: number;
}

function sourceOf(project: ProjectSummary): { text: string; title: string | null } {
  const blueprint = project.source.blueprint;
  if (blueprint) return { text: `Blueprint: ${blueprint.name}`, title: null };
  const segments = project.source.segments;
  if (segments.length === 0) return { text: 'Workflow: Unknown', title: null };
  const first = segments[0].workflow.name;
  const variant = segments[0].variant;
  if (variant) {
    return {
      text: `Temporary variant: ${first} r${segments[0].workflow.revision}`,
      title: variant.diff.summary,
    };
  }
  if (segments.length === 1) return { text: `Workflow: ${first}`, title: null };
  return {
    text: `Workflow: ${first} +${segments.length - 1} more`,
    title: `Workflow: ${segments.map((segment) => segment.workflow.name).join(', ')}`,
  };
}

export function buildRow(
  project: ProjectSummary,
  pending: readonly InboxItem[],
  inboxAvailable: boolean,
): BoardRowModel {
  const pendingCount = pending.length;
  const bucket = bucketOf(project, pendingCount, inboxAvailable);
  const dominantKind: InboxItemKind | null =
    pending[0]?.kind ?? (project.status === 'failed' ? 'agent_failed' : null);
  return {
    project,
    bucket,
    pending,
    pendingCount,
    dominantKind,
    source: sourceOf(project),
    progress: {
      passed: project.agents.filter((agent) => agent.status === 'passed').length,
      total: project.agents.length,
    },
    failedCount: project.failedAgents.length,
  };
}

/** Bucket filter ∩ case-insensitive project name substring; order preserved. */
export function filterRows(
  rows: readonly BoardRowModel[],
  selectedBucket: BoardBucket | null,
  query: string,
): BoardRowModel[] {
  const needle = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (selectedBucket !== null && row.bucket !== selectedBucket) return false;
    if (needle === '') return true;
    return row.project.name.toLowerCase().includes(needle);
  });
}

export interface BoardGroupModel {
  bucket: BoardBucket;
  rows: BoardRowModel[];
}

/** Fixed bucket order; empty buckets are dropped; intra-group order untouched. */
export function groupRows(rows: readonly BoardRowModel[]): BoardGroupModel[] {
  const groups: BoardGroupModel[] = [];
  for (const bucket of BOARD_BUCKET_ORDER) {
    const bucketRows = rows.filter((row) => row.bucket === bucket);
    if (bucketRows.length > 0) groups.push({ bucket, rows: bucketRows });
  }
  return groups;
}

/**
 * Cap the rendered rows across groups in display order.
 * `filteredCount` is the number of visible rows after filter/search;
 * `renderedCount` is how many actually render.
 */
export function capGroups(
  groups: readonly BoardGroupModel[],
  showAll: boolean,
  limit: number = BOARD_ROW_LIMIT,
): { groups: BoardGroupModel[]; renderedCount: number; filteredCount: number } {
  const filteredCount = groups.reduce((total, group) => total + group.rows.length, 0);
  if (showAll) {
    return {
      groups: groups.map((group) => ({ bucket: group.bucket, rows: [...group.rows] })),
      renderedCount: filteredCount,
      filteredCount,
    };
  }
  let remaining = limit;
  const capped: BoardGroupModel[] = [];
  for (const group of groups) {
    if (remaining <= 0) break;
    const rows = group.rows.slice(0, remaining);
    if (rows.length > 0) capped.push({ bucket: group.bucket, rows });
    remaining -= rows.length;
  }
  return { groups: capped, renderedCount: Math.min(filteredCount, limit), filteredCount };
}

/** Row status line copy (interaction design §12). */
export function statusLineText(row: BoardRowModel, inboxAvailable: boolean): string {
  const project = row.project;
  switch (row.bucket) {
    case 'needs_you': {
      const first = inboxAvailable ? row.pending[0] : undefined;
      if (!first) return 'Needs you · Failed';
      return `Needs you · ${kindLabels[first.kind]} · ${first.agentTitle} · R${first.round}`;
    }
    case 'running': {
      const agent = project.runningAgents[0];
      if (!agent) return 'Running';
      const parts = ['Running', agent.title, `R${agent.round}`];
      if (agent.phase) parts.push(phaseLabels[agent.phase]);
      let text = parts.join(' · ');
      if (project.runningAgents.length > 1) {
        text += ` · +${project.runningAgents.length - 1} more running`;
      }
      return text;
    }
    case 'paused':
      return project.pausedAt ? `Paused ${relativeTime(project.pausedAt)}` : 'Paused';
    case 'not_started':
      return 'Not started yet';
    case 'passed':
      return 'All agents passed';
  }
}

/** Absolute paused time as the status-line tooltip (AC-28 / IA-28). */
export function statusLineTitle(row: BoardRowModel): string | undefined {
  if ((row.bucket === 'paused' || row.project.status === 'paused') && row.project.pausedAt) {
    return formatDateTime(row.project.pausedAt);
  }
  return undefined;
}

export interface MetaPart {
  key: string;
  text: string;
  title?: string;
}

/** Row meta fragments in a fixed order; empty fragments are omitted. */
export function metaParts(row: BoardRowModel): MetaPart[] {
  const project = row.project;
  const parts: MetaPart[] = [];
  parts.push(
    row.source.title
      ? { key: 'source', text: row.source.text, title: row.source.title }
      : { key: 'source', text: row.source.text },
  );
  parts.push({
    key: 'progress',
    text:
      row.progress.total === 0
        ? 'No agents'
        : `${row.progress.passed}/${row.progress.total} agents passed`,
  });
  if (row.failedCount > 0) {
    parts.push({ key: 'failed', text: `${row.failedCount} failed` });
  }
  if (project.startedAt) {
    parts.push({
      key: 'started',
      text: `Started ${relativeTime(project.startedAt)}`,
      title: formatDateTime(project.startedAt),
    });
  }
  if (project.corrupt) {
    parts.push({ key: 'corrupt', text: 'Workflow locked' });
  }
  return parts;
}

/** Tooltip for the `{n} waiting` badge (ACT-14 / IA-27). */
export function waitingTitle(row: BoardRowModel): string {
  if (row.pendingCount === 0) return '';
  const kinds: string[] = [];
  for (const item of row.pending) {
    const label = kindLabels[item.kind];
    if (!kinds.includes(label)) kinds.push(label);
  }
  return `${row.pendingCount} waiting for you: ${kinds.join(', ')}`;
}

/** Accessible name of a summary tile (IA-11). `null` = inbox unavailable. */
export function tileAriaLabel(bucket: BoardBucket, count: number | null): string {
  const label = BOARD_BUCKET_LABELS[bucket];
  if (count === null) return `${label}: unavailable`;
  return `${label}: ${count} projects`;
}

export interface BoardAnnouncementState {
  needsYouCount: number;
  inboxAvailable: boolean;
  streamState: StreamConnectionState;
}

/**
 * Text for the page's single live region (IA-45 / §14 / TD §5.7).
 *
 * Only two things are ever spoken: a change of the `Needs you` project count
 * and a connection transition. The first observation seeds the baseline
 * silently, unchanged state stays silent, and a frozen page never announces
 * (IS-14: freezing is "no live updates", including no live announcements).
 */
export function announcementFor(
  prev: BoardAnnouncementState | null,
  next: BoardAnnouncementState,
  frozen = false,
): string {
  if (!prev || frozen) return '';
  let text = '';
  if (next.inboxAvailable && prev.needsYouCount !== next.needsYouCount) {
    text =
      next.needsYouCount === 1 ? '1 project needs you' : `${next.needsYouCount} projects need you`;
  }
  if (prev.streamState !== next.streamState) {
    if (next.streamState === 'reconnecting' || next.streamState === 'offline') {
      text = 'Live updates disconnected';
    } else if (next.streamState === 'live') {
      text = 'Connection restored';
    }
  }
  return text;
}

export type BoardGlyph =
  | 'failed'
  | 'running'
  | 'paused'
  | 'not_run'
  | 'passed'
  | 'question'
  | 'action'
  | 'gate'
  | 'waiting';

/** Shape for a bucket tile / row status icon (interaction design §8). */
export function bucketGlyph(
  bucket: BoardBucket,
  firstPendingKind: InboxItemKind | null,
): BoardGlyph {
  switch (bucket) {
    case 'needs_you':
      if (firstPendingKind === 'agent_question') return 'question';
      if (firstPendingKind === 'owner_action_required') return 'action';
      if (
        firstPendingKind === 'review_due' ||
        firstPendingKind === 'draft_ready' ||
        firstPendingKind === 'owner_work_required' ||
        firstPendingKind === 'gate_blocked'
      ) {
        return 'gate';
      }
      if (firstPendingKind === 'waiting_for_worker') return 'waiting';
      return 'failed';
    case 'running':
      return 'running';
    case 'paused':
      return 'paused';
    case 'not_started':
      return 'not_run';
    case 'passed':
      return 'passed';
  }
}
