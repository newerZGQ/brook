import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentState } from '@brook/contracts';
import { AgentStatusBadge, GateBadge } from '../src/components';
import { eventLabel } from '../src/pages/ProjectPage';

const gate = (overrides: Partial<NonNullable<AgentState['gate']>> = {}) => ({
  role: null,
  peer_agent_id: null,
  returns: 0,
  max_returns: 3,
  blocked_reason: null,
  ...overrides,
});

describe('coordinator gate badges (FR-7 / AC-7.1, AC-7.2, AC-7.5)', () => {
  it('renders three distinct classes and text labels with icons', () => {
    const awaiting = renderToStaticMarkup(
      <GateBadge
        agent={{ status: 'running', phase: 'awaiting_gate', gate: gate() }}
      />,
    );
    const requester = renderToStaticMarkup(
      <GateBadge
        agent={{
          status: 'not_run',
          phase: null,
          gate: gate({ role: 'requester', peer_agent_id: 'code-implementer' }),
        }}
      />,
    );
    const target = renderToStaticMarkup(
      <GateBadge
        agent={{
          status: 'running',
          phase: 'ai_drafting',
          gate: gate({ role: 'target', peer_agent_id: 'code-reviewer', returns: 1 }),
        }}
      />,
    );

    expect(awaiting).toContain('gate-badge awaiting');
    expect(requester).toContain('gate-badge requester');
    expect(target).toContain('gate-badge target');
    const renderedClasses = [awaiting, requester, target].map(
      (html) => html.match(/class="(gate-badge [a-z]+)/)?.[1] ?? '',
    );
    expect(renderedClasses).toEqual([
      'gate-badge awaiting',
      'gate-badge requester',
      'gate-badge target',
    ]);
    expect(new Set(renderedClasses).size).toBe(3);

    expect(awaiting).toContain('Awaiting coordinator');
    expect(awaiting).toContain('◌');
    expect(requester).toContain('Requested upstream change');
    expect(requester).toContain('waiting for code-implementer');
    expect(requester).toContain('↩');
    expect(target).toContain('Returned to re-run · 1 / 3');
    expect(target).toContain('⟲');
  });

  it('marks a blocked gate with text and an icon, not color alone', () => {
    const blocked = renderToStaticMarkup(
      <GateBadge
        agent={{
          status: 'running',
          phase: 'awaiting_gate',
          gate: gate({ blocked_reason: 'max_returns_reached' }),
        }}
      />,
    );
    expect(blocked).toContain('gate-badge awaiting blocked');
    expect(blocked).toContain('waiting for owner (max_returns_reached)');
    expect(blocked).toContain('!');
  });

  it('keeps the three gate colors distinct from each other and from the five status colors', () => {
    const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
    const color = (selector: string) => {
      const match = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\s*\\{[^}]*border-color:\\s*(#[0-9a-fA-F]{6})`));
      return match?.[1];
    };
    const gateColors = [
      color('.flow-agent.flow-gate-awaiting'),
      color('.flow-agent.flow-gate-requester'),
      color('.flow-agent.flow-gate-target'),
    ];
    expect(gateColors.every(Boolean)).toBe(true);
    expect(new Set(gateColors).size).toBe(3);
    for (const statusColor of ['#cbd5e1', '#60a5fa', '#f59e0b', '#34d399', '#f87171']) {
      expect(gateColors).not.toContain(statusColor);
    }
  });

  it('shows the gate badge next to the status badge in lists', () => {
    const html = renderToStaticMarkup(
      <AgentStatusBadge
        agent={{
          status: 'running',
          round: 2,
          phase: 'awaiting_gate',
          gate: gate(),
        }}
      />,
    );
    expect(html).toContain('status-running');
    expect(html).toContain('Awaiting coordinator');
  });
});

describe('coordinator gate event labels (FR-7 / AC-7.3)', () => {
  const titles = new Map([
    ['code-reviewer', 'Code Reviewer'],
    ['code-implementer', 'Code Implementer'],
  ]);
  const segments = new Map<string, string>();

  it('labels the four gate events readably', () => {
    expect(
      eventLabel(
        { type: 'agent.gate.requested', agentId: 'code-reviewer', data: {} },
        titles,
        segments,
      ),
    ).toBe('Gate consultation requested · Code Reviewer');
    expect(
      eventLabel(
        {
          type: 'agent.gate.returned',
          agentId: 'code-reviewer',
          data: { target: 'code-implementer', returns: 1, max_returns: 3 },
        },
        titles,
        segments,
      ),
    ).toBe('Returned upstream · Code Reviewer → Code Implementer · 1/3');
    expect(
      eventLabel(
        {
          type: 'agent.gate.proceeded',
          agentId: 'code-reviewer',
          data: { by: 'coordinator' },
        },
        titles,
        segments,
      ),
    ).toBe('Gate released · Code Reviewer (coordinator)');
    expect(
      eventLabel(
        {
          type: 'agent.gate.blocked',
          agentId: 'code-reviewer',
          data: { blocked_reason: 'max_returns_reached' },
        },
        titles,
        segments,
      ),
    ).toBe('Gate blocked · Code Reviewer · max_returns_reached');
  });
});
