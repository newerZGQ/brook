import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_LOOP_COUNT,
  LOOP_COUNT_HARD_MAX,
  MAX_LOOP_COUNT,
  type WorkflowDefinition,
} from '@brook/contracts';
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

  it('normalizes a workflow loop and rejects counts above the default limit', () => {
    const definition = workflow();
    definition.loop = { count: 3, budget: { max_calls: 5 } };
    const normalized = normalizeWorkflowDefinition(definition);
    expect(normalized.loops).toEqual([
      { segment: 'main', count: 3, budget: { max_calls: 5 } },
    ]);

    definition.loop = { count: MAX_LOOP_COUNT + 1 };
    const rejected = validateWorkflowDefinition(definition);
    expect(rejected.result.valid).toBe(false);
    expect(rejected.result.errors.map((error) => error.code)).toContain('loop_count_exceeded');
  });

  it('applies the default loop limit unless workflow.maxLoopCount is configured', () => {
    const atDefault = workflow();
    atDefault.loop = { count: DEFAULT_MAX_LOOP_COUNT };
    expect(validateWorkflowDefinition(atDefault).result.valid).toBe(true);

    const overDefault = workflow();
    overDefault.loop = { count: DEFAULT_MAX_LOOP_COUNT + 1 };
    const rejectedDefault = validateWorkflowDefinition(overDefault);
    expect(rejectedDefault.result.valid).toBe(false);
    const issue = rejectedDefault.result.errors.find((error) => error.code === 'loop_count_exceeded');
    expect(issue).toMatchObject({ path: 'loop.count', severity: 'error' });
    expect(issue?.message).toContain('workflow.maxLoopCount');

    const atConfigured = workflow();
    atConfigured.loop = { count: 5000 };
    expect(validateWorkflowDefinition(atConfigured, { maxLoopCount: 5000 }).result.valid).toBe(true);

    const overConfigured = workflow();
    overConfigured.loop = { count: 5001 };
    const rejectedConfigured = validateWorkflowDefinition(overConfigured, { maxLoopCount: 5000 });
    expect(rejectedConfigured.result.valid).toBe(false);
    expect(rejectedConfigured.result.errors.map((error) => error.code)).toContain(
      'loop_count_exceeded',
    );
  });

  it('still rejects counts above the schema hard limit', () => {
    const definition = workflow();
    definition.loop = { count: LOOP_COUNT_HARD_MAX + 1 };
    expect(
      validateWorkflowDefinition(definition, { maxLoopCount: LOOP_COUNT_HARD_MAX }).result.valid,
    ).toBe(false);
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
