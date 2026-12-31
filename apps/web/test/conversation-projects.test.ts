import { describe, expect, it } from 'vitest';
import {
  conversationProjectRows,
  hasRunningConversationProject,
  runningConversationProjects,
  runningProjectBadge,
} from '../src/pages/conversations/conversationProjects';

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

describe('runningConversationProjects (AC-1 / AC-2 / AC-3 / AC-5)', () => {
  it('returns the running project of a conversation with a single running project', () => {
    expect(runningConversationProjects(['prj_b'], projects)).toEqual([projects[1]]);
  });

  it('returns every running project and keeps the recorded order', () => {
    const extra = [...projects, { id: 'prj_f', name: 'Zeta', status: 'running' as const }];
    expect(
      runningConversationProjects(['prj_f', 'prj_a', 'prj_b'], extra).map((p) => p.id),
    ).toEqual(['prj_f', 'prj_b']);
  });

  it('returns nothing when no related project is running', () => {
    expect(runningConversationProjects(['prj_a', 'prj_c', 'prj_d'], projects)).toEqual([]);
  });

  it('returns nothing when the conversation has no related project', () => {
    expect(runningConversationProjects([], projects)).toEqual([]);
    expect(runningConversationProjects(undefined, projects)).toEqual([]);
  });

  it('returns nothing while /api/projects has no data (loading or failed)', () => {
    expect(runningConversationProjects(['prj_b'], undefined)).toEqual([]);
    expect(runningConversationProjects(['prj_b'], [])).toEqual([]);
  });

  it('ignores ids that /api/projects no longer knows without blocking the rest (AC-5)', () => {
    expect(
      runningConversationProjects(['prj_missing', 'prj_b', 'prj_gone'], projects).map((p) => p.id),
    ).toEqual(['prj_b']);
  });

  it('counts a duplicated recorded id once', () => {
    expect(runningConversationProjects(['prj_b', 'prj_b'], projects)).toEqual([projects[1]]);
  });
});

describe('runningProjectBadge (AC-1 / AC-2 / AC-3)', () => {
  it('names the single running project and says it is a related project', () => {
    const badge = runningProjectBadge([projects[1]]);
    expect(badge).toEqual({
      text: '1 running project',
      label: '1 related project is running: Beta',
    });
  });

  it('pluralises the count and lists every running project name', () => {
    const badge = runningProjectBadge([
      { id: 'prj_b', name: 'Beta', status: 'running' },
      { id: 'prj_f', name: 'Zeta', status: 'running' },
    ]);
    expect(badge).toEqual({
      text: '2 running projects',
      label: '2 related projects are running: Beta, Zeta',
    });
  });

  it('produces no badge when nothing is running', () => {
    expect(runningProjectBadge([])).toBeNull();
  });
});

describe('hasRunningConversationProject (AC-4 polling gate)', () => {
  const conversations = [
    { projects: ['prj_a', 'prj_b'] },
    { projects: ['prj_c', 'prj_d'] },
    { projects: [] },
  ];

  it('is true while any conversation has a running related project', () => {
    expect(hasRunningConversationProject(conversations, projects)).toBe(true);
  });

  it('is false once no related project is running any more', () => {
    const settled = projects.map((project) =>
      project.id === 'prj_b' ? { ...project, status: 'passed' as const } : project,
    );
    expect(hasRunningConversationProject(conversations, settled)).toBe(false);
  });

  it('is false when a running project is not related to any conversation', () => {
    const unrelated = [{ id: 'prj_other', name: 'Other', status: 'running' as const }];
    expect(hasRunningConversationProject(conversations, unrelated)).toBe(false);
  });

  it('is false while /api/projects has no data', () => {
    expect(hasRunningConversationProject(conversations, undefined)).toBe(false);
    expect(hasRunningConversationProject(conversations, [])).toBe(false);
  });

  it('tolerates conversations without a projects field', () => {
    expect(hasRunningConversationProject([{ projects: ['prj_b'] }], projects)).toBe(true);
    expect(hasRunningConversationProject([{}], projects)).toBe(false);
  });
});
