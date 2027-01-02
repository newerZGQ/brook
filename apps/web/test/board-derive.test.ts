import { describe, expect, it, vi } from 'vitest';
import type { InboxItem, ProjectStatus, WorkflowVariantDiff } from '@brook/contracts';
import {
  announcementFor,
  BOARD_BUCKET_LABELS,
  BOARD_BUCKET_ORDER,
  BOARD_ROW_LIMIT,
  bucketGlyph,
  bucketOf,
  buildRow,
  capGroups,
  countBuckets,
  filterRows,
  groupRows,
  metaParts,
  pendingByProject,
  statusLineText,
  statusLineTitle,
  tileAriaLabel,
  waitingTitle,
  type BoardAnnouncementState,
} from '../src/pages/board/boardDerive';
import { formatDateTime, relativeTime } from '../src/components';
import { kindLabels } from '../src/agent-labels';
import type { ProjectAgentSummary, ProjectSummary } from '../src/types';

function agent(
  id: string,
  overrides: Partial<ProjectAgentSummary> = {},
): ProjectAgentSummary {
  return {
    id,
    title: `Agent ${id}`,
    status: 'not_run',
    round: 1,
    phase: null,
    ...overrides,
  };
}

function project(
  id: string,
  status: ProjectStatus,
  overrides: Partial<ProjectSummary> = {},
): ProjectSummary {
  return {
    id,
    name: `Project ${id}`,
    path: `/data/projects/${id}`,
    owner: { id: 'owner', display_name: 'Owner' },
    status,
    source: { segments: [] },
    createdAt: '2027-01-01T08:00:00.000Z',
    startedAt: null,
    pausedAt: null,
    revision: 1,
    corrupt: false,
    agents: [],
    runningAgents: [],
    failedAgents: [],
    ...overrides,
  };
}

function inboxItem(
  id: string,
  projectId: string,
  kind: InboxItem['kind'],
  overrides: Partial<InboxItem> = {},
): InboxItem {
  return {
    id,
    projectId,
    projectName: `Project ${projectId}`,
    agentId: 'a1',
    agentTitle: 'Planner',
    kind,
    round: 1,
    createdAt: '2027-01-01T08:30:00.000Z',
    ...overrides,
  };
}

const STATUSES: ProjectStatus[] = ['not_run', 'running', 'paused', 'passed', 'failed'];

const VARIANT_DIFF: WorkflowVariantDiff = {
  summary: '+1 节点 prd-from-code；coordinator.prompt 已改',
  added_agents: ['prd-from-code'],
  removed_agents: [],
  added_edges: [{ from: 'draft', to: 'prd-from-code' }],
  removed_edges: [],
  changed_agents: [],
  added_agents_overrides: [],
  coordinator_fields: ['prompt'],
  loop_fields: [],
  worker_changed: false,
  description_changed: false,
  gate_affected: false,
  cache_affected: false,
};

