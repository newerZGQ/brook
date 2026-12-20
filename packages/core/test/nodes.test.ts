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
    expect(aiCard?.outputs.length).toBeGreaterThan(0);
  });

  it('validates the node-level agent question level', () => {
    const base = {
      schema: 'node/v1',
      id: 'question-node',
      name: 'Question Node',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [{ path: 'artifacts/draft.md', required: true }],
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
        outputs: [],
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
        outputs: [{ path: 'teams/beta/draft.md', required: true }],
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
        outputs: [{ path: 'artifacts/draft.md', required: true }],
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
      outputs: [],
    } as const;
    const valid = validateNode({
      ...base,
      push: { source: 'artifacts/report/', target: 'shared/report/', retries: 0 },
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

  it('allows rework_carry only on outputs', () => {
    const base = {
      schema: 'node/v1',
      id: 'rework-node',
      name: 'Rework Node',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [
        { path: 'artifacts/draft.md', required: true },
        { path: 'artifacts/review.md', required: true, rework_carry: true },
      ],
      ai: { agent: 'default', prompt: 'Draft and review.' },
    } as const;
    const valid = validateNode(base, { profileIds: ['default'] });
    expect(valid.result.valid).toBe(true);
    expect(valid.node?.outputs[1]?.rework_carry).toBe(true);

    const invalid = validateNode(
      {
        ...base,
        inputs: [{ path: 'artifacts/input.md', required: true, rework_carry: true }],
      },
      { profileIds: ['default'] },
    );
    expect(invalid.result.valid).toBe(false);
    expect(invalid.result.errors.map((issue) => issue.code)).toContain('rework_carry_on_input');
  });

  it('validates TypeScript script workers and rejects competing workers', () => {
    const base = {
      schema: 'node/v1',
      id: 'script-node',
      name: 'Script Node',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [{ path: 'artifacts/scripted.md', required: true }],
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
      outputs: [],
    });
    expect(noOutputs.result.valid).toBe(true);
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
      outputs: [{ path: 'artifacts/design.md', required: true }],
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
      outputs: [],
    });
    expect(created.id).toBe('technical-draft');
    expect(created.revision).toBe(1);

    await expect(
      library.create({
        schema: 'node/v1',
        name: ' technical draft ',
        pass_method: 'owner_submit',
        inputs: [],
        outputs: [],
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    const unicode = await library.create({
      schema: 'node/v1',
      name: '技术方案',
      pass_method: 'owner_submit',
      inputs: [],
      outputs: [],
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
    await library.delete('owner-submit', 1);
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
