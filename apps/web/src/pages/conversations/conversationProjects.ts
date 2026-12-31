import type { ProjectSummary } from '../../types';

export type ConversationProjectSummary = Pick<ProjectSummary, 'id' | 'name' | 'status'>;

export interface ConversationProjectRow {
  id: string;
  /** Undefined when `GET /api/projects` no longer knows this id (AC-10.3). */
  project?: ConversationProjectSummary;
}

/**
 * Build the sidebar `Projects` rows for a conversation (FR-10 / §5.13):
 * every recorded id is kept (no `slice` / folding), newest record first, and
 * each id is joined with the current project summary. `project_id` is never
 * part of this list — only `conversation.projects` is.
 */
export function conversationProjectRows(
  ids: readonly string[],
  projects: readonly ConversationProjectSummary[],
): ConversationProjectRow[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  return [...ids].reverse().map((id) => ({ id, project: byId.get(id) }));
}

/**
 * The `conversation.projects` ids that currently resolve to a `running`
 * project, in the recorded order. Ids that `GET /api/projects` no longer knows
 * are ignored (they never block the other projects), and an empty or missing
 * id list yields no running project.
 */
export function runningConversationProjects(
  ids: readonly string[] | undefined,
  projects: readonly ConversationProjectSummary[] | undefined,
): ConversationProjectSummary[] {
  if (!ids?.length || !projects?.length) return [];
  const byId = new Map(projects.map((project) => [project.id, project]));
  const running: ConversationProjectSummary[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const project = byId.get(id);
    if (project?.status === 'running') running.push(project);
  }
  return running;
}

/**
 * True while any conversation in the feed has at least one `running` related
 * project — the feed polls `GET /api/projects` only in that case.
 */
export function hasRunningConversationProject(
  conversations: readonly { projects?: readonly string[] }[],
  projects: readonly ConversationProjectSummary[] | undefined,
): boolean {
  if (!projects?.length) return false;
  const runningIds = new Set(
    projects.filter((project) => project.status === 'running').map((project) => project.id),
  );
  if (runningIds.size === 0) return false;
  return conversations.some((conversation) =>
    (conversation.projects ?? []).some((id) => runningIds.has(id)),
  );
}

export interface RunningProjectBadge {
  /** Short badge copy in the feed meta row, e.g. `1 running project`. */
  text: string;
  /** Full explanation for `title` / `aria-label`, including the project names. */
  label: string;
}

/**
 * The feed badge for a conversation whose related projects are running, or
 * `null` when none of them runs.
 */
export function runningProjectBadge(
  running: readonly ConversationProjectSummary[],
): RunningProjectBadge | null {
  const count = running.length;
  if (count === 0) return null;
  const names = running.map((project) => project.name).join(', ');
  return {
    text: `${count} running project${count === 1 ? '' : 's'}`,
    label:
      count === 1
        ? `1 related project is running: ${names}`
        : `${count} related projects are running: ${names}`,
  };
}
