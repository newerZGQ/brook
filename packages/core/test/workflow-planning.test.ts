import { describe, expect, it } from 'vitest';
import { workflowDefinitionSchema, type WorkflowDefinition } from '@brook/contracts';
import { normalizeWorkflowDefinition, validateWorkflowDefinition } from '../src/workflow.js';

function workflow(): WorkflowDefinition {
  return {
    schema: 'workflow-definition/v1',
    id: 'planning-test',
    name: 'Planning Test',
    revision: 1,
    initial_inputs: [],
    worker: 'remote-a',
    return_paths: [],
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

  it('applies the workflow return paths to compiled nodes', () => {
    const definition = workflow();
    definition.return_paths = [
      { path: 'artifacts/report.md', required: false },
      { path: 'artifacts/drafts', required: true },
    ];
    const compiled = normalizeWorkflowDefinition(definition);
    expect(compiled.nodes[0]?.return_paths).toEqual(definition.return_paths);
  });

  it('reads legacy string return paths as optional path entries', () => {
    const parsed = workflowDefinitionSchema.parse({
      ...workflow(),
      return_paths: ['artifacts/legacy.md'],
    });
    expect(parsed.return_paths).toEqual([
      { path: 'artifacts/legacy.md', required: false },
    ]);
  });

  it('rejects an output required downstream that is not selected for return', () => {
    const definition = workflow();
    definition.return_paths = [];
    definition.nodes[0]!.outputs = [
      { path: 'artifacts/required.md', required: true },
      { path: 'artifacts/optional.md', required: false },
    ];
    definition.nodes.push({
      id: 'finish',
      title: 'Finish',
      pass_method: 'owner_submit',
      inputs: [{ path: 'artifacts/optional.md', required: true }],
      outputs: [],
    });
    definition.edges = [{ from: 'draft', to: 'finish' }];
    const outcome = validateWorkflowDefinition(definition);
    expect(outcome.result.valid).toBe(false);
    expect(outcome.result.errors.map((issue) => issue.code)).toContain(
      'output_not_returned',
    );
  });

  it('accepts a path selection that returns a downstream-required output', () => {
    const definition = workflow();
    definition.return_paths = [{ path: 'artifacts', required: false }];
    definition.nodes[0]!.outputs = [
      { path: 'artifacts/required.md', required: true },
      { path: 'artifacts/optional.md', required: false },
    ];
    definition.nodes.push({
      id: 'finish',
      title: 'Finish',
      pass_method: 'owner_submit',
      inputs: [{ path: 'artifacts/optional.md', required: true }],
      outputs: [],
    });
    definition.edges = [{ from: 'draft', to: 'finish' }];
    const outcome = validateWorkflowDefinition(definition);
    expect(outcome.result.valid).toBe(true);
  });
});
