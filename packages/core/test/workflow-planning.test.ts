import { describe, expect, it } from 'vitest';
import { type WorkflowDefinition } from '@brook/contracts';
import { normalizeWorkflowDefinition, validateWorkflowDefinition } from '../src/workflow.js';

function workflow(): WorkflowDefinition {
  return {
    schema: 'workflow-definition/v1',
    id: 'planning-test',
    name: 'Planning Test',
    revision: 1,
    worker: 'remote-a',
    agents: [
      {
        id: 'draft',
        title: 'Draft',
        pass_method: 'ai_ready',
        inputs: [],
        outputs: [],
        ai: { agent: 'fake', prompt: 'Draft.' },
      },
    ],
    edges: [],
  };
}

describe('workflow execution planning', () => {
  it('inherits the workflow worker and applies agent overrides', () => {
    const inherited = normalizeWorkflowDefinition(workflow());
    expect(inherited.agents[0]?.worker).toBe('remote-a');

    const definition = workflow();
    definition.agents[0]!.worker = 'remote-b';
    const overridden = normalizeWorkflowDefinition(definition);
    expect(overridden.agents[0]?.worker).toBe('remote-b');
  });

  it('accepts directory inputs on remote workers', () => {
    const definition = workflow();
    definition.agents[0]!.inputs = [{ path: 'repo/', required: true }];
    const outcome = validateWorkflowDefinition(definition);
    expect(outcome.result.valid).toBe(true);
  });

  it('normalizes a workflow loop and accepts any positive iteration limit', () => {
    const definition = workflow();
    definition.loop = { count: 3, budget: { max_calls: 5 } };
    const normalized = normalizeWorkflowDefinition(definition);
    expect(normalized.loops).toEqual([
      { segment: 'main', count: 3, budget: { max_calls: 5 } },
    ]);

    // There is no global upper limit on the loop count.
    definition.loop = { count: 10_000_000 };
    expect(validateWorkflowDefinition(definition).result.valid).toBe(true);
  });

  it('runs once when the workflow does not write a loop', () => {
    const normalized = normalizeWorkflowDefinition(workflow());
    expect(normalized.loops).toEqual([{ segment: 'main', count: 1 }]);
  });

  it('requires a positive integer loop count whenever looping is allowed', () => {
    const missing = workflow();
    missing.loop = {} as WorkflowDefinition['loop'];
    const missingOutcome = validateWorkflowDefinition(missing);
    expect(missingOutcome.result.valid).toBe(false);
    const missingIssue = missingOutcome.result.errors.find((error) => error.code === 'schema');
    expect(missingIssue).toMatchObject({ path: 'loop.count', severity: 'error' });
    expect(missingIssue?.message).toContain(
      'loop count (upper limit) is required when looping is allowed',
    );

    for (const count of [0, -1, 1.5]) {
      const definition = workflow();
      definition.loop = { count };
      const outcome = validateWorkflowDefinition(definition);
      expect(outcome.result.valid).toBe(false);
      const issue = outcome.result.errors.find((error) => error.code === 'schema');
      expect(issue).toMatchObject({ path: 'loop.count', severity: 'error' });
      expect(issue?.message).toContain('loop count (upper limit) must be a positive integer');
    }
  });

  it('keeps outputs and validates their paths and automation', () => {
    const definition = workflow();
    definition.agents[0]!.outputs = [
      { path: 'artifacts/out.md', description: 'Result' },
    ];
    const normalized = normalizeWorkflowDefinition(definition);
    expect(normalized.agents[0]?.outputs).toEqual([
      { path: 'artifacts/out.md', description: 'Result' },
    ]);

    const reserved = workflow();
    reserved.agents[0]!.outputs = [
      { path: 'records/out.md', description: 'Reserved' },
    ];
    const reservedResult = validateWorkflowDefinition(reserved);
    expect(reservedResult.result.valid).toBe(false);
    expect(reservedResult.result.errors.map((issue) => issue.code)).toContain(
      'invalid_output_path',
    );

    const human = workflow();
    human.agents[0]!.pass_method = 'owner_submit';
    delete human.agents[0]!.ai;
    human.agents[0]!.outputs = [
      { path: 'artifacts/out.md', description: 'Human output' },
    ];
    const humanResult = validateWorkflowDefinition(human);
    expect(humanResult.result.valid).toBe(false);
    expect(humanResult.result.errors.map((issue) => issue.code)).toContain(
      'outputs_without_automation',
    );
  });
});
