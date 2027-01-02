import { describe, expect, it } from 'vitest';
import {
  LOOP_COUNT_POSITIVE_ERROR,
  LOOP_COUNT_REQUIRED_ERROR,
  loopDraftIssue,
  loopSummary,
  workflowPayloadFromDraft,
  type WorkflowDraft,
} from '../src/pages/WorkflowEditorPage';

function baseDraft(): WorkflowDraft {
  return {
    schema: 'workflow-definition/v2',
    id: 'looped-workflow',
    name: 'Looped workflow',
    revision: 1,
    agents: ['draft'],
    edges: [],
    coordinator: { agent: 'fake', prompt: 'Coordinate the workflow.' },
  };
}

describe('workflow loop configuration', () => {
  it('flags a missing loop count while looping is allowed', () => {
    const draft: WorkflowDraft = { ...baseDraft(), loop: {} };
    // Save is disabled while this error is set, so an empty count is never saved as 1.
    expect(loopDraftIssue(draft.loop)).toBe(LOOP_COUNT_REQUIRED_ERROR);
    expect(loopSummary(draft.loop)).toBe('Loop: allowed · loop count required');
  });

  it('rejects a loop count that is not a positive integer', () => {
    for (const count of [0, -3, 1.5]) {
      expect(loopDraftIssue({ count })).toBe(LOOP_COUNT_POSITIVE_ERROR);
    }
  });

  it('accepts any positive integer loop count, with no upper limit', () => {
    expect(loopDraftIssue({ count: 1 })).toBeNull();
    expect(loopDraftIssue({ count: 10_000_000 })).toBeNull();
    expect(loopSummary({ count: 1 })).toBe('Loop: allowed · up to 1 iteration');
    expect(loopSummary({ count: 12 })).toBe('Loop: allowed · up to 12 iterations');
  });

  it('shows whether the workflow is allowed to loop', () => {
    expect(loopSummary(undefined)).toBe('Loop: not allowed');
    expect(loopDraftIssue(undefined)).toBeNull();
  });

  it('saves loop.count with the loop and drops the loop when looping is off', () => {
    const withLoop = workflowPayloadFromDraft({
      ...baseDraft(),
      loop: { count: 6, budget: { max_calls: 3 } },
    });
    expect(withLoop.loop).toEqual({ count: 6, budget: { max_calls: 3 } });
    expect(withLoop.name).toBe('Looped workflow');

    const withoutLoop = workflowPayloadFromDraft(baseDraft());
    expect('loop' in withoutLoop).toBe(false);
    expect(withoutLoop.agents).toEqual(['draft']);
  });
});
