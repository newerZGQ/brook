/**
 * Fixture factories for the /board e2e suite.
 *
 * `ProjectSummary` and `InboxItem` shapes mirror apps/web/src/types.ts and
 * packages/contracts/src/project.ts. Every required field is filled so the
 * board never has to work around holes the API cannot actually produce.
 */

export type BoardProjectStatus = 'not_run' | 'running' | 'paused' | 'passed' | 'failed';

export interface BoardAgentSummary {
  id: string;
  title: string;
  status: BoardProjectStatus;
  round: number;
  phase: string | null;
}

export interface BoardProject {
  id: string;
  name: string;
  path: string;
  owner: { id: string; display_name: string };
  status: BoardProjectStatus;
  source: {
    blueprint?: { id: string; name: string };
    segments: Array<{ key: string; workflow: { id: string; name: string; revision: number } }>;
  };
  createdAt: string;
  startedAt: string | null;
  pausedAt: string | null;
  revision: number;
  corrupt: boolean;
  agents: BoardAgentSummary[];
  runningAgents: BoardAgentSummary[];
  failedAgents: BoardAgentSummary[];
}

export interface BoardInboxItem {
  id: string;
  projectId: string;
  projectName: string;
  agentId: string;
  agentTitle: string;
  kind: 'review_due' | 'agent_question' | 'draft_ready' | 'agent_failed' | 'gate_blocked';
  round: number;
  createdAt: string;
}

export function makeAgent(
  id: string,
  overrides: Partial<BoardAgentSummary> = {},
): BoardAgentSummary {
  return {
    id,
    title: `Agent ${id}`,
    status: 'not_run',
    round: 1,
    phase: null,
    ...overrides,
  };
}

export function makeProject(overrides: Partial<BoardProject> = {}): BoardProject {
  const id = overrides.id ?? 'prj_1';
  return {
    id,
    name: `Project ${id}`,
    path: `/data/projects/${id}`,
    owner: { id: 'owner', display_name: 'Owner' },
    status: 'not_run',
    source: {
      segments: [{ key: 'main', workflow: { id: 'wf_main', name: 'Delivery', revision: 1 } }],
    },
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

export function makeInboxItem(overrides: Partial<BoardInboxItem> = {}): BoardInboxItem {
  return {
    id: 'inb_1',
    projectId: 'prj_1',
    projectName: 'Project prj_1',
    agentId: 'a1',
    agentTitle: 'Planner',
    kind: 'agent_question',
    round: 1,
    createdAt: '2027-01-01T08:30:00.000Z',
    ...overrides,
  };
}

/**
 * Seven projects across the five buckets plus two inbox items:
 *   Needs you = 2  (p1 running + 2 pending items, p6 failed with no pending)
 *   Running   = 2  (p2, p7)
 *   Paused    = 1  (p3)
 *   Not started = 1 (p4)
 *   Passed    = 1  (p5)
 * -> tiles read 2 / 2 / 1 / 1 / 1 and sum to 7. Names contain two `pay` hits.
 */
export function boardFixture(): { projects: BoardProject[]; items: BoardInboxItem[] } {
  const planner = makeAgent('a1', { status: 'running', title: 'Planner', round: 2, phase: 'ai_drafting' });
  const projects: BoardProject[] = [
    makeProject({
      id: 'prj_payroll',
      name: 'payroll-sync',
      status: 'running',
      startedAt: '2027-01-01T08:10:00.000Z',
      agents: [makeAgent('a1', { status: 'passed' }), planner],
      runningAgents: [planner],
    }),
    makeProject({
      id: 'prj_payments',
      name: 'payments-api',
      status: 'running',
      startedAt: '2027-01-01T08:20:00.000Z',
      runningAgents: [makeAgent('a2', { status: 'running', title: 'Coder', round: 1, phase: 'ai_drafting' })],
    }),
    makeProject({
      id: 'prj_paused',
      name: 'paused-batch',
      status: 'paused',
      startedAt: '2027-01-01T07:00:00.000Z',
      pausedAt: '2027-01-01T09:00:00.000Z',
    }),
    makeProject({ id: 'prj_notstarted', name: 'not-started', status: 'not_run' }),
    makeProject({
      id: 'prj_passed',
      name: 'passed-etl',
      status: 'passed',
      startedAt: '2027-01-01T06:00:00.000Z',
      agents: [makeAgent('a3', { status: 'passed' })],
    }),
    makeProject({
      id: 'prj_failed',
      name: 'failed-build',
      status: 'failed',
      startedAt: '2027-01-01T06:30:00.000Z',
      failedAgents: [makeAgent('a4', { status: 'failed', title: 'Builder' })],
    }),
    makeProject({
      id: 'prj_worker',
      name: 'api-worker',
      status: 'running',
      startedAt: '2027-01-01T08:40:00.000Z',
      runningAgents: [makeAgent('a5', { status: 'running', title: 'Worker', round: 3, phase: 'awaiting_review' })],
    }),
  ];
  const items: BoardInboxItem[] = [
    makeInboxItem({
      id: 'inb_1',
      projectId: 'prj_payroll',
      projectName: 'payroll-sync',
      agentTitle: 'Planner',
      kind: 'agent_question',
      round: 2,
    }),
    makeInboxItem({
      id: 'inb_2',
      projectId: 'prj_payroll',
      projectName: 'payroll-sync',
      agentTitle: 'Reviewer',
      kind: 'gate_blocked',
      round: 1,
    }),
  ];
  return { projects, items };
}

export function inboxPayload(items: BoardInboxItem[]) {
  return { schema: 'inbox/v1', generated_at: new Date().toISOString(), items };
}
