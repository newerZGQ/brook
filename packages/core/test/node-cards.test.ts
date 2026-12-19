import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeCardLibrary } from '../src/node-card-library.js';
import { validateNodeCard } from '../src/node-card.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function setupLibrary() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-node-cards-'));
  dirs.push(dir);
  const library = new NodeCardLibrary({ dir, profileIds: () => ['default', 'engineering'] });
  await library.init();
  return library;
}

describe('node card templates', () => {
  it('installs built-in reusable cards and lists them', async () => {
    const library = await setupLibrary();
    const cards = await library.list();
    expect(cards.map((card) => card.id)).toEqual(
      expect.arrayContaining(['owner-submit', 'ai-draft', 'review']),
    );
    const aiCard = cards.find((card) => card.id === 'ai-draft');
    expect(aiCard?.hasAi).toBe(true);
    expect(aiCard?.defaultAgent).toBe('fake');
    expect(aiCard?.ai?.ask_user_level).toBe('medium');
    expect(aiCard?.outputs.length).toBeGreaterThan(0);
  });

  it('validates the card-level agent question level', () => {
    const base = {
      schema: 'node-card/v1',
      id: 'question-card',
      name: 'Question Card',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [{ path: 'artifacts/draft.md', required: true }],
      ai: { agent: 'default', prompt: 'Draft it.', ask_user_level: 'high' },
    } as const;
    const valid = validateNodeCard(base, { profileIds: ['default'] });
    expect(valid.result.valid).toBe(true);
    expect(valid.card?.ai?.ask_user_level).toBe('high');

    const invalid = validateNodeCard(
      {
        ...base,
        ai: { ...base.ai, ask_user_level: 'sometimes' },
      },
      { profileIds: ['default'] },
    );
    expect(invalid.result.valid).toBe(false);
    expect(invalid.result.errors.map((issue) => issue.code)).toContain('schema');
  });

  it('validates local card rules and warns about unknown agent profiles', () => {
    const invalid = validateNodeCard(
      {
        schema: 'node-card/v1',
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
      expect.arrayContaining(['invalid_input_path', 'ai_ready_without_ai', 'ai_ready_without_required_output']),
    );

    const arbitraryPaths = validateNodeCard(
      {
        schema: 'node-card/v1',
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

    const unknownAgent = validateNodeCard(
      {
        schema: 'node-card/v1',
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

  it('allows rework_carry only on outputs', () => {
    const base = {
      schema: 'node-card/v1',
      id: 'rework-card',
      name: 'Rework Card',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [
        { path: 'artifacts/draft.md', required: true },
        { path: 'artifacts/review.md', required: true, rework_carry: true },
      ],
      ai: { agent: 'default', prompt: 'Draft and review.' },
    } as const;
    const valid = validateNodeCard(base, { profileIds: ['default'] });
    expect(valid.result.valid).toBe(true);
    expect(valid.card?.outputs[1]?.rework_carry).toBe(true);

    const invalid = validateNodeCard(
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
      schema: 'node-card/v1',
      id: 'script-card',
      name: 'Script Card',
      pass_method: 'ai_ready',
      inputs: [],
      outputs: [{ path: 'artifacts/scripted.md', required: true }],
      script: {
        language: 'typescript',
        source: "export default async function (ctx) { await ctx.writeArtifact('artifacts/scripted.md', 'ok'); }",
      },
    } as const;
    const valid = validateNodeCard(base);
    expect(valid.result.valid).toBe(true);
    expect(valid.card?.script?.language).toBe('typescript');

    const emptySource = validateNodeCard({
      ...base,
      script: { ...base.script, source: '   ' },
    });
    expect(emptySource.result.valid).toBe(false);
    expect(emptySource.result.errors.map((issue) => issue.code)).toContain(
      'script_source_missing',
    );

    const bothWorkers = validateNodeCard({
      ...base,
      ai: { agent: 'default', prompt: 'Draft it.' },
    });
    expect(bothWorkers.result.valid).toBe(false);
    expect(bothWorkers.result.errors.map((issue) => issue.code)).toContain('multiple_workers');

    const noOutputs = validateNodeCard({
      ...base,
      outputs: [],
    });
    expect(noOutputs.result.valid).toBe(false);
    expect(noOutputs.result.errors.map((issue) => issue.code)).toContain(
      'script_without_output',
    );
  });

  it('creates, updates with revision checks, and duplicates cards', async () => {
    const library = await setupLibrary();
    const created = await library.create({
      schema: 'node-card/v1',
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

  it('deletes cards and does not reinstall a deleted built-in card', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-node-cards-'));
    dirs.push(dir);
    const library = new NodeCardLibrary({ dir, profileIds: () => ['default'] });
    await library.init();
    await library.delete('owner-submit', 1);
    await expect(library.get('owner-submit')).rejects.toMatchObject({ code: 'not_found' });
    await expect(library.delete('review', 99)).rejects.toMatchObject({
      code: 'revision_conflict',
    });

    const restarted = new NodeCardLibrary({ dir, profileIds: () => ['default'] });
    await restarted.init();
    const cards = await restarted.list();
    expect(cards.some((card) => card.id === 'owner-submit')).toBe(false);
    expect(cards.some((card) => card.id === 'review')).toBe(true);
  });
});
