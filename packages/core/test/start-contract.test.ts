import { describe, expect, it } from 'vitest';
import type {
  AgentDefinition,
  Blueprint,
  WorkflowDetail,
  WorkflowLibraryEntry,
} from '@brook/contracts';
import { BUILTIN_AGENTS } from '../src/builtin-agents.js';
import { REQUIREMENTS_DEVELOPMENT_WORKFLOW } from '../src/builtin-workflow.js';
import {
  declaredInputPaths,
  declaredStringParams,
  entryInputsForAgents,
  entryInputsForBlueprint,
  entryInputsForWorkflow,
  pathMatchesDeclaration,
  summarizeValidation,
  unmetEntryInputs,
} from '../src/start-contract.js';

function agent(
  id: string,
  overrides: Partial<AgentDefinition> = {},
): AgentDefinition {
  return {
    schema: 'agent/v1',
    id,
    name: id,
    revision: 1,
    pass_method: 'ai_ready',
    inputs: [],
    outputs: [],
    ...overrides,
  };
}

function workflow(
  id: string,
  agents: string[],
  edges: Array<{ from: string; to: string }>,
): WorkflowLibraryEntry {
  return {
    schema: 'workflow-definition/v2',
    id,
    name: id,
    revision: 1,
    agents,
    edges,
    coordinator: {
      agent: 'fake',
      prompt: 'coordinator',
      timeout_seconds: 30,
      budget: { max_calls: 3 },
    },
  };
}

function blueprint(
  segments: Array<{ key: string; workflow_id: string }>,
  handoffs: Blueprint['handoffs'] = [],
): Blueprint {
  return {
    schema: 'blueprint/v2',
    id: 'bp',
    name: 'Blueprint',
    revision: 1,
    segments,
    handoffs,
  };
}

describe('entryInputsForWorkflow', () => {
  it('lists only the entry agent required inputs for requirements-development', () => {
    const builtin = new Map(BUILTIN_AGENTS.map((item) => [item.id, item]));
    const detail: WorkflowDetail = {
      workflow: REQUIREMENTS_DEVELOPMENT_WORKFLOW,
      agents: REQUIREMENTS_DEVELOPMENT_WORKFLOW.agents.map((id) => builtin.get(id)!),
    };
    const contract = entryInputsForWorkflow(detail);
    expect(contract.entry_agents).toEqual([
      {
        agent_id: 'requirement-intake',
        agent_title: 'Requirement Intake',
        pass_method: 'owner_submit',
      },
    ]);
    expect(contract.entry_inputs.map((item) => item.path)).toEqual([
      'inputs/requirement-notes.md',
      'inputs/',
    ]);
    expect(contract.entry_inputs[0]).toMatchObject({
      path: 'inputs/requirement-notes.md',
      type: 'file',
      required: true,
    });
    expect(contract.entry_inputs[1]).toMatchObject({
      path: 'inputs/',
      type: 'directory',
      required: false,
    });
    // Downstream required inputs are not entry inputs.
    expect(contract.entry_inputs.map((item) => item.path)).not.toContain(
      'artifacts/requirement-brief.md',
    );
  });

  it('includes string_params declarations and honors multiplicity', () => {
    const agents = [
      agent('intake', {
        name: 'Intake',
        pass_method: 'owner_submit',
        inputs: [{ path: 'inputs/brief.md', required: true, description: 'Brief' }],
        string_params: {
          path: 'inputs/params.json',
          entries: [
            { name: 'tone', value: 'formal', description: 'Tone', required: true },
            { name: 'audience', value: '', description: 'Audience', required: false },
          ],
        },
      }),
      agent('draft', {
        inputs: [{ path: 'artifacts/x.md', required: true, description: 'X' }],
      }),
    ];
    const detail: WorkflowDetail = {
      workflow: workflow('wf', ['intake', 'draft'], [{ from: 'intake', to: 'draft' }]),
      agents,
    };
    const contract = entryInputsForWorkflow(detail);
    expect(contract.entry_agents.map((item) => item.agent_id)).toEqual(['intake']);
    expect(contract.entry_inputs).toEqual([
      expect.objectContaining({
        path: 'inputs/brief.md',
        type: 'file',
        required: true,
        description: 'Brief',
      }),
      expect.objectContaining({
        path: 'inputs/params.json',
        type: 'string_param',
        required: true,
        param_name: 'tone',
        param_default_present: true,
      }),
      expect.objectContaining({
        path: 'inputs/params.json',
        type: 'string_param',
        required: false,
        param_name: 'audience',
        param_default_present: false,
      }),
    ]);
  });
});