describe('bucketOf / countBuckets (AC-55)', () => {
  it('covers every ProjectStatus × pending count × inboxAvailable combination', () => {
    for (const status of STATUSES) {
      for (const pendingCount of [0, 1]) {
        for (const inboxAvailable of [true, false]) {
          const bucket = bucketOf({ status }, pendingCount, inboxAvailable);
          if (inboxAvailable) {
            if (pendingCount > 0 || status === 'failed') expect(bucket).toBe('needs_you');
            else if (status === 'paused') expect(bucket).toBe('paused');
            else if (status === 'running') expect(bucket).toBe('running');
            else if (status === 'not_run') expect(bucket).toBe('not_started');
            else expect(bucket).toBe('passed');
          } else {
            // Inbox unavailable: Needs you degrades to status === 'failed' only.
            expect(bucket).toBe(status === 'failed' ? 'needs_you' : status === 'paused' ? 'paused' : status === 'running' ? 'running' : status === 'not_run' ? 'not_started' : 'passed');
          }
        }
      }
    }
  });

  it('puts failed projects without inbox items into Needs you (IA-9)', () => {
    expect(bucketOf({ status: 'failed' }, 0, true)).toBe('needs_you');
    expect(bucketOf({ status: 'failed' }, 0, false)).toBe('needs_you');
  });

  it('puts a paused project with one pending item into Needs you (IA-10)', () => {
    expect(bucketOf({ status: 'paused' }, 1, true)).toBe('needs_you');
    expect(bucketOf({ status: 'paused' }, 0, true)).toBe('paused');
  });

  it('keeps buckets mutually exclusive and exhaustive: counts sum to project count', () => {
    const projects = [
      project('p1', 'running'),
      project('p2', 'running'),
      project('p3', 'paused'),
      project('p4', 'not_run'),
      project('p5', 'passed'),
      project('p6', 'failed'),
      project('p7', 'paused'),
    ];
    const items = [
      inboxItem('i1', 'p1', 'agent_question'),
      inboxItem('i2', 'p7', 'gate_blocked'),
    ];
    for (const inboxAvailable of [true, false]) {
      const pending = inboxAvailable ? pendingByProject(items) : pendingByProject(null);
      const counts = countBuckets(projects, pending, inboxAvailable);
      const sum = BOARD_BUCKET_ORDER.reduce((total, bucket) => total + counts[bucket], 0);
      expect(sum).toBe(projects.length);
      if (inboxAvailable) {
        // p1 (pending), p6 (failed) and p7 (paused + pending) are all Needs you.
        expect(counts).toEqual({ needs_you: 3, running: 1, paused: 1, not_started: 1, passed: 1 });
      } else {
        // Inbox unavailable: only failed stays; p7 joins Paused.
        expect(counts).toEqual({ needs_you: 1, running: 2, paused: 2, not_started: 1, passed: 1 });
      }
    }
  });

  it('reproduces the IA-8 sample: 2/2/1/1/1 and sums to 7', () => {
    const projects = [
      project('p1', 'running'),
      project('p2', 'running'),
      project('p3', 'paused'),
      project('p4', 'running'),
      project('p5', 'running'),
      project('p6', 'not_run'),
      project('p7', 'passed'),
    ];
    const items = [
      inboxItem('i1', 'p1', 'agent_question'),
      inboxItem('i2', 'p2', 'gate_blocked'),
    ];
    const pending = pendingByProject(items);
    const counts = countBuckets(projects, pending, true);
    expect(BOARD_BUCKET_ORDER.map((bucket) => BOARD_BUCKET_LABELS[bucket])).toEqual([
      'Needs you',
      'Running',
      'Paused',
      'Not started',
      'Passed',
    ]);
    expect(BOARD_BUCKET_ORDER.map((bucket) => counts[bucket])).toEqual([2, 2, 1, 1, 1]);
    expect(BOARD_BUCKET_ORDER.reduce((total, bucket) => total + counts[bucket], 0)).toBe(7);
  });
});

describe('pendingByProject', () => {
  it('aggregates items per project and keeps the server order', () => {
    const items = [
      inboxItem('i1', 'p1', 'agent_question'),
      inboxItem('i2', 'p2', 'gate_blocked'),
      inboxItem('i3', 'p1', 'review_due'),
    ];
    const map = pendingByProject(items);
    expect(map.get('p1')?.map((item) => item.id)).toEqual(['i1', 'i3']);
    expect(map.get('p2')?.map((item) => item.id)).toEqual(['i2']);
    expect(map.get('missing')).toBeUndefined();
    expect(pendingByProject(null).size).toBe(0);
  });
});

describe('groupRows', () => {
  it('drops empty buckets and keeps the fixed bucket order plus input order (IA-16 / IA-17)', () => {
    const projects = [
      project('p3', 'passed', { createdAt: '2027-01-01T09:00:00.000Z' }),
      project('p2', 'running', { createdAt: '2027-01-01T08:00:00.000Z' }),
      project('p1', 'running', { createdAt: '2027-01-01T07:00:00.000Z' }),
      project('p4', 'not_run'),
    ];
    const rows = projects.map((item) => buildRow(item, [], true));
    const groups = groupRows(rows);
    expect(groups.map((group) => group.bucket)).toEqual(['running', 'not_started', 'passed']);
    // The service order (createdAt desc) is preserved: the front-end never re-sorts.
    expect(groups[0].rows.map((row) => row.project.id)).toEqual(['p2', 'p1']);
  });
});

