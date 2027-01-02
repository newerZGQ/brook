import { describe, expect, it } from 'vitest';
import { nextVariantName } from '@brook/contracts';
import type {
  AgentDefinition,
  WorkflowDefinition,
  WorkflowLibraryEntry,
  WorkflowVariantAgentOverride,
  WorkflowVariantPatch,
} from '@brook/contracts';
import { resolveWorkflowEntry } from '../src/workflow.js';
import {
  applyAgentOverride,
  applyVariantPatch,
  buildVariantAgentMap,
  computeVariantDiff,
  mergeAgentSnapshot,
  stableStringify,
  validateVariantOverrides,
  variantAgentSnapshotOrder,
  variantBaseStatus,
  variantContentSha256,
} from '../src/workflow-variant.js';

function agent(id: string, extra: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    schema: 'agent/v1',
    id,
    name: `${id} agent`,
    revision: 2,
    pass_method: 'owner_submit',
    inputs: [{ path: `inputs/${id}.md`, required: true, description: '' }],
    outputs: [],
    ai: { agent: 'fake', prompt: `${id} prompt`, skills: [], mcp: [] },
    ...extra,
  };
}

function entry(overrides: Partial<WorkflowLibraryEntry> = {}): WorkflowLibraryEntry {
  return {
    schema: 'workflow-definition/v2',
    id: 'quick',
    name: 'quick',
    revision: 5,
    agents: ['intake', 'draft'],
    edges: [{ from: 'intake', to: 'draft' }],
    coordinator: { agent: 'fake', prompt: 'coordinator prompt' },
    ...overrides,
  };
}

function patch(input: Partial<WorkflowVariantPatch>): WorkflowVariantPatch {
  return {
    add_agents: [],
    remove_agents: [],
    add_edges: [],
    remove_edges: [],
    ...input,
  };
}

function resolve(
  def: WorkflowLibraryEntry,
  agents: AgentDefinition[],
  overrides: WorkflowVariantAgentOverride[] = [],
): WorkflowDefinition {
  const map = buildVariantAgentMap(agents, overrides);
  const outcome = resolveWorkflowEntry(def, map);
  if (!outcome.workflow || !outcome.result.valid) {
    throw new Error(`unexpected invalid workflow: ${JSON.stringify(outcome.result.errors)}`);
  }
  return outcome.workflow;
}

const baseAgents = [agent('intake'), agent('draft'), agent('prd')];

function diffFor(
  variantEntry: WorkflowLibraryEntry,
  overrides: WorkflowVariantAgentOverride[] = [],
) {
  const base = resolve(entry(), baseAgents);
  const variant = resolve(variantEntry, baseAgents, overrides);
  return computeVariantDiff({ base, variant, baseAgents, overrides });
}

