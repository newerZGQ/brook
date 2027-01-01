import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentPage } from '../src/pages/AgentPage';
import type { AgentDetail, IoAvailability, ProjectResponse } from '../src/types';

const PROJECT_ID = 'prj_layout';
const AGENT_ID = 'prd-review';

function makeDefinition(
  overrides: Partial<AgentDetail['definition']> = {},
): AgentDetail['definition'] {
  return {
    id: AGENT_ID,
    title: 'PRD Review',
    pass_method: 'review',
    inputs: [],
    outputs: [],
    worker: 'local',
    ...overrides,
  } as AgentDetail['definition'];
}

function input(overrides: Partial<IoAvailability> = {}): IoAvailability {
  return {
    path: 'artifacts/prd.md',
    required: true,
    kind: 'file',
    description: 'PRD draft to review',
    exists: true,
    nonEmpty: true,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<AgentDetail> = {}): AgentDetail {
  const definition = overrides.definition ?? makeDefinition();
  return {
    projectId: PROJECT_ID,
    agentId: AGENT_ID,
    definition,
    state: {
      schema: 'agent-state/v1',
      agent_id: AGENT_ID,
      status: 'running',
      round: 1,
      phase: 'awaiting_review',
      revision: 1,
      waiting_reason: null,
      failure_reason: null,
      ai: { attempt: 0, completed_round: 0, active_attempt_id: null },
      coordinator: {
        calls: 0,
        tokens: 0,
        active_attempt_id: null,
        last_decision: null,
        last_error: null,
      },
      retry_note: null,
      updated_at: '2026-12-31T07:15:00.000Z',
    },
    inputs: [input()],
    comments: [],
    questions: [],
    availableActions: ['approve', 'reject'],
    recordFile: { path: `records/${AGENT_ID}.md`, exists: false },
    ai: {
      configured: false,
      workerKind: 'none',
      profileId: null,
      agentId: null,
      model: null,
      askUserLevel: 'off',
      questionLimit: 0,
      questionsUsedThisRound: 0,
      attempt: 0,
      completedRound: 0,
      activeAttemptId: null,
    },
    attempts: [],
    coordinatorAttempts: [],
    coordinator: null,
    retryNote: null,
    ...overrides,
  };
}

function makeProject(): ProjectResponse {
  return {
    project: { id: PROJECT_ID, name: 'Layout Demo' },
    workflow: {
      schema: 'workflow/v1',
      name: 'Requirements Development',
      agents: [
        { id: AGENT_ID, title: 'PRD Review' },
        { id: 'prd-draft', title: 'PRD Draft' },
      ],
      edges: [],
      coordinators: [],
    },
    agents: {},
    loops: [],
    comments: {},
    questions: {},
    inbox: { generated_at: '2026-12-31T07:15:00.000Z', items: [] },
    status: 'running',
    corrupt: false,
  } as unknown as ProjectResponse;
}

function renderAgentPage(detail: AgentDetail, project = makeProject()): string {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(['agent', PROJECT_ID, detail.agentId], detail);
  queryClient.setQueryData(['project', PROJECT_ID], project);
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <StaticRouter location={`/projects/${PROJECT_ID}/agents/${detail.agentId}`}>
        <Routes>
          <Route path="/projects/:projectId/agents/:agentId" element={<AgentPage />} />
        </Routes>
      </StaticRouter>
    </QueryClientProvider>,
  );
}

function section(html: string, startMarker: string, endMarker?: string): string {
  const start = html.indexOf(startMarker);
  expect(start).toBeGreaterThan(-1);
  const end = endMarker ? html.indexOf(endMarker, start) : -1;
  return html.slice(start, end > start ? end : undefined);
}

