import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeLibrary } from '../src/node-library.js';
import { validateNode } from '../src/node-definition.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function setupLibrary() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-node-nodes-'));
  dirs.push(dir);
  const library = new NodeLibrary({ dir, profileIds: () => ['default', 'engineering'] });
  await library.init();
  return library;
}

describe('reusable nodes', () => {
  it('installs built-in reusable nodes and lists them', async () => {
    const library = await setupLibrary();
    const nodes = await library.list();
    expect(nodes.map((node) => node.id)).toEqual(
      expect.arrayContaining(['owner-submit', 'ai-draft', 'review']),
    );
    const aiCard = nodes.find((node) => node.id === 'ai-draft');
    expect(aiCard?.hasAi).toBe(true);
    expect(aiCard?.defaultAgent).toBe('fake');
    expect(aiCard?.ai?.ask_user_level).toBe('medium');
  });

  it('validates the node-level agent question level', () => {
    const base = {
      schema: 'node/v1',
      id: 'question-node',
      name: 'Question Node',
      pass_method: 'ai_ready',
      inputs: [],
      ai: { agent: 'default', prompt: 'Draft it.', ask_user_level: 'high' },
    } as const;
    const valid = validateNode(base, { profileIds: ['default'] });
    expect(valid.result.valid).toBe(true);
    expect(valid.node?.ai?.ask_user_level).toBe('high');

    const invalid = validateNode(
      {
        ...base,
        ai: { ...base.ai, ask_user_level: 'sometimes' },
      },
      { profileIds: ['default'] },
    );
    expect(invalid.result.valid).toBe(false);
    expect(invalid.result.errors.map((issue) => issue.code)).toContain('schema');
  });

  it('validates local node rules and warns about unknown agent profiles', () => {
    const invalid = validateNode(
      {
        schema: 'node/v1',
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

    const arbitraryPaths = validateNode(
      {
        schema: 'node/v1',
        id: 'team-folders',
        name: 'Team Folders',
        pass_method: 'ai_ready',
        inputs: [{ path: 'teams/alpha/notes.md', required: true }],
        ai: { agent: 'default', prompt: 'Draft it.' },
      },
      { profileIds: ['default'] },
    );
    expect(arbitraryPaths.result.valid).toBe(true);

    const unknownAgent = validateNode(
      {
        schema: 'node/v1',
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

  it('validates push and pull transfer nodes', () => {
    const base = {
      schema: 'node/v1',
      id: 'publish',
      name: 'Publish',
      pass_method: 'ai_ready',
      inputs: [],
    } as const;
    const valid = validateNode({
      ...base,
      push: { source: 'artifacts/report/', target: 'shared/report/' },
    });
    expect(valid.result.valid).toBe(true);
    expect(valid.node?.push?.source).toBe('artifacts/report/');

    const invalid = validateNode({
      ...base,
      pass_method: 'owner_submit',
      push: { source: 'artifacts/report/', target: 'shared/report.md' },
    });
    expect(invalid.result.valid).toBe(false);
    expect(invalid.result.errors.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['transfer_kind_mismatch', 'transfer_pass_method']),
    );

    const notReady = validateNode({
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

  it('validates a node string-parameters file and entry names', () => {
    const base = {
      schema: 'node/v1',
      id: 'params-node',
      name: 'Params Node',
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
    const valid = validateNode(base, { profileIds: ['default'] });
    expect(valid.result.valid).toBe(true);
    expect(valid.node?.string_params?.entries[0]?.description).toBe('Tone of the document');

    const invalid = validateNode(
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
      schema: 'node/v1',
      id: 'script-node',
      name: 'Script Node',
      pass_method: 'ai_ready',
      inputs: [],
      script: {
        language: 'typescript',
        source: "export default async function (ctx) { await ctx.writeArtifact('artifacts/scripted.md', 'ok'); }",
      },
    } as const;
    const valid = validateNode(base);
    expect(valid.result.valid).toBe(true);
    expect(valid.node?.script?.language).toBe('typescript');

    const emptySource = validateNode({
      ...base,
      script: { ...base.script, source: '   ' },
    });
    expect(emptySource.result.valid).toBe(false);
    expect(emptySource.result.errors.map((issue) => issue.code)).toContain(
      'script_source_missing',
    );

    const bothWorkers = validateNode({
      ...base,
      ai: { agent: 'default', prompt: 'Draft it.' },
    });
    expect(bothWorkers.result.valid).toBe(false);
    expect(bothWorkers.result.errors.map((issue) => issue.code)).toContain('multiple_workers');

    const noOutputs = validateNode({
      ...base,
    });
    expect(noOutputs.result.valid).toBe(true);
  });

  it('validates declared outputs and automation constraints', () => {
    const base = {
      schema: 'node/v1',
      id: 'output-node',
      name: 'Output Node',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [{ path: 'artifacts/out.md', description: 'Result file' }],
      ai: { agent: 'default', prompt: 'Write the result to artifacts/out.md.' },
    } as const;
    const valid = validateNode(base, { profileIds: ['default'] });
    expect(valid.result.valid).toBe(true);
    expect(valid.node?.outputs).toEqual([
      { path: 'artifacts/out.md', description: 'Result file' },
    ]);

    const reserved = validateNode(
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

    const escaping = validateNode(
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

    const human = validateNode({
      schema: 'node/v1',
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

    const script = validateNode({
      schema: 'node/v1',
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

  it('creates, updates with revision checks, and duplicates nodes', async () => {
    const library = await setupLibrary();
    const created = await library.create({
      schema: 'node/v1',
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
      schema: 'node/v1',
      name: 'Technical Draft',
      pass_method: 'owner_submit',
      inputs: [],
    });
    expect(created.id).toBe('technical-draft');
    expect(created.revision).toBe(1);

    await expect(
      library.create({
        schema: 'node/v1',
        name: ' technical draft ',
        pass_method: 'owner_submit',
        inputs: [],
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    const unicode = await library.create({
      schema: 'node/v1',
      name: '技术方案',
      pass_method: 'owner_submit',
      inputs: [],
    });
    expect(unicode.id).toMatch(/^node-[0-9a-f]{6}$/);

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

  it('deletes nodes and does not reinstall a deleted built-in node', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-node-nodes-'));
    dirs.push(dir);
    const library = new NodeLibrary({ dir, profileIds: () => ['default'] });
    await library.init();
    await library.delete('owner-submit', 2);
    await expect(library.get('owner-submit')).rejects.toMatchObject({ code: 'not_found' });
    await expect(library.delete('review', 99)).rejects.toMatchObject({
      code: 'revision_conflict',
    });

    const restarted = new NodeLibrary({ dir, profileIds: () => ['default'] });
    await restarted.init();
    const nodes = await restarted.list();
    expect(nodes.some((node) => node.id === 'owner-submit')).toBe(false);
    expect(nodes.some((node) => node.id === 'review')).toBe(true);
  });
});