describe('statusLineText / statusLineTitle', () => {
  const runningProject = project('p1', 'running', {
    runningAgents: [
      agent('a1', { title: 'Planner', round: 2, phase: 'ai_drafting', status: 'running' }),
      agent('a2', { title: 'Reviewer', round: 1, phase: 'awaiting_review', status: 'running' }),
    ],
  });

  it('renders the running status line with phase and extra running agents (IA-26)', () => {
    const row = buildRow(runningProject, [], true);
    expect(row.bucket).toBe('running');
    expect(statusLineText(row, true)).toBe('Running · Planner · R2 · AI drafting · +1 more running');
  });

  it('omits the phase fragment when phase is null but keeps the round (IA-26)', () => {
    const row = buildRow(
      project('p1', 'running', {
        runningAgents: [agent('a1', { title: 'Planner', round: 3, phase: null })],
      }),
      [],
      true,
    );
    expect(statusLineText(row, true)).toBe('Running · Planner · R3');
  });

  it('shows a bare Running when there are no running agents', () => {
    const row = buildRow(project('p1', 'running'), [], true);
    expect(statusLineText(row, true)).toBe('Running');
  });

  it('renders the Needs you status line and the waiting badge title (IA-27)', () => {
    const pending = [
      inboxItem('i1', 'p1', 'agent_question', { agentTitle: 'Planner', round: 3 }),
      inboxItem('i2', 'p1', 'gate_blocked', { agentTitle: 'Reviewer', round: 1 }),
    ];
    const row = buildRow(project('p1', 'passed'), pending, true);
    expect(row.bucket).toBe('needs_you');
    expect(statusLineText(row, true)).toBe('Needs you · Agent question · Planner · R3');
    expect(waitingTitle(row)).toBe('2 waiting for you: Agent question, Gate waiting for owner');
    expect(row.dominantKind).toBe('agent_question');
  });

  it('falls back to Needs you · Failed when there is no pending item but status failed (IA-9)', () => {
    const row = buildRow(project('p1', 'failed'), [], true);
    expect(row.bucket).toBe('needs_you');
    expect(row.dominantKind).toBe('agent_failed');
    expect(statusLineText(row, true)).toBe('Needs you · Failed');
    // No pending item → no waiting badge, so there is no waiting title to build
    // (CR-4: the old `0 waiting for you: …` text was unreachable in the UI).
    expect(waitingTitle(row)).toBe('');
  });

  it('renders the paused status line with a relative time plus the absolute title (IA-28)', () => {
    const pausedAt = '2027-01-01T07:00:00.000Z';
    // Pin "now" 2h after pausedAt: relativeTime() only stays relative while the
    // gap is under the 24h cutoff, so a real wall clock would eventually flip
    // this assertion to the absolute-time branch.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T09:00:00.000Z'));
      const row = buildRow(project('p1', 'paused', { pausedAt }), [], true);
      expect(row.bucket).toBe('paused');
      expect(statusLineText(row, true)).toMatch(/^Paused \d+[a-z]+ ago$/);
      expect(statusLineTitle(row)).toBe(formatDateTime(pausedAt));
      expect(statusLineTitle(row)).not.toBe(statusLineText(row, true));
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders a bare Paused with no title when pausedAt is null (IA-28)', () => {
    const row = buildRow(project('p1', 'paused', { pausedAt: null }), [], true);
    expect(statusLineText(row, true)).toBe('Paused');
    expect(statusLineTitle(row)).toBeUndefined();
  });

  it('renders Not started yet and All agents passed', () => {
    expect(statusLineText(buildRow(project('p1', 'not_run'), [], true), true)).toBe(
      'Not started yet',
    );
    expect(statusLineText(buildRow(project('p1', 'passed'), [], true), true)).toBe(
      'All agents passed',
    );
  });
});