describe('AgentPage layout (F-1 / AC-1)', () => {
  it('renders a wide main column and a narrow side column with the expected cards', () => {
    const html = renderAgentPage(makeDetail());
    expect(html).toContain('class="agent-detail-layout"');

    const main = section(html, 'class="agent-detail-main"', 'class="agent-detail-side"');
    const side = section(html, 'class="agent-detail-side"');

    expect(main).toContain('<h2>Owner actions</h2>');
    expect(main).toContain('<h2>Automation</h2>');
    expect(main).toContain('<h2>Inputs &amp; outputs</h2>');
    expect(main).toContain('<h2>Comments</h2>');
    expect(main).not.toContain('<h2>State</h2>');
    expect(main).not.toContain('<h2>Review record</h2>');

    expect(side).toContain('<h2>State</h2>');
    expect(side).toContain('<h2>Review record</h2>');
    expect(side).not.toContain('<h2>Automation</h2>');
  });

  it('keeps the legacy conversation .agent-layout rule out of the stylesheet', () => {
    const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/\.agent-layout\b/);
    expect(css).toMatch(
      /\.agent-detail-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+340px/,
    );
  });
});

describe('AgentPage execution summary (F-2 / AC-2)', () => {
  it('shows round, phase, updated time and automation kind above the columns', () => {
    const detail = makeDetail({
      definition: makeDefinition({
        pass_method: 'ai_ready',
        ai: {
          agent: 'fake',
          prompt: 'Draft the PRD',
          timeout_seconds: 1800,
          skills: [],
          mcp: [],
        },
      }),
      state: {
        ...makeDetail().state,
        status: 'running',
        phase: 'ai_drafting',
        round: 2,
      },
      availableActions: [],
    });
    const html = renderAgentPage(detail);
    const stats = section(html, 'class="agent-stats"', 'class="agent-detail-layout"');
    expect(stats).toContain('Round');
    expect(stats).toContain('Phase');
    expect(stats).toContain('Updated');
    expect(stats).toContain('Automation');
    expect(stats).toContain('>2<');
    expect(stats).toContain('AI drafting');
    expect(stats).toContain('AI automation');
  });
});

describe('AgentPage owner actions (F-3 / AC-3)', () => {
  it('hides the owner actions card when the agent has nothing to act on', () => {
    const detail = makeDetail({
      definition: makeDefinition({ pass_method: 'ai_ready' }),
      state: {
        ...makeDetail().state,
        status: 'not_run',
        round: 0,
        phase: null,
      },
      availableActions: [],
    });
    const html = renderAgentPage(detail);
    expect(html).not.toContain('<h2>Owner actions</h2>');
    expect(html).not.toContain('No action is available');
  });

  it('puts the review form first in the main column when awaiting review', () => {
    const detail = makeDetail({
      inputs: [input({ exists: false, nonEmpty: false })],
      availableActions: ['reject'],
    });
    const html = renderAgentPage(detail);
    const main = section(html, 'class="agent-detail-main"', 'class="agent-detail-side"');
    expect(main.indexOf('<h2>Owner actions</h2>')).toBeLessThan(
      main.indexOf('<h2>Automation</h2>'),
    );
    expect(main).toContain('Review comment');
    expect(main).toContain('Approve becomes available after the required inputs exist.');
    expect(main).toMatch(/<button[^>]*disabled=""[^>]*>Approve<\/button>/);
    expect(main).toContain('>Reject</button>');
  });

  it('shows Submit for a running owner-submit agent and Retry for a passed agent', () => {
    const ownerSubmit = makeDetail({
      definition: makeDefinition({ pass_method: 'owner_submit' }),
      state: {
        ...makeDetail().state,
        status: 'running',
        phase: 'human_work',
      },
      availableActions: ['submit'],
    });
    const submitHtml = renderAgentPage(ownerSubmit);
    expect(submitHtml).toContain('<h2>Owner actions</h2>');
    expect(submitHtml).toContain('>Submit</button>');

    const passed = makeDetail({
      state: {
        ...makeDetail().state,
        status: 'passed',
        phase: null,
      },
      availableActions: ['retry'],
    });
    const retryHtml = renderAgentPage(passed);
    expect(retryHtml).toContain('Retry from this agent…');
  });

  it('hides Submit once an owner-submit agent has already passed', () => {
    const detail = makeDetail({
      definition: makeDefinition({ pass_method: 'owner_submit' }),
      state: { ...makeDetail().state, status: 'passed', phase: null },
      availableActions: ['retry'],
    });
    const html = renderAgentPage(detail);
    expect(html).toContain('<h2>Owner actions</h2>');
    expect(html).not.toContain('>Submit</button>');
    expect(html).toContain('Retry from this agent…');
  });
});

