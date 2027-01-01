import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProjectPage } from '../src/pages/ProjectPage';
import type { ProjectResponse } from '../src/types';

// The project page embeds the react flow canvas; the layout under test lives in
// the Agents card, so the canvas is replaced by a stub.
vi.mock('reactflow', () => ({
  default: ({ children }: { children?: unknown }) => <div data-testid="flow-stub">{children as never}</div>,
  Background: () => null,
  Controls: () => null,
  Handle: () => null,
  MarkerType: { ArrowClosed: 'arrowclosed' },
  Position: { Top: 'top', Bottom: 'bottom' },
}));

const PROJECT_ID = 'prj_mobile_layout';
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);
// Only the plain mobile block, not combined queries such as
// `@media (max-width: 760px), (pointer: coarse)`.
const MOBILE_MEDIA_PATTERN = /@media \(max-width: 760px\)\s*\{/g;

function makeProject(): ProjectResponse {
  const state = (id: string, overrides: Record<string, unknown> = {}) => ({
    schema: 'agent-state/v1',
    agent_id: id,
    status: 'not_run',
    round: 0,
    phase: null,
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
    updated_at: '2027-01-01T08:00:00.000Z',
    ...overrides,
  });
  return {
    project: {
      id: PROJECT_ID,
      name: 'Mobile Payments PRD',
      path: '/data/projects/prj_mobile_layout',
      owner: { id: 'owner', display_name: 'Owner' },
      status: 'running',
      source: {
        segments: [
          {
            key: 'main',
            workflow: { id: 'wf_main', name: 'Requirements Development', revision: 1 },
          },
        ],
      },
      createdAt: '2027-01-01T08:00:00.000Z',
      startedAt: '2027-01-01T08:01:00.000Z',
      pausedAt: null,
      revision: 1,
      corrupt: false,
    },
    workflow: {
      schema: 'workflow/v1',
      name: 'Requirements Development',
      agents: [
        {
          id: 'requirement-intake',
          title: 'Requirement Intake',
          pass_method: 'owner_submit',
          worker: 'local',
          inputs: [],
          outputs: [],
        },
        {
          id: 'prd-review',
          title: 'PRD Review',
          pass_method: 'review',
          worker: 'local',
          inputs: [],
          outputs: [],
        },
        {
          id: 'technical-review',
          title: 'Technical Review',
          pass_method: 'ai_ready',
          worker: 'local',
          inputs: [],
          outputs: [],
        },
      ],
      edges: [],
      coordinators: [],
    },
    agents: {
      'requirement-intake': state('requirement-intake', { status: 'passed', round: 1 }),
      'prd-review': state('prd-review', {
        status: 'running',
        round: 2,
        phase: 'awaiting_gate',
        gate: {
          role: 'requester',
          peer_agent_id: 'technical-review',
          returns: 1,
          max_returns: 3,
          blocked_reason: null,
        },
      }),
      'technical-review': state('technical-review'),
    },
    loops: [],
    comments: {},
    questions: {},
    inbox: { generated_at: '2027-01-01T08:00:00.000Z', items: [] },
    status: 'running',
    corrupt: false,
  } as unknown as ProjectResponse;
}

function renderProjectPage(): string {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(['project', PROJECT_ID], makeProject());
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <StaticRouter location={`/projects/${PROJECT_ID}`}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectPage />} />
        </Routes>
      </StaticRouter>
    </QueryClientProvider>,
  );
}

/** 从样式表里取出所有纯 `@media (max-width: 760px)` 块的位置与块体（花括号配对，支持嵌套）。 */
function mobileMediaRanges(): Array<{ start: number; end: number; body: string }> {
  const ranges: Array<{ start: number; end: number; body: string }> = [];
  const pattern = new RegExp(MOBILE_MEDIA_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css)) !== null) {
    const open = css.indexOf('{', match.index);
    let depth = 0;
    for (let cursor = open; cursor < css.length; cursor += 1) {
      if (css[cursor] === '{') depth += 1;
      else if (css[cursor] === '}') {
        depth -= 1;
        if (depth === 0) {
          ranges.push({
            start: match.index,
            end: cursor + 1,
            body: css.slice(open + 1, cursor),
          });
          pattern.lastIndex = cursor + 1;
          break;
        }
      }
    }
  }
  return ranges;
}

/** 从样式表里取出所有纯 `@media (max-width: 760px)` 的块体。 */
function mobileMediaBlocks(): string[] {
  return mobileMediaRanges().map((range) => range.body);
}

/** 去掉所有纯 `@media (max-width: 760px)` 块后剩下的样式（桌面基础规则与其他媒体查询）。 */
function outsideMobileMedia(): string {
  let rest = '';
  let cursor = 0;
  for (const range of mobileMediaRanges()) {
    rest += css.slice(cursor, range.start);
    cursor = range.end;
  }
  return rest + css.slice(cursor);
}

