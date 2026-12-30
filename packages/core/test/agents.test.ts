import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentLibrary } from '../src/agent-library.js';
import { validateAgent } from '../src/agent-definition.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function setupLibrary() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-agent-agents-'));
  dirs.push(dir);
  const library = new AgentLibrary({ dir, profileIds: () => ['default', 'engineering'] });
  await library.init();
  return library;
}

describe('reusable agents', () => {
  it('installs built-in reusable agents and lists them', async () => {
    const library = await setupLibrary();
    const agents = await library.list();
    expect(agents.map((agent) => agent.id)).toEqual(
      expect.arrayContaining(['owner-submit', 'ai-draft', 'review']),
    );
    const aiCard = agents.find((agent) => agent.id === 'ai-draft');
    expect(aiCard?.hasAi).toBe(true);
    expect(aiCard?.defaultAgent).toBe('fake');
    expect(aiCard?.ai?.ask_user_level).toBe('medium');
  });

  it('validates the agent-level agent question level', () => {
    const base = {
      schema: 'agent/v1',
      id: 'question-agent',
      name: 'Question Agent',
      pass_method: 'ai_ready',
      inputs: [],
      ai: { agent: 'default', prompt: 'Draft it.', ask_user_level: 'high' },
    } as const;
    const valid = validateAgent(base, { profileIds: ['default'] });
    expect(valid.result.valid).toBe(true);
    expect(valid.agent?.ai?.ask_user_level).toBe('high');

    const invalid = validateAgent(
      {
        ...base,
        ai: { ...base.ai, ask_user_level: 'sometimes' },
      },
      { profileIds: ['default'] },
    );
    expect(invalid.result.valid).toBe(false);
    expect(invalid.result.errors.map((issue) => issue.code)).toContain('schema');
  });

  it('validates local agent rules and warns about unknown agent profiles', () => {
    const invalid = validateAgent(
      {
        schema: 'agent/v1',
        id: 'broken',
        name: 'Broken',
        pass_method: 'ai_ready',
        inputs: [{ path: '../secret/notes.md', required: true }],
      },
      { profileIds: ['default'] },
    );
    expect(invalid.result.valid).toBe(false);
    expect(invalid.result.errors.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['invalid_input_path', 'ai_ready_without_ai']),
    );

    const arbitraryPaths = validateAgent(
      {
        schema: 'agent/v1',
        id: 'team-folders',
        name: 'Team Folders',
        pass_method: 'ai_ready',
        inputs: [{ path: 'teams/alpha/notes.md', required: true }],
        ai: { agent: 'default', prompt: 'Draft it.' },
      },
      { profileIds: ['default'] },
    );
    expect(arbitraryPaths.result.valid).toBe(true);

    const unknownAgent = validateAgent(
      {
        schema: 'agent/v1',
        id: 'draft',
        name: 'Draft',
        pass_method: 'ai_ready',
        inputs: [],
        ai: { agent: 'missing-profile', prompt: 'Draft it.' },
      },
      { profileIds: ['default'] },
    );
    expect(unknownAgent.result.valid).toBe(true);
    expect(unknownAgent.result.warnings.map((issue) => issue.code)).toContain('unknown_agent');
  });

  it('validates push and pull transfer agents', () => {
    const base = {
      schema: 'agent/v1',
      id: 'publish',
      name: 'Publish',
      pass_method: 'ai_ready',
      inputs: [],
    } as const;
    const valid = validateAgent({
      ...base,
      push: { source: 'artifacts/report/', target: 'shared/report/' },
    });
    expect(valid.result.valid).toBe(true);
    expect(valid.agent?.push?.source).toBe('artifacts/report/');

    const invalid = validateAgent({
      ...base,
      pass_method: 'owner_submit',
      push: { source: 'artifacts/report/', target: 'shared/report.md' },
    });
    expect(invalid.result.valid).toBe(false);
    expect(invalid.result.errors.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['transfer_kind_mismatch', 'transfer_pass_method']),
    );

    const notReady = validateAgent({
      ...base,
      pass_method: 'review',
      pull: { source: 'records/report.md', target: '../outside.md' },
    });
    expect(notReady.result.valid).toBe(false);
    expect(notReady.result.errors.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        'invalid_pull_path',
        'transfer_pass_method',
      ]),
    );
  });

  it('validates an agent string-parameters file and entry names', () => {
    const base = {
      schema: 'agent/v1',
      id: 'params-agent',
      name: 'Params Agent',
      pass_method: 'ai_ready',
      inputs: [],
      string_params: {
        path: 'inputs/params.json',
        entries: [
          { name: 'tone', value: 'concise', description: 'Tone of the document' },
        ],
      },
      ai: { agent: 'default', prompt: 'Tone={{tone}}' },
    } as const;
    const valid = validateAgent(base, { profileIds: ['default'] });
    expect(valid.result.valid).toBe(true);
    expect(valid.agent?.string_params?.entries[0]?.description).toBe('Tone of the document');

    const invalid = validateAgent(
      {
        ...base,
        string_params: {
          path: 'records/params.json',
          entries: [
            { name: 'has space', value: 'x', description: '' },
            { name: 'tone', value: 'x', description: '' },
            { name: 'tone', value: 'y', description: '' },
          ],
        },
      },
      { profileIds: ['default'] },
    );
    expect(invalid.result.valid).toBe(false);
    expect(invalid.result.errors.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        'invalid_string_params_path',
        'invalid_string_params_name',
        'duplicate_string_params_name',
      ]),
    );
  });

  it('validates TypeScript script workers and rejects competing workers', () => {
    const base = {
      schema: 'agent/v1',
      id: 'script-agent',
      name: 'Script Agent',
      pass_method: 'ai_ready',
      inputs: [],
      script: {
        language: 'typescript',
        source: "export default async function (ctx) { await ctx.writeArtifact('artifacts/scripted.md', 'ok'); }",
      },
    } as const;
    const valid = validateAgent(base);
    expect(valid.result.valid).toBe(true);
    expect(valid.agent?.script?.language).toBe('typescript');

    const emptySource = validateAgent({
      ...base,
      script: { ...base.script, source: '   ' },
    });
    expect(emptySource.result.valid).toBe(false);
    expect(emptySource.result.errors.map((issue) => issue.code)).toContain(
      'script_source_missing',
    );

    const bothWorkers = validateAgent({
      ...base,
      ai: { agent: 'default', prompt: 'Draft it.' },
    });
    expect(bothWorkers.result.valid).toBe(false);
    expect(bothWorkers.result.errors.map((issue) => issue.code)).toContain('multiple_workers');

    const noOutputs = validateAgent({
      ...base,
    });
    expect(noOutputs.result.valid).toBe(true);
  });

  it('validates declared outputs and automation constraints', () => {
    const base = {
      schema: 'agent/v1',
      id: 'output-agent',
      name: 'Output Agent',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [{ path: 'artifacts/out.md', description: 'Result file' }],
      ai: { agent: 'default', prompt: 'Write the result to artifacts/out.md.' },
    } as const;
    const valid = validateAgent(base, { profileIds: ['default'] });
    expect(valid.result.valid).toBe(true);
    expect(valid.agent?.outputs).toEqual([
      { path: 'artifacts/out.md', description: 'Result file' },
    ]);

    const reserved = validateAgent(
      {
        ...base,
        outputs: [{ path: 'records/out.md', description: 'Reserved' }],
      },
      { profileIds: ['default'] },
    );
    expect(reserved.result.valid).toBe(false);
    expect(reserved.result.errors.map((issue) => issue.code)).toContain(
      'invalid_output_path',
    );

    const escaping = validateAgent(
      {
        ...base,
        outputs: [{ path: '../outside.md', description: 'Escaping' }],
      },
      { profileIds: ['default'] },
    );
    expect(escaping.result.valid).toBe(false);
    expect(escaping.result.errors.map((issue) => issue.code)).toContain(
      'invalid_output_path',
    );

    const human = validateAgent({
      schema: 'agent/v1',
      id: 'human-output',
      name: 'Human Output',
      pass_method: 'owner_submit',
      inputs: [],
      outputs: [{ path: 'artifacts/out.md', description: 'Human result' }],
    });
    expect(human.result.valid).toBe(false);
    expect(human.result.errors.map((issue) => issue.code)).toContain(
      'outputs_without_automation',
    );

    const script = validateAgent({
      schema: 'agent/v1',
      id: 'script-output',
      name: 'Script Output',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [{ path: 'artifacts/scripted.md', description: 'Script result' }],
      script: {
        language: 'typescript',
        source: "export default async function (ctx) { await ctx.writeArtifact('artifacts/scripted.md', 'ok'); }",
      },
    });
    expect(script.result.valid).toBe(true);
  });

  it('creates, updates with revision checks, and duplicates agents', async () => {
    const library = await setupLibrary();
    const created = await library.create({
      schema: 'agent/v1',
      id: 'tech-draft',
      name: 'Technical Draft',
      revision: 1,
      pass_method: 'ai_ready',
      inputs: [{ path: 'artifacts/prd.md', required: true }],
      ai: { agent: 'engineering', prompt: 'Draft the technical design.' },
    });
    expect(created.revision).toBe(1);

    const updated = await library.update(
      'tech-draft',
      { ...created, ai: { ...created.ai!, agent: 'default' } },
      1,
    );
    expect(updated.revision).toBe(2);
    expect(updated.ai?.agent).toBe('default');

    await expect(
      library.update('tech-draft', { ...updated, description: 'stale' }, 1),
    ).rejects.toMatchObject({ code: 'revision_conflict' });

    const duplicate = await library.duplicate('tech-draft', 'tech-draft-copy');
    expect(duplicate.id).toBe('tech-draft-copy');
    expect(duplicate.revision).toBe(1);
    expect(duplicate.name).toBe('Technical Draft (copy)');
  });


  it('generates ids from names, keeps ids immutable, and rejects duplicate names', async () => {
    const library = await setupLibrary();
    const created = await library.create({
      schema: 'agent/v1',
      name: 'Technical Draft',
      pass_method: 'owner_submit',
      inputs: [],
    });
    expect(created.id).toBe('technical-draft');
    expect(created.revision).toBe(1);

    await expect(
      library.create({
        schema: 'agent/v1',
        name: ' technical draft ',
        pass_method: 'owner_submit',
        inputs: [],
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    const unicode = await library.create({
      schema: 'agent/v1',
      name: '技术方案',
      pass_method: 'owner_submit',
      inputs: [],
    });
    expect(unicode.id).toMatch(/^agent-[0-9a-f]{6}$/);

    const renamed = await library.update(
      created.id,
      { ...created, name: 'Technical Draft Renamed' },
      created.revision,
    );
    expect(renamed.id).toBe('technical-draft');
    expect(renamed.name).toBe('Technical Draft Renamed');

    await expect(
      library.update(unicode.id, { ...unicode, name: 'Technical Draft Renamed' }, unicode.revision),
    ).rejects.toMatchObject({ code: 'bad_request' });

    const copy = await library.duplicate(created.id);
    expect(copy.id).toBe('technical-draft-renamed-copy');
    expect(copy.name).toBe('Technical Draft Renamed (copy)');
    const secondCopy = await library.duplicate(created.id);
    expect(secondCopy.name).toBe('Technical Draft Renamed (copy 2)');
  });

  it('deletes agents and does not reinstall a deleted built-in agent', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-agent-agents-'));
    dirs.push(dir);
    const library = new AgentLibrary({ dir, profileIds: () => ['default'] });
    await library.init();
    await library.delete('owner-submit', 2);
    await expect(library.get('owner-submit')).rejects.toMatchObject({ code: 'not_found' });
    await expect(library.delete('review', 99)).rejects.toMatchObject({
      code: 'revision_conflict',
    });

    const restarted = new AgentLibrary({ dir, profileIds: () => ['default'] });
    await restarted.init();
    const agents = await restarted.list();
    expect(agents.some((agent) => agent.id === 'owner-submit')).toBe(false);
    expect(agents.some((agent) => agent.id === 'review')).toBe(true);
  });
});