describe('AgentPage inputs & outputs (F-4 / AC-4)', () => {
  it('summarises missing required inputs and marks row statuses', () => {
    const detail = makeDetail({
      inputs: [
        input({ path: 'artifacts/requirement-brief.md', exists: false, nonEmpty: false }),
        input({
          path: 'inputs/',
          required: false,
          kind: 'directory',
          description: 'Additional context files',
          exists: true,
          nonEmpty: true,
        }),
      ],
    });
    const html = renderAgentPage(detail);
    expect(html).toContain('1 required input missing or empty');
    expect(html).toContain('pill bad">Missing');
    expect(html).toContain('pill good">Directory (non-empty)');
    expect(html).toContain('data-label="Path"');
    expect(html).toContain('data-label="Required"');
    expect(html).toContain('data-label="Status"');
  });

  it('reports when every required input is ready and lists declared outputs', () => {
    const html = renderAgentPage(
      makeDetail({
        definition: makeDefinition({
          outputs: [{ path: 'artifacts/prd.md', description: 'PRD draft' }],
        }),
      }),
    );
    expect(html).toContain('All required inputs ready');
    expect(html).toContain('Declared outputs');
    expect(html).toContain('artifacts/prd.md');
  });

  it('counts only required inputs that are not ready and renders string parameters', () => {
    const detail = makeDetail({
      definition: makeDefinition({
        string_params: {
          path: 'inputs/params.json',
          entries: [
            {
              name: 'brand_name',
              value: 'Acme',
              description: 'Brand used in the PRD',
              required: true,
            },
          ],
        },
      }),
      inputs: [
        input({ path: 'artifacts/a.md', exists: false, nonEmpty: false }),
        input({ path: 'artifacts/b.md', exists: false, nonEmpty: false }),
        input({
          path: 'inputs/',
          required: false,
          kind: 'directory',
          exists: false,
          nonEmpty: false,
        }),
      ],
    });
    const html = renderAgentPage(detail);
    expect(html).toContain('2 required inputs missing or empty');
    expect(html).toContain('<h3>String parameters</h3>');
    expect(html).toContain('inputs/params.json');
    expect(html).toContain('<code>brand_name</code>');
    expect(html).toContain('Brand used in the PRD');
  });
});

describe('AgentPage attempts and coordinator (F-5 / F-6)', () => {
  it('renders recorded attempts inside the automation card', () => {
    const detail = makeDetail({
      definition: makeDefinition({
        pass_method: 'ai_ready',
        ai: { agent: 'fake', prompt: 'Draft the PRD', skills: [], mcp: [] },
      }),
      state: { ...makeDetail().state, status: 'passed', phase: null },
      attempts: [
        {
          attemptId: 'att_1',
          attempt: 1,
          round: 1,
          status: 'succeeded',
          runtimeId: 'fake',
          startedAt: '2026-12-31T07:14:00.000Z',
          summary: 'Fake draft for prd-draft round 1',
        },
        {
          attemptId: 'att_2',
          attempt: 2,
          round: 2,
          status: 'failed',
          runtimeId: 'fake',
          startedAt: '2026-12-31T07:16:00.000Z',
          failureCode: 'agent_failed',
          failureMessage: 'boom',
        },
      ],
      availableActions: ['retry'],
    });
    const html = renderAgentPage(detail);
    const main = section(html, 'class="agent-detail-main"', 'class="agent-detail-side"');
    expect(main).toContain('<h3>Attempts</h3>');
    expect(main).toContain('pill good">Succeeded');
    expect(main).toContain('pill bad">Failed');
    expect(main).toContain('Fake draft for prd-draft round 1');
    expect(main).toContain('Agent failed: boom');
  });

  it('keeps the coordinator card in the side column with its decision and action', () => {
    const detail = makeDetail({
      state: {
        ...makeDetail().state,
        status: 'failed',
        phase: null,
        failure_reason: 'agent_failed',
      },
      availableActions: ['retry', 'trigger-coordinator'],
      coordinator: {
        available: true,
        calls: 1,
        maxCalls: 3,
        tokens: 120,
        maxTokens: 1000,
        active: false,
        locked: false,
        lastDecision: {
          action: 'retry',
          target_agent_id: 'prd-draft',
          reason: 'Retry the draft with the new notes',
          at: '2026-12-31T07:16:00.000Z',
        },
        lastError: null,
      },
    });
    const html = renderAgentPage(detail);
    const side = section(html, 'class="agent-detail-side"');
    expect(side).toContain('<h2>Coordinator</h2>');
    expect(side).toContain('1 / 3');
    expect(side).toContain('120 / 1000');
    expect(side).toContain('Retry PRD Draft');
    expect(side).toContain('Ask coordinator');
  });

  it('omits the coordinator card when the workflow has no coordinator', () => {
    const html = renderAgentPage(makeDetail());
    expect(html).not.toContain('<h2>Coordinator</h2>');
  });
});