describe('applyVariantPatch', () => {
  it('adds agents and edges without touching the input', () => {
    const base = entry();
    const before = JSON.stringify(base);
    const next = applyVariantPatch(
      base,
      patch({
        add_agents: ['prd', 'prd'],
        add_edges: [{ from: 'draft', to: 'prd' }, { from: 'draft', to: 'prd' }],
      }),
    );
    expect(next.agents).toEqual(['intake', 'draft', 'prd']);
    expect(next.edges).toEqual([
      { from: 'intake', to: 'draft' },
      { from: 'draft', to: 'prd' },
    ]);
    expect(JSON.stringify(base)).toBe(before);
  });

  it('removes an agent together with its edges and lets remove win over add', () => {
    const next = applyVariantPatch(
      entry(),
      patch({ add_agents: ['intake'], remove_agents: ['intake'] }),
    );
    expect(next.agents).toEqual(['draft']);
    expect(next.edges).toEqual([]);
  });

  it('deep-merges coordinator gate/budget and keeps unspecified fields', () => {
    const base = entry({
      coordinator: {
        agent: 'fake',
        prompt: 'p',
        budget: { max_calls: 3, max_tokens: 5000 },
        gate: { enabled: true, max_returns: 3 },
      },
    });
    const next = applyVariantPatch(
      base,
      patch({ coordinator: { prompt: 'new prompt', gate: { max_returns: 5 } } }),
    );
    expect(next.coordinator.prompt).toBe('new prompt');
    expect(next.coordinator.agent).toBe('fake');
    expect(next.coordinator.gate).toEqual({ enabled: true, max_returns: 5 });
    expect(next.coordinator.budget).toEqual({ max_calls: 3, max_tokens: 5000 });
    // Only the sub-field given changes; an absent gate stays absent.
    const noGate = applyVariantPatch(
      entry(),
      patch({ coordinator: { budget: { max_calls: 7 } } }),
    );
    expect(noGate.coordinator.gate).toBeUndefined();
    expect(noGate.coordinator.budget).toEqual({ max_calls: 7 });
  });

  it('handles loop and worker set / null', () => {
    const withLoop = applyVariantPatch(
      entry(),
      patch({ loop: { count: 2, budget: { max_calls: 4 } }, worker: 'local' }),
    );
    expect(withLoop.loop).toEqual({ count: 2, budget: { max_calls: 4 } });
    expect(withLoop.worker).toBe('local');
    const cleared = applyVariantPatch(withLoop, patch({ loop: null, worker: null }));
    expect(cleared.loop).toBeUndefined();
    expect(cleared.worker).toBeUndefined();
  });

  it('sets description and dedupes/removes edges', () => {
    const next = applyVariantPatch(
      entry(),
      patch({
        description: 'custom description',
        remove_edges: [{ from: 'intake', to: 'draft' }],
        add_edges: [{ from: 'draft', to: 'intake' }],
      }),
    );
    expect(next.description).toBe('custom description');
    expect(next.edges).toEqual([{ from: 'draft', to: 'intake' }]);
  });

  it('leaves agent_overrides to the caller', () => {
    const base = entry();
    const next = applyVariantPatch(base, patch({ remove_agents: ['draft'] }));
    expect('agent_overrides' in next).toBe(false);
  });
});

describe('applyAgentOverride', () => {
  it('replaces inputs/outputs/pass_method and merges ai fields', () => {
    const overridden = applyAgentOverride(agent('intake'), {
      agent_id: 'intake',
      inputs: [{ path: 'inputs/prd-request.md', required: true, description: 'brief' }],
      outputs: [{ path: 'out/report.md', description: '' }],
      pass_method: 'review',
      ai: { prompt: 'new prompt', ask_user_level: 'high' },
    });
    expect(overridden.inputs).toEqual([
      { path: 'inputs/prd-request.md', required: true, description: 'brief' },
    ]);
    expect(overridden.outputs).toEqual([{ path: 'out/report.md', description: '' }]);
    expect(overridden.pass_method).toBe('review');
    expect(overridden.ai?.prompt).toBe('new prompt');
    expect(overridden.ai?.ask_user_level).toBe('high');
    expect(overridden.ai?.agent).toBe('fake');
    expect(overridden.id).toBe('intake');
    expect(overridden.revision).toBe(2);
  });
});

describe('validateVariantOverrides', () => {
  it('reports duplicate, unknown, missing-in-base and ai-missing overrides', () => {
    const def = entry({ agents: ['intake', 'draft', 'ghost', 'scripted'] });
    const scriptAgent = agent('scripted', {
      ai: undefined,
      pass_method: 'ai_ready',
      script: { language: 'typescript', source: 'export default 1' },
    });
    const issues = validateVariantOverrides(
      def,
      [
        { agent_id: 'intake' },
        { agent_id: 'intake' },
        { agent_id: 'not-in-definition' },
        { agent_id: 'ghost' },
        { agent_id: 'scripted', ai: { prompt: 'x' } },
      ],
      [agent('intake'), agent('draft'), scriptAgent],
    );
    const codes = issues.map((issue) => issue.code).sort();
    expect(codes).toEqual(
      [
        'variant_override_agent_not_in_base',
        'variant_override_ai_missing',
        'variant_override_duplicate',
        'variant_override_unknown_agent',
      ].sort(),
    );
  });

  it('accepts an override for an added agent and a plain override', () => {
    const def = entry({ agents: ['intake', 'draft', 'prd'] });
    const issues = validateVariantOverrides(
      def,
      [
        { agent_id: 'intake', pass_method: 'ai_ready' },
        { agent_id: 'prd', ai: { ask_user_level: 'low' } },
      ],
      baseAgents,
    );
    expect(issues).toEqual([]);
  });
});

