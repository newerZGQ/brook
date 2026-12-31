import { describe, expect, it } from 'vitest';
import { conversationProjectRows } from '../src/pages/conversations/conversationProjects';

const projects = [
  { id: 'prj_a', name: 'Alpha', status: 'not_run' as const },
  { id: 'prj_b', name: 'Beta', status: 'running' as const },
  { id: 'prj_c', name: 'Gamma', status: 'passed' as const },
  { id: 'prj_d', name: 'Delta', status: 'failed' as const },
  { id: 'prj_e', name: 'Epsilon', status: 'not_run' as const },
];

describe('conversationProjectRows', () => {
  it('returns no rows when the conversation has no recorded projects', () => {
    expect(conversationProjectRows([], projects)).toEqual([]);
  });

  it('lists every recorded project newest first without truncating at three', () => {
    const rows = conversationProjectRows(
      ['prj_a', 'prj_b', 'prj_c', 'prj_d', 'prj_e'],
      projects,
    );
    expect(rows.map((row) => row.id)).toEqual([
      'prj_e',
      'prj_d',
      'prj_c',
      'prj_b',
      'prj_a',
    ]);
    expect(rows.map((row) => row.project?.name)).toEqual([
      'Epsilon',
      'Delta',
      'Gamma',
      'Beta',
      'Alpha',
    ]);
    expect(rows.map((row) => row.project?.status)).toEqual([
      'not_run',
      'failed',
      'passed',
      'running',
      'not_run',
    ]);
  });

  it('keeps ids that are missing from /api/projects as unavailable rows', () => {
    const rows = conversationProjectRows(['prj_a', 'prj_missing'], projects);
    expect(rows).toEqual([
      { id: 'prj_missing', project: undefined },
      { id: 'prj_a', project: projects[0] },
    ]);
  });

  it('only reflects the ids it is given (a conversation project_id is never added)', () => {
    const rows = conversationProjectRows(['prj_b'], projects);
    expect(rows).toEqual([{ id: 'prj_b', project: projects[1] }]);
  });
});