describe('AgentPage coordinator gate card (F-4 / AC-5 / CR-1)', () => {
  function gateDetail(
    gate: Partial<NonNullable<AgentDetail['gate']>>,
    snapshot: AgentDetail['state']['gate'],
  ): AgentDetail {
    return makeDetail({
      definition: makeDefinition({ pass_method: 'ai_ready' }),
      state: {
        ...makeDetail().state,
        status: 'running',
        phase: 'awaiting_gate',
        gate: snapshot,
      },
      gate: {
        enabled: true,
        returns: 0,
        maxReturns: 1,
        snapshotReturns: 1,
        snapshotMaxReturns: 1,
        consultations: 1,
        role: 'target',
        peerAgentId: 'code-reviewer',
        blockedReason: null,
        ...gate,
      },
    });
  }

  it('shows a returned target the snapshot of the return that sent it back', () => {
    const html = renderAgentPage(
      gateDetail(
        { returns: 0, maxReturns: 1, snapshotReturns: 1, snapshotMaxReturns: 1 },
        {
          role: 'target',
          peer_agent_id: 'code-reviewer',
          returns: 1,
          max_returns: 1,
          blocked_reason: null,
        },
      ),
    );
    const card = section(html, 'Coordinator gate', 'Blocked reason');
    expect(card).toContain('Returned to re-run · 1 / 1');
    expect(card).not.toContain('Returned to re-run · 0 / 1');
    // The card header names the agent's own (trigger-side) quota explicitly.
    expect(card).toContain('Triggered returns 0 / 1');
  });

  it('keeps showing a triggering agent its own used count and limit', () => {
    const html = renderAgentPage(
      gateDetail(
        {
          returns: 1,
          maxReturns: 2,
          snapshotReturns: 1,
          snapshotMaxReturns: 1,
          role: 'requester',
          peerAgentId: 'prd-draft',
        },
        {
          role: 'requester',
          peer_agent_id: 'prd-draft',
          returns: 1,
          max_returns: 1,
          blocked_reason: null,
        },
      ),
    );
    const card = section(html, 'Coordinator gate', 'Blocked reason');
    expect(card).toContain('Requested upstream change · waiting for PRD Draft');
    expect(card).toContain('Triggered returns 1 / 2');
    expect(card).not.toContain('Returned to re-run');
  });

  it('falls back to the trigger quota when no gate snapshot is available', () => {
    const html = renderAgentPage(
      gateDetail(
        {
          returns: 1,
          maxReturns: 2,
          snapshotReturns: null,
          snapshotMaxReturns: null,
        },
        null,
      ),
    );
    const card = section(html, 'Coordinator gate', 'Blocked reason');
    expect(card).toContain('Returned to re-run · 1 / 2');
  });
});