describe('snapshot helpers', () => {
  it('orders ids as variant references first, then base-only agents', () => {
    const variantDef = entry({ agents: ['prd', 'intake'] });
    expect(variantAgentSnapshotOrder(variantDef, entry())).toEqual(['prd', 'intake', 'draft']);
  });

  it('merges snapshots without refreshing existing entries', () => {
    const existing = [agent('intake', { revision: 2 }), agent('draft', { revision: 2 })];
    const incoming = [
      agent('intake', { revision: 99 }),
      agent('prd', { revision: 3 }),
    ];
    const merged = mergeAgentSnapshot(
      existing,
      incoming,
      entry({ agents: ['intake', 'draft', 'prd'] }),
      entry(),
    );
    expect(merged.map((item) => item.id)).toEqual(['intake', 'draft', 'prd']);
    expect(merged[0].revision).toBe(2);
    expect(merged[2].revision).toBe(3);
  });
});

describe('computeVariantDiff', () => {
  it('reports a no-change summary for an identical variant', () => {
    const diff = diffFor(entry());
    expect(diff.summary).toBe('相对 quick r5：无变化');
    expect(diff.gate_affected).toBe(false);
    expect(diff.cache_affected).toBe(false);
  });

  it('reports added node + edge with gate untouched and cache affected', () => {
    const diff = diffFor(
      applyVariantPatch(
        entry(),
        patch({ add_agents: ['prd'], add_edges: [{ from: 'draft', to: 'prd' }] }),
      ),
    );
    expect(diff.added_agents).toEqual(['prd']);
    expect(diff.removed_agents).toEqual([]);
    expect(diff.added_edges).toEqual([{ from: 'draft', to: 'prd' }]);
    expect(diff.gate_affected).toBe(false);
    expect(diff.cache_affected).toBe(true);
    expect(diff.summary).toBe(
      '相对 quick r5：+1 节点 prd；+1 条边；门禁：未变化；缓存：受影响（新增节点）',
    );
  });

  it('marks pass_method / ask_user_level overrides as gate affected', () => {
    const promise = diffFor(entry(), [{ agent_id: 'intake', pass_method: 'ai_ready' }]);
    expect(promise.changed_agents).toEqual([
      { agent_id: 'intake', fields: ['pass_method'], base_revision: 2 },
    ]);
    expect(promise.gate_affected).toBe(true);
    expect(promise.cache_affected).toBe(false);
    expect(promise.summary).toContain('覆盖 Agent intake（pass_method）');
    expect(promise.summary).toContain('门禁：已变化（pass_method）');

    const asking = diffFor(entry(), [{ agent_id: 'draft', ai: { ask_user_level: 'high' } }]);
    expect(asking.changed_agents[0].fields).toEqual(['ai.ask_user_level']);
    expect(asking.gate_affected).toBe(true);
    expect(asking.cache_affected).toBe(false);
  });

  it('reports coordinator prompt as cache-only and gate changes as gate affected', () => {
    const promptOnly = diffFor(
      applyVariantPatch(entry(), patch({ coordinator: { prompt: 'changed' } })),
    );
    expect(promptOnly.coordinator_fields).toEqual(['prompt']);
    expect(promptOnly.gate_affected).toBe(false);
    expect(promptOnly.cache_affected).toBe(true);
    expect(promptOnly.summary).toContain('coordinator.prompt 已改');
    expect(promptOnly.summary).toContain('缓存：受影响（coordinator.prompt）');

    const gate = diffFor(
      applyVariantPatch(entry(), patch({ coordinator: { gate: { enabled: true, max_returns: 4 } } })),
    );
    expect(gate.coordinator_fields).toEqual(['gate.enabled', 'gate.max_returns']);
    expect(gate.gate_affected).toBe(true);
    expect(gate.summary).toContain('门禁：已变化（coordinator.gate.enabled、coordinator.gate.max_returns）');

    const modelOnly = diffFor(
      applyVariantPatch(entry(), patch({ coordinator: { model: 'gpt-x', timeout_seconds: 60 } })),
    );
    expect(modelOnly.gate_affected).toBe(false);
    expect(modelOnly.cache_affected).toBe(true);
  });

  it('treats loop changes as gate affected and worker changes as cache affected', () => {
    const loop = diffFor(applyVariantPatch(entry(), patch({ loop: { count: 2 } })));
    expect(loop.loop_fields).toEqual(['count']);
    expect(loop.gate_affected).toBe(true);
    expect(loop.summary).toContain('门禁：已变化（loop.count）');

    const worker = diffFor(applyVariantPatch(entry(), patch({ worker: 'gpu-1' })));
    expect(worker.worker_changed).toBe(true);
    expect(worker.gate_affected).toBe(false);
    expect(worker.cache_affected).toBe(true);
    expect(worker.summary).toContain('worker 已改');
  });

  it('counts an override on an added agent and marks gate affected (R-14)', () => {
    const diff = diffFor(
      applyVariantPatch(
        entry(),
        patch({ add_agents: ['prd'], add_edges: [{ from: 'draft', to: 'prd' }] }),
      ),
      [{ agent_id: 'prd', pass_method: 'ai_ready' }],
    );
    expect(diff.added_agents).toEqual(['prd']);
    expect(diff.added_agents_overrides).toEqual([
      { agent_id: 'prd', fields: ['pass_method'], base_revision: 2 },
    ]);
    expect(diff.gate_affected).toBe(true);
    expect(diff.cache_affected).toBe(true);
    expect(diff.summary).toContain('新增节点覆盖：prd（pass_method）');
    expect(diff.summary).toContain('门禁：已变化（prd.pass_method）');
  });

  it('emits no added_agents_overrides entry when the override equals the library value', () => {
    const diff = diffFor(
      applyVariantPatch(entry(), patch({ add_agents: ['prd'] })),
      [{ agent_id: 'prd', pass_method: 'owner_submit' }],
    );
    expect(diff.added_agents_overrides).toEqual([]);
    expect(diff.gate_affected).toBe(false);
  });

  it('ignores removed agents when comparing fields', () => {
    const diff = diffFor(applyVariantPatch(entry(), patch({ remove_agents: ['draft'] })));
    expect(diff.removed_agents).toEqual(['draft']);
    expect(diff.removed_edges).toEqual([{ from: 'intake', to: 'draft' }]);
    expect(diff.changed_agents).toEqual([]);
    expect(diff.gate_affected).toBe(false);
  });
});

