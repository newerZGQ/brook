import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentState } from '@brook/contracts';
import { GateBadge } from '../src/components';

const gate = (overrides: Partial<NonNullable<AgentState['gate']>> = {}) => ({
  role: null,
  peer_agent_id: null,
  returns: 0,
  max_returns: 3,
  blocked_reason: null,
  ...overrides,
});

describe('GateBadge accessible announcements', () => {
  it('announces a blocked gate with role="status" and aria-live="polite"', () => {
    const html = renderToStaticMarkup(
      <GateBadge
        agent={{
          status: 'running',
          phase: 'awaiting_gate',
          gate: gate({ blocked_reason: 'max_returns_reached' }),
        }}
      />,
    );

    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    // The live region is the badge container, keeping its class, icon and text.
    expect(html).toMatch(
      /^<span class="gate-badge awaiting blocked" title="[^"]*" role="status" aria-live="polite">/,
    );
    expect(html).toContain('waiting for owner (max_returns_reached)');
    expect(html).toContain('<span aria-hidden="true">!</span>');
  });

  it('announces a blocked gate in requester and target roles too', () => {
    const requester = renderToStaticMarkup(
      <GateBadge
        agent={{
          status: 'not_run',
          phase: null,
          gate: gate({
            role: 'requester',
            peer_agent_id: 'code-implementer',
            blocked_reason: 'max_returns_reached',
          }),
        }}
      />,
    );
    const target = renderToStaticMarkup(
      <GateBadge
        agent={{
          status: 'running',
          phase: 'ai_drafting',
          gate: gate({ role: 'target', returns: 3, blocked_reason: 'owner_cancelled' }),
        }}
      />,
    );

    for (const html of [requester, target]) {
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain(' blocked"');
    }
  });

  it('keeps unblocked badges silent: no role="status" and no aria-live', () => {
    const awaiting = renderToStaticMarkup(
      <GateBadge agent={{ status: 'running', phase: 'awaiting_gate', gate: gate() }} />,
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
          gate: gate({ role: 'target', returns: 1 }),
        }}
      />,
    );

    for (const html of [awaiting, requester, target]) {
      expect(html).not.toContain('role="status"');
      expect(html).not.toContain('aria-live');
      expect(html).not.toContain(' blocked"');
    }
    expect(awaiting).toContain('gate-badge awaiting');
    expect(requester).toContain('gate-badge requester');
    expect(target).toContain('gate-badge target');
  });

  it('renders nothing when there is no gate to show', () => {
    expect(
      renderToStaticMarkup(
        <GateBadge
          agent={{ status: 'running', phase: 'ai_drafting', gate: gate({ blocked_reason: 'x' }) }}
        />,
      ),
    ).toBe('');
    expect(renderToStaticMarkup(<GateBadge agent={{ status: 'running', phase: 'ai_drafting' }} />)).toBe(
      '',
    );
  });
});
