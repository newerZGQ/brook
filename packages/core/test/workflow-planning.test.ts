import { describe, expect, it } from 'vitest';
import { MAX_LOOP_COUNT, type WorkflowDefinition } from '@brook/contracts';
import { normalizeWorkflowDefinition, validateWorkflowDefinition } from '../src/workflow.js';

function workflow(): WorkflowDefinition {
  return {
    schema: 'workflow-definition/v1',
    id: 'planning-test',
    name: 'Planning Test',
    revision: 1,
    worker: 'remote-a',
    nodes: [
      {
        id: 'draft',
        title: 'Draft',
        pass_method: 'ai_ready',
        inputs: [],
        ai: { agent: 'fake', prompt: 'Draft.' },
      },
    ],
    edges: [],
  };
}

describe('workflow execution planning', () => {
  it('inherits the workflow worker and applies node overrides', () => {
    const inherited = normalizeWorkflowDefinition(workflow());
    expect(inherited.nodes[0]?.worker).toBe('remote-a');

    const definition = workflow();
    definition.nodes[0]!.worker = 'remote-b';
    const overridden = normalizeWorkflowDefinition(definition);
    expect(overridden.nodes[0]?.worker).toBe('remote-b');
  });

  it('accepts directory inputs on remote workers', () => {
    const definition = workflow();
    definition.nodes[0]!.inputs = [{ path: 'repo/', required: true }];
    const outcome = validateWorkflowDefinition(definition);
    expect(outcome.result.valid).toBe(true);
  });

  it('normalizes a workflow loop and rejects counts above the hard limit', () => {
    const definition = workflow();
    definition.loop = { count: 3, budget: { max_calls: 5 } };
    const normalized = normalizeWorkflowDefinition(definition);
    expect(normalized.loops).toEqual([
      { segment: 'main', count: 3, budget: { max_calls: 5 } },
    ]);

    definition.loop = { count: MAX_LOOP_COUNT + 1 };
    expect(validateWorkflowDefinition(definition).result.valid).toBe(false);
  });
});
