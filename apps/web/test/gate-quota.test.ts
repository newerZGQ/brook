import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GATE_MAX_RETURNS,
  type ProjectCoordinator,
  type WorkflowAgent,
} from '@brook/contracts';
import {
  gateAgentMaxReturns,
  gateAgentsForSegment,
  gateQuotaSummary,
  hasAutomatedWorker,
} from '../src/gate-quota';

function agent(
  id: string,
  title: string,
  extra: Partial<WorkflowAgent> = {},
): WorkflowAgent {
  return {
    id,
    title,
    pass_method: 'ai_ready',
    inputs: [],
    outputs: [],
    ...extra,
  };
}

function coordinator(
  maxReturns?: number,
): Pick<ProjectCoordinator, 'gate'> {
  return {
    gate:
      maxReturns === undefined
        ? undefined
        : { enabled: true, max_returns: maxReturns },
  };
}

const aiWorker = { ai: { agent: 'product-writer', prompt: 'do it' } };

describe('gate quota summary (F-4 / AC-5)', () => {
  it('lists every triggering agent with its own used count and limit', () => {
    const agents = [
      agent('code-reviewer', 'Code Reviewer'),
      agent('tech-design-reviewer', 'Tech Design Reviewer'),
      agent('code-implementer', 'Code Implementer'),
    ];
    const loop = {
      gate_returns: { 'code-reviewer': 1 },
      gate_return_bonus: { 'code-reviewer': 1 },
    };
    expect(gateQuotaSummary(loop, coordinator(1), agents)).toBe(
      'Code Reviewer 1 / 2 · Tech Design Reviewer 0 / 1 · Code Implementer 0 / 1',
    );
  });

  it('adds the reopen bonus to the agent that owns it only', () => {
    const loop = {
      gate_returns: { 'code-reviewer': 1, 'tech-design-reviewer': 0 },
      gate_return_bonus: { 'code-reviewer': 2 },
    };
    expect(gateAgentMaxReturns(coordinator(1), loop, 'code-reviewer')).toBe(3);
    expect(gateAgentMaxReturns(coordinator(1), loop, 'tech-design-reviewer')).toBe(1);
    expect(
      gateQuotaSummary(loop, coordinator(1), [
        agent('code-reviewer', 'Code Reviewer'),
        agent('tech-design-reviewer', 'Tech Design Reviewer'),
      ]),
    ).toBe('Code Reviewer 1 / 3 · Tech Design Reviewer 0 / 1');
  });

  it('falls back to empty maps and the default limit when fields are missing', () => {
    const agents = [agent('code-reviewer', 'Code Reviewer')];
    expect(gateQuotaSummary({}, coordinator(3), agents)).toBe('Code Reviewer 0 / 3');
    expect(gateQuotaSummary({}, coordinator(), agents)).toBe(
      `Code Reviewer 0 / ${DEFAULT_GATE_MAX_RETURNS}`,
    );
    expect(gateQuotaSummary(undefined, undefined, agents)).toBe(
      `Code Reviewer 0 / ${DEFAULT_GATE_MAX_RETURNS}`,
    );
    expect(gateQuotaSummary({ gate_returns: {} }, coordinator(2), agents)).toBe(
      'Code Reviewer 0 / 2',
    );
    expect(gateAgentMaxReturns(undefined, { gate_return_bonus: {} }, 'code-reviewer')).toBe(
      DEFAULT_GATE_MAX_RETURNS,
    );
  });

  it('never lets one agent use another agent’s returns or bonus', () => {
    const loop = {
      gate_returns: { 'code-reviewer': 1 },
      gate_return_bonus: { 'code-reviewer': 1 },
    };
    expect(
      gateQuotaSummary(loop, coordinator(1), [
        agent('code-implementer', 'Code Implementer'),
      ]),
    ).toBe('Code Implementer 0 / 1');
  });
});

describe('gated agent filter (CR-2)', () => {
  it('lists only ai_ready agents with an automated worker in the segment', () => {
    const agents = [
      agent('code-reviewer', 'Code Reviewer', aiWorker),
      agent('script-agent', 'Script Agent', {
        script: { command: 'echo hi' },
      } as unknown as Partial<WorkflowAgent>),
      agent('push-agent', 'Push Agent', {
        push: { target: 'origin', branch: 'main' },
      } as unknown as Partial<WorkflowAgent>),
      agent('pull-agent', 'Pull Agent', {
        pull: { source: 'origin', branch: 'main' },
      } as unknown as Partial<WorkflowAgent>),
      agent('manual-agent', 'Manual Agent'),
      agent('review-agent', 'Review Agent', { pass_method: 'review', ...aiWorker }),
      agent('other-segment', 'Other Segment', {
        ...aiWorker,
        source_segment: 'other',
      }),
    ];
    expect(gateAgentsForSegment(agents, 'main').map((def) => def.id)).toEqual([
      'code-reviewer',
      'script-agent',
      'push-agent',
      'pull-agent',
    ]);
    expect(gateAgentsForSegment(agents, 'other').map((def) => def.id)).toEqual([
      'other-segment',
    ]);
  });

  it('detects every automated worker kind', () => {
    expect(hasAutomatedWorker({})).toBe(false);
    expect(hasAutomatedWorker({ ai: aiWorker.ai })).toBe(true);
    expect(
      hasAutomatedWorker({ script: { command: 'echo hi' } } as unknown as WorkflowAgent),
    ).toBe(true);
    expect(
      hasAutomatedWorker({ push: { target: 'origin' } } as unknown as WorkflowAgent),
    ).toBe(true);
    expect(
      hasAutomatedWorker({ pull: { source: 'origin' } } as unknown as WorkflowAgent),
    ).toBe(true);
  });
});