describe('entryInputsForBlueprint', () => {
  it('computes entries on the compiled graph and returns compiled agent ids', () => {
    const agents = {
      a1: agent('a1', {
        name: 'First',
        inputs: [{ path: 'inputs/start.md', required: true, description: 'Start' }],
      }),
      a2: agent('a2', { name: 'Second' }),
      b1: agent('b1', {
        name: 'Third',
        inputs: [{ path: 'inputs/next.md', required: true, description: 'Next' }],
      }),
      b2: agent('b2', { name: 'Fourth' }),
    };
    const bp = blueprint(
      [
        { key: 'main', workflow_id: 'wf1' },
        { key: 'review', workflow_id: 'wf2' },
      ],
      [
        {
          from: { segment: 'main', agent: 'a2' },
          to: { segment: 'review', agent: 'b1' },
        },
      ],
    );
    const contract = entryInputsForBlueprint({
      blueprint: bp,
      segments: [
        {
          key: 'main',
          workflow: workflow('wf1', ['a1', 'a2'], [{ from: 'a1', to: 'a2' }]),
          agents: [agents.a1, agents.a2],
        },
        {
          key: 'review',
          workflow: workflow('wf2', ['b1', 'b2'], [{ from: 'b1', to: 'b2' }]),
          agents: [agents.b1, agents.b2],
        },
      ],
    });
    expect(contract.segments).toEqual([
      { key: 'main', workflow_id: 'wf1', workflow_name: 'wf1', is_entry_segment: true },
      { key: 'review', workflow_id: 'wf2', workflow_name: 'wf2', is_entry_segment: false },
    ]);
    expect(contract.entry_agents.map((item) => item.agent_id)).toEqual(['seg-1-a1']);
    expect(contract.entry_agents[0]).toMatchObject({
      agent_title: 'First',
      segment: 'main',
      source_agent_id: 'a1',
    });
    expect(contract.entry_inputs.map((item) => item.path)).toEqual(['inputs/start.md']);
  });

  it('still reports the real entry agents when a handoff targets a non-entry agent', () => {
    const agents = {
      a1: agent('a1', { inputs: [{ path: 'inputs/a.md', required: true, description: '' }] }),
      a2: agent('a2'),
      b1: agent('b1', { inputs: [{ path: 'inputs/b.md', required: true, description: '' }] }),
      b2: agent('b2'),
    };
    const bp = blueprint(
      [
        { key: 'main', workflow_id: 'wf1' },
        { key: 'review', workflow_id: 'wf2' },
      ],
      [
        {
          from: { segment: 'main', agent: 'a2' },
          to: { segment: 'review', agent: 'b2' },
        },
      ],
    );
    const contract = entryInputsForBlueprint({
      blueprint: bp,
      segments: [
        {
          key: 'main',
          workflow: workflow('wf1', ['a1', 'a2'], [{ from: 'a1', to: 'a2' }]),
          agents: [agents.a1, agents.a2],
        },
        {
          key: 'review',
          workflow: workflow('wf2', ['b1', 'b2'], [{ from: 'b1', to: 'b2' }]),
          agents: [agents.b1, agents.b2],
        },
      ],
    });
    // b1 stays an entry of the compiled graph even though the handoff targets b2.
    expect(contract.entry_agents.map((item) => item.agent_id)).toEqual([
      'seg-1-a1',
      'seg-2-b1',
    ]);
    expect(contract.entry_inputs.map((item) => item.path)).toEqual([
      'inputs/a.md',
      'inputs/b.md',
    ]);
  });

  it('returns segments but no entries when the graph cannot be analysed', () => {
    const agents = {
      a1: agent('a1'),
      a2: agent('a2'),
    };
    const bp = blueprint([{ key: 'main', workflow_id: 'wf1' }]);
    const contract = entryInputsForBlueprint({
      blueprint: bp,
      segments: [
        {
          key: 'main',
          workflow: workflow(
            'wf1',
            ['a1', 'a2'],
            [
              { from: 'a1', to: 'a2' },
              { from: 'a2', to: 'a1' },
            ],
          ),
          agents: [agents.a1, agents.a2],
        },
      ],
    });
    expect(contract.entry_agents).toEqual([]);
    expect(contract.entry_inputs).toEqual([]);
    expect(contract.segments).toEqual([
      { key: 'main', workflow_id: 'wf1', workflow_name: 'wf1', is_entry_segment: true },
    ]);
  });
});