describe('variantContentSha256', () => {
  it('is stable for equal input and changes when the snapshot changes', () => {
    const base = entry();
    const def = applyVariantPatch(base, patch({ add_agents: ['prd'] }));
    const input = {
      base: { id: 'quick', name: 'quick', revision: 5 },
      base_definition: base,
      base_agents: baseAgents,
      definition: def,
      agent_overrides: [],
    };
    const first = variantContentSha256(input);
    expect(variantContentSha256({ ...input })).toBe(first);
    const withExtra = variantContentSha256({
      ...input,
      base_agents: [...baseAgents, agent('extra')],
    });
    expect(withExtra).not.toBe(first);
    expect(stableStringify({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });
});

describe('variantBaseStatus', () => {
  it('reports outdated and unavailable states', () => {
    const base = { id: 'quick', name: 'quick', revision: 5 };
    expect(variantBaseStatus(base, { revision: 6 })).toEqual({
      base_id: 'quick',
      base_name: 'quick',
      base_revision: 5,
      current_revision: 6,
      outdated: true,
      available: true,
    });
    expect(variantBaseStatus(base, { revision: 5 }).outdated).toBe(false);
    expect(variantBaseStatus(base, null)).toEqual({
      base_id: 'quick',
      base_name: 'quick',
      base_revision: 5,
      current_revision: null,
      outdated: false,
      available: false,
    });
  });
});

describe('nextVariantName', () => {
  it('picks a free variant name', () => {
    expect(nextVariantName('quick-feature', [])).toBe('quick-feature (variant)');
    expect(nextVariantName('quick-feature', ['quick-feature (variant)'])).toBe(
      'quick-feature (variant 2)',
    );
    expect(
      nextVariantName('quick-feature', ['Quick-Feature (Variant)', 'quick-feature (variant 2)']),
    ).toBe('quick-feature (variant 3)');
  });
});