describe('metaParts', () => {
  it('shows source, progress, failed count and started time in a fixed order (IA-29)', () => {
    const startedAt = '2027-01-01T06:00:00.000Z';
    // Pin "now" 2h after startedAt so relativeTime() always takes the relative
    // branch (< 24h) instead of depending on the wall clock.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T08:00:00.000Z'));
      const row = buildRow(
        project('p1', 'running', {
          source: { segments: [{ key: 's1', workflow: { id: 'wf', name: 'Delivery', revision: 1 } }] },
          agents: [
            agent('a1', { status: 'passed' }),
            agent('a2', { status: 'not_run' }),
            agent('a3', { status: 'running' }),
          ],
          failedAgents: [agent('a2', { status: 'failed' }), agent('a3', { status: 'failed' })],
          startedAt,
        }),
        [],
        true,
      );
      const parts = metaParts(row);
      expect(parts.map((part) => part.key)).toEqual(['source', 'progress', 'failed', 'started']);
      expect(parts[0].text).toBe('Workflow: Delivery');
      expect(parts[1].text).toBe('1/3 agents passed');
      expect(parts[2].text).toBe('2 failed');
      expect(parts[3].text).toMatch(/^Started \d+[a-z]+ ago$/);
      expect(parts[3].title).toBe(formatDateTime(startedAt));
    } finally {
      vi.useRealTimers();
    }
  });

  it('prefers the blueprint name and appends +N more for multiple segments (IA-29)', () => {
    const blueprintRow = buildRow(
      project('p1', 'passed', {
        source: { blueprint: { id: 'bp', name: 'Release flow' }, segments: [] },
      }),
      [],
      true,
    );
    expect(metaParts(blueprintRow)[0].text).toBe('Blueprint: Release flow');

    const multiRow = buildRow(
      project('p2', 'passed', {
        source: {
          segments: [
            { key: 's1', workflow: { id: 'wf1', name: 'Discovery', revision: 1 } },
            { key: 's2', workflow: { id: 'wf2', name: 'Build', revision: 1 } },
            { key: 's3', workflow: { id: 'wf3', name: 'Ship', revision: 1 } },
          ],
        },
      }),
      [],
      true,
    );
    const source = metaParts(multiRow)[0];
    expect(source.text).toBe('Workflow: Discovery +2 more');
    expect(source.title).toBe('Workflow: Discovery, Build, Ship');
  });

  it('labels a variant project as Temporary variant: <workflow> r<N> with the diff summary as title (AC-34)', () => {
    const variantProject = project('p1', 'not_run', {
      source: {
        segments: [
          {
            key: 'main',
            workflow: { id: 'quick-feature', name: 'quick-feature', revision: 5 },
            variant: {
              id: 'var-1234abcd',
              conversation_id: 'conv-variant0001',
              diff: VARIANT_DIFF,
              validation: { valid: true, errors: [], warnings: [] },
              gate_affected: false,
              owner_confirmed: false,
              created_at: '2027-01-01T08:00:00.000Z',
            },
          },
        ],
      },
    });
    const row = buildRow(variantProject, [], true);
    expect(row.source).toEqual({
      text: 'Temporary variant: quick-feature r5',
      title: '+1 节点 prd-from-code；coordinator.prompt 已改',
    });
    const source = metaParts(row)[0];
    expect(source.key).toBe('source');
    expect(source.text).toBe('Temporary variant: quick-feature r5');
    expect(source.title).toBe('+1 节点 prd-from-code；coordinator.prompt 已改');

    // A non-variant project keeps the existing source copy verbatim (AC-34).
    const plain = buildRow(project('p2', 'not_run'), [], true);
    expect(metaParts(plain)[0].text).toBe('Workflow: Unknown');
    expect(buildRow(project('p3', 'not_run', {
      source: { segments: [{ key: 'main', workflow: { id: 'wf', name: 'Delivery', revision: 2 } }] },
    }), [], true).source).toEqual({ text: 'Workflow: Delivery', title: null });
  });

  it('falls back to Workflow: Unknown when there is no blueprint and no segment', () => {
    const row = buildRow(project('p1', 'passed', { source: { segments: [] } }), [], true);
    expect(metaParts(row)[0].text).toBe('Workflow: Unknown');
  });

  it('shows No agents instead of 0/0 when there are no agents (IA-30)', () => {
    const row = buildRow(project('p1', 'passed'), [], true);
    expect(metaParts(row)[1].text).toBe('No agents');
  });

  it('omits Started when startedAt is null and adds Workflow locked when corrupt (IA-29 / IA-31)', () => {
    const row = buildRow(project('p1', 'passed', { corrupt: true }), [], true);
    const parts = metaParts(row);
    expect(parts.map((part) => part.key)).toEqual(['source', 'progress', 'corrupt']);
    expect(parts[2].text).toBe('Workflow locked');
  });
});

