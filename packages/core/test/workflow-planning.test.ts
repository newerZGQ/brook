import { describe, expect, it } from 'vitest';
import type { WorkflowDefinition } from '@brook/contracts';
import { normalizeWorkflowDefinition, validateWorkflowDefinition } from '../src/workflow.js';

function workflow(): WorkflowDefinition {
  return {
    schema: 'workflow-definition/v1',
    id: 'planning-test',
    name: 'Planning Test',
    revision: 1,
    initial_inputs: [],
    worker: 'remote-a',
    defaults: { max_rounds: 2, ai_retries: 1, ai_timeout_seconds: 10 },
    nodes: [
      {
        id: 'draft',
        title: 'Draft',
        pass_method: 'ai_ready',
        inputs: [],
        outputs: [{ path: 'artifacts/draft.md', required: true }],
        ai: { agent: 'fake', prompt: 'Draft.' },
      },
    ],
    edges: [],
    rework: {},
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

  it('accepts directory inputs and outputs on remote workers', () => {
    const definition = workflow();
    definition.nodes[0]!.inputs = [{ path: 'repo/', required: true }];
    definition.nodes[0]!.outputs = [
      { path: 'artifacts/', required: true },
      { path: 'artifacts/report.md', required: true },
    ];
    const outcome = validateWorkflowDefinition(definition);
    expect(outcome.result.valid).toBe(true);
  });
});