describe('unmetEntryInputs', () => {
  const requirements = [
    {
      agent_id: 'intake',
      agent_title: 'Intake',
      path: 'inputs/notes.md',
      type: 'file' as const,
      required: true,
      description: '',
    },
    {
      agent_id: 'intake',
      agent_title: 'Intake',
      path: 'inputs/',
      type: 'directory' as const,
      required: false,
      description: '',
    },
    {
      agent_id: 'intake',
      agent_title: 'Intake',
      path: 'inputs/params.json',
      type: 'string_param' as const,
      required: true,
      description: '',
      param_name: 'tone',
      param_default_present: false,
    },
    {
      agent_id: 'intake',
      agent_title: 'Intake',
      path: 'inputs/params.json',
      type: 'string_param' as const,
      required: true,
      description: '',
      param_name: 'audience',
      param_default_present: true,
    },
  ];

  it('covers files, normalized paths and params, ignoring optional entries', () => {
    expect(
      unmetEntryInputs(requirements, {
        files: [{ path: './inputs/notes.md', content: 'x' }],
        params: [{ path: 'inputs/params.json', name: 'tone', value: 'formal' }],
      }),
    ).toEqual([]);
  });

  it('reports missing required files, empty params and uncovered defaults', () => {
    const missing = unmetEntryInputs(requirements, {
      files: [],
      params: [{ path: 'inputs/params.json', name: 'tone', value: '   ' }],
    });
    expect(missing.map((item) => `${item.path}:${item.param_name ?? item.type}`)).toEqual([
      'inputs/notes.md:file',
      'inputs/params.json:tone',
    ]);
  });

  it('accepts a file under a declared directory and rejects a sibling prefix', () => {
    const dirOnly = [
      {
        agent_id: 'intake',
        agent_title: 'Intake',
        path: 'assets/',
        type: 'directory' as const,
        required: true,
        description: '',
      },
    ];
    expect(
      unmetEntryInputs(dirOnly, { files: [{ path: 'assets/a.md', content: 'a' }] }),
    ).toEqual([]);
    expect(
      unmetEntryInputs(dirOnly, { files: [{ path: 'assets-extra/a.md', content: 'a' }] }),
    ).toHaveLength(1);
  });
});

describe('declared paths', () => {
  const agents = [
    {
      id: 'intake',
      title: 'Intake',
      inputs: [{ path: './inputs/notes.md', required: true }],
      string_params: {
        path: 'inputs/params.json',
        entries: [{ name: 'tone', required: true, value: 'formal' }],
      },
    },
    {
      id: 'draft',
      title: 'Draft',
      inputs: [{ path: 'artifacts/brief.md', required: true }],
    },
  ];

  it('normalizes declared input paths and keeps the declaring agents', () => {
    const map = declaredInputPaths(agents);
    expect(map.get('inputs/notes.md')).toEqual([{ agentId: 'intake', agentTitle: 'Intake' }]);
    expect(map.get('artifacts/brief.md')).toEqual([{ agentId: 'draft', agentTitle: 'Draft' }]);
    expect(map.has('./inputs/notes.md')).toBe(false);
  });

  it('collects declared string parameter files and names', () => {
    const map = declaredStringParams(agents);
    expect([...map.keys()]).toEqual(['inputs/params.json']);
    expect([...map.get('inputs/params.json')!]).toEqual(['tone']);
  });

  it('matches files and directories consistently', () => {
    expect(pathMatchesDeclaration('inputs/notes.md', './inputs/notes.md')).toBe(true);
    expect(pathMatchesDeclaration('inputs/other.md', 'inputs/notes.md')).toBe(false);
    expect(pathMatchesDeclaration('assets/a/b.md', 'assets/')).toBe(true);
    expect(pathMatchesDeclaration('assets-extra/a.md', 'assets/')).toBe(false);
  });
});

describe('entryInputsForAgents', () => {
  it('derives entries from plain agent definitions', () => {
    const contract = entryInputsForAgents(
      [
        {
          id: 'a',
          name: 'A',
          pass_method: 'owner_submit',
          inputs: [{ path: 'inputs/a.md', required: true, description: '' }],
        },
        { id: 'b', name: 'B', pass_method: 'ai_ready', inputs: [] },
      ],
      [{ from: 'a', to: 'b' }],
    );
    expect(contract.entry_agents.map((item) => item.agent_id)).toEqual(['a']);
    expect(contract.entry_inputs.map((item) => item.path)).toEqual(['inputs/a.md']);
  });
});

describe('summarizeValidation', () => {
  it('truncates to five issues and 200-character messages while keeping counts', () => {
    const long = 'x'.repeat(250);
    const summarized = summarizeValidation({
      valid: false,
      errors: Array.from({ length: 7 }, (_, index) => ({
        code: `e${index}`,
        message: index === 0 ? long : `error ${index}`,
        severity: 'error' as const,
      })),
      warnings: [{ code: 'w', message: 'warn', severity: 'warning' as const }],
    });
    expect(summarized.valid).toBe(false);
    expect(summarized.errors).toHaveLength(5);
    expect(summarized.errors[0].message).toHaveLength(200);
    expect(summarized.errors[0].message.endsWith('…')).toBe(true);
    expect(summarized.error_count).toBe(7);
    expect(summarized.truncated).toBe(true);
    expect(summarized.warnings).toHaveLength(1);
  });

  it('reports valid results without truncation', () => {
    expect(summarizeValidation({ valid: true, errors: [], warnings: [] })).toEqual({
      valid: true,
      errors: [],
      warnings: [],
      error_count: 0,
      truncated: false,
    });
  });
});