describe('filterRows / capGroups', () => {
  function manyProjects(count: number): ProjectSummary[] {
    return Array.from({ length: count }, (_, index) =>
      project(`p${String(index).padStart(3, '0')}`, index % 2 === 0 ? 'passed' : 'running', {
        name: `project-${index}`,
      }),
    );
  }

  it('matches the trimmed, case-insensitive name substring (IA-19)', () => {
    const rows = [
      buildRow(project('p1', 'running', { name: 'payroll-sync' }), [], true),
      buildRow(project('p2', 'running', { name: 'payments-api' }), [], true),
      buildRow(project('p3', 'running', { name: 'docs-site' }), [], true),
    ];
    expect(filterRows(rows, null, '  PAY  ').map((row) => row.project.id)).toEqual(['p1', 'p2']);
    expect(filterRows(rows, null, '   ')).toHaveLength(3);
  });

  it('applies the bucket filter and the name search as an intersection (IA-21)', () => {
    const rows = [
      buildRow(project('p1', 'running', { name: 'payroll-sync' }), [], true),
      buildRow(project('p2', 'passed', { name: 'payments-api' }), [], true),
    ];
    expect(filterRows(rows, 'passed', 'pay').map((row) => row.project.id)).toEqual(['p2']);
    expect(filterRows(rows, 'paused', 'pay')).toHaveLength(0);
  });

  it('caps rendered rows at 50 across groups and expands when showAll is on (AC-59)', () => {
    const rows = manyProjects(51).map((item) => buildRow(item, [], true));
    const groups = groupRows(rows);
    const capped = capGroups(groups, false);
    expect(BOARD_ROW_LIMIT).toBe(50);
    expect(capped.filteredCount).toBe(51);
    expect(capped.renderedCount).toBe(50);
    expect(capped.groups.reduce((total, group) => total + group.rows.length, 0)).toBe(50);
    const expanded = capGroups(groups, true);
    expect(expanded.renderedCount).toBe(51);
    expect(expanded.filteredCount).toBe(51);
    expect(expanded.groups.reduce((total, group) => total + group.rows.length, 0)).toBe(51);
  });

  it('keeps everything when there are at most 50 visible rows', () => {
    const rows = manyProjects(10).map((item) => buildRow(item, [], true));
    const capped = capGroups(groupRows(rows), false);
    expect(capped.filteredCount).toBe(10);
    expect(capped.renderedCount).toBe(10);
  });
});

describe('tileAriaLabel / bucketGlyph', () => {
  it('names tiles with the bucket and count, and unavailable when inbox failed (IA-11)', () => {
    expect(tileAriaLabel('running', 2)).toBe('Running: 2 projects');
    expect(tileAriaLabel('needs_you', null)).toBe('Needs you: unavailable');
    expect(tileAriaLabel('not_started', 0)).toBe('Not started: 0 projects');
  });

  it('maps buckets to distinct shapes and uses the first pending kind for Needs you', () => {
    expect(bucketGlyph('running', null)).toBe('running');
    expect(bucketGlyph('paused', null)).toBe('paused');
    expect(bucketGlyph('not_started', null)).toBe('not_run');
    expect(bucketGlyph('passed', null)).toBe('passed');
    expect(bucketGlyph('needs_you', 'agent_question')).toBe('question');
    expect(bucketGlyph('needs_you', 'agent_failed')).toBe('failed');
    expect(bucketGlyph('needs_you', null)).toBe('failed');
    const glyphs = new Set([
      bucketGlyph('needs_you', 'agent_question'),
      bucketGlyph('running', null),
      bucketGlyph('paused', null),
      bucketGlyph('not_started', null),
      bucketGlyph('passed', null),
    ]);
    expect(glyphs.size).toBe(5);
  });
});