/** 取出某段样式里、选择器列表包含 `selector` 的规则声明。 */
function declarationsFor(source: string, selector: string): string[] {
  const bodies: string[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const selectors = match[1].split(',').map((part) => part.trim().replace(/\s+/g, ' '));
    if (selectors.includes(selector)) bodies.push(match[2]);
  }
  return bodies;
}

describe('项目详情页 Agent 列表：手机端多行布局（F-1 / AC-1..AC-3）', () => {
  it('桌面端保持 Agent 名字与状态左右并排', () => {
    expect(css).toMatch(
      /\.agent-list-row \{[^}]*display: flex;[^}]*justify-content: space-between;/,
    );
  });

  it('手机端把 Agent 行改成纵向多行布局，名字块占满整行后状态另起一行', () => {
    const rows = mobileMediaBlocks().flatMap((block) =>
      declarationsFor(block, '.agent-list-row'),
    );
    expect(rows.length).toBeGreaterThan(0);
    const stacked = rows.filter((body) => /flex-direction:\s*column/.test(body));
    expect(stacked).toHaveLength(1);
    expect(stacked[0]).toMatch(/align-items:\s*stretch/);
    expect(stacked[0]).toMatch(/gap:\s*6px/);
    // 行内不再用 space-between 把状态顶到右侧。
    expect(stacked[0]).not.toMatch(/justify-content/);
  });

  it('手机端状态徽标与 Gate 徽标靠左换行，且不超出屏幕宽度', () => {
    const blocks = mobileMediaBlocks();
    const badge = blocks.flatMap((block) => declarationsFor(block, '.agent-list-row > .badge'));
    const gateBadge = blocks.flatMap((block) =>
      declarationsFor(block, '.agent-list-row > .gate-badge'),
    );
    expect(badge.length).toBeGreaterThan(0);
    expect(gateBadge.length).toBeGreaterThan(0);
    for (const body of [...badge, ...gateBadge]) {
      expect(body).toMatch(/align-self:\s*flex-start/);
      expect(body).toMatch(/max-width:\s*100%/);
      expect(body).toMatch(/white-space:\s*normal/);
    }
  });

  it('渲染出的 Agent 行先放名字块、再放状态徽标（纵向布局下即为上下两行）', () => {
    const html = renderProjectPage();
    const cardStart = html.indexOf('<h2>Agents</h2>');
    expect(cardStart).toBeGreaterThan(-1);
    const rows = html.slice(cardStart).split('class="agent-list-row"').slice(1);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const main = row.indexOf('class="agent-list-main"');
      const badge = row.indexOf('class="badge status-');
      expect(main).toBeGreaterThan(-1);
      expect(badge).toBeGreaterThan(main);
    }
    // 等待协调者放行的 Agent 同时带 Gate 徽标，两者都在名字块之后。
    const gatedRow = rows[1];
    expect(gatedRow).toContain('gate-badge');
    expect(gatedRow.indexOf('gate-badge')).toBeGreaterThan(
      gatedRow.indexOf('class="agent-list-main"'),
    );
  });
});

describe('项目详情页 Agent 列表：多行布局只在手机端生效且不影响其他列表（F-2 / AC-4）', () => {
  it('桌面基础 .agent-list-row 规则不含 flex-direction，760px 块之外的 .agent-list-row 规则都不含 flex-direction: column', () => {
    const outside = outsideMobileMedia();
    const outsideRows = declarationsFor(outside, '.agent-list-row');
    // 块外唯一的 .agent-list-row 规则就是桌面基础规则。
    expect(outsideRows).toHaveLength(1);
    expect(outsideRows[0]).toMatch(/display:\s*flex/);
    expect(outsideRows[0]).toMatch(/justify-content:\s*space-between/);
    expect(outsideRows[0]).not.toMatch(/flex-direction/);
    for (const body of outsideRows) {
      expect(body).not.toMatch(/flex-direction:\s*column/);
    }
    // 去掉 760px 块后桌面基础规则仍在（确保 outsideMobileMedia() 没有把整份样式删空）。
    expect(outside).toMatch(/\.agent-list-row\s*\{[^}]*display:\s*flex/);
  });

  it('760px 块内 .loop-row 与 .loop-row > .button 的手机端规则保持不变', () => {
    const blocks = mobileMediaBlocks();
    const loopRows = blocks.flatMap((block) => declarationsFor(block, '.loop-row'));
    const loopButtons = blocks.flatMap((block) =>
      declarationsFor(block, '.loop-row > .button'),
    );
    expect(loopRows.some((body) => /align-items:\s*flex-start/.test(body))).toBe(true);
    expect(loopButtons.some((body) => /flex-shrink:\s*0/.test(body))).toBe(true);
    // 拆分共享选择器后，.loop-row 不会被 .agent-list-row 的手机端多行规则带到。
    expect(loopRows.some((body) => /flex-direction/.test(body))).toBe(false);
  });
});
