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