describe('announcementFor (IA-45 / IS-14)', () => {
  const state = (
    overrides: Partial<BoardAnnouncementState> = {},
  ): BoardAnnouncementState => ({
    needsYouCount: 1,
    inboxAvailable: true,
    streamState: 'live',
    ...overrides,
  });

  it('stays silent on the first observation', () => {
    expect(announcementFor(null, state())).toBe('');
  });

  it('announces a Needs you count of 0 → 1 as "1 project needs you"', () => {
    expect(announcementFor(state({ needsYouCount: 0 }), state({ needsYouCount: 1 }))).toBe(
      '1 project needs you',
    );
  });

  it('announces a Needs you count of 1 → 3 with the plural wording', () => {
    expect(announcementFor(state({ needsYouCount: 1 }), state({ needsYouCount: 3 }))).toBe(
      '3 projects need you',
    );
  });

  it('stays silent when the count is unchanged (no announcement on refresh)', () => {
    expect(announcementFor(state({ needsYouCount: 2 }), state({ needsYouCount: 2 }))).toBe('');
  });

  it('does not announce count changes while the inbox is unavailable', () => {
    expect(
      announcementFor(
        state({ needsYouCount: 0, inboxAvailable: false }),
        state({ needsYouCount: 2, inboxAvailable: false }),
      ),
    ).toBe('');
  });

  it('announces live → reconnecting / offline as "Live updates disconnected"', () => {
    expect(
      announcementFor(state({ streamState: 'live' }), state({ streamState: 'reconnecting' })),
    ).toBe('Live updates disconnected');
    expect(
      announcementFor(state({ streamState: 'live' }), state({ streamState: 'offline' })),
    ).toBe('Live updates disconnected');
  });

  it('announces reconnecting → live as "Connection restored"', () => {
    expect(
      announcementFor(state({ streamState: 'reconnecting' }), state({ streamState: 'live' })),
    ).toBe('Connection restored');
  });

  it('does not announce transitions into connecting', () => {
    expect(
      announcementFor(state({ streamState: 'live' }), state({ streamState: 'connecting' })),
    ).toBe('');
  });

  it('prefers the connection transition when both a count change and a transition happen', () => {
    expect(
      announcementFor(
        state({ needsYouCount: 0, streamState: 'live' }),
        state({ needsYouCount: 2, streamState: 'offline' }),
      ),
    ).toBe('Live updates disconnected');
  });

  it('never announces while frozen (IS-14)', () => {
    expect(
      announcementFor(
        state({ needsYouCount: 0, streamState: 'live' }),
        state({ needsYouCount: 2, streamState: 'offline' }),
        true,
      ),
    ).toBe('');
  });
});

describe('owner_action_required kind on the board (AC-7)', () => {
  it('labels the new kind, maps it to the action glyph and renders a status line', () => {
    const item = inboxItem('i-action', 'prj_pay', 'owner_action_required', {
      title: 'MR #11 等待你审查合并',
      summary: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
      url: 'https://github.com/owner/repo/pull/11',
    });
    expect(kindLabels.owner_action_required).toBe('Action needed');
    expect(bucketGlyph('needs_you', 'owner_action_required')).toBe('action');
    const rowProject = project('prj_pay', 'payroll-sync', 'running');
    const row = buildRow(rowProject, [item], true);
    expect(row.bucket).toBe('needs_you');
    expect(row.dominantKind).toBe('owner_action_required');
    expect(statusLineText(row, true)).toBe(
      'Needs you · Action needed · Planner · R1',
    );
    expect(waitingTitle(row)).toBe('1 waiting for you: Action needed');
  });
});

describe('relativeTime 24h boundary', () => {
  it('falls back from a relative string to the absolute time once hours rounds up to 24 (≈23.5h)', () => {
    const startedAt = '2027-01-01T06:00:00.000Z';
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2027-01-01T08:00:00.000Z'));
      expect(relativeTime(startedAt)).toBe('2h ago');

      vi.setSystemTime(new Date('2027-01-02T05:00:00.000Z'));
      expect(relativeTime(startedAt)).toBe('23h ago');

      // 23.5h: hours = Math.round(1410 / 60) = 24 → falls back to the absolute time.
      vi.setSystemTime(new Date('2027-01-02T05:30:00.000Z'));
      expect(relativeTime(startedAt)).toBe(formatDateTime(startedAt));
    } finally {
      vi.useRealTimers();
    }
  });
});
