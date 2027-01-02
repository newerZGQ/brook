import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_SKILLS, seedAgentSkills } from '../src/conversation-skills.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

const LEGACY_CORE = `# Brook core

You are Brook's operator assistant. You help the owner author Brook libraries and operate
existing Brook projects through the brook tools. In some runtimes a tool name is displayed
with an MCP prefix such as \`mcp__brook__brook_get\`; it is the same brook_get tool.

Rules:
- All persistent edits go through brook tools.
`;

describe('seedAgentSkills', () => {
  it('forbids changing repository code or Git state from the core guide', () => {
    const core = AGENT_SKILLS.find((skill) => skill.id === 'brook-core');
    expect(core?.content).toContain('never changes repository code or Git state');
    expect(core?.content).toContain('no branch switching');
    expect(core?.content).toContain('worktree creation');
    expect(core?.content).toContain('`quick-change`');
  });

  it('documents temporary workflow variants in the start guide and the dedicated skill', () => {
    const start = AGENT_SKILLS.find((skill) => skill.id === 'brook-start-workflow');
    expect(start?.content).toContain('brook_workflow_variant');
    expect(start?.content).toContain('brook_save_variant_as_workflow');
    expect(start?.content).toContain('variantId');
    expect(start?.content).toContain('confirmGateChange');
    expect(start?.content).toContain('diff.summary');
    const variant = AGENT_SKILLS.find((skill) => skill.id === 'brook-workflow-variant');
    expect(variant?.name).toBe('Temporary workflow variant');
    expect(variant?.content).toContain('When to use a variant vs. save as a new workflow');
    expect(variant?.content).toContain('brook_workflow_variant');
    expect(variant?.content).toContain('brook_project_start({variantId');
    expect(variant?.content).toContain('brook_save_variant_as_workflow');
    expect(variant?.content).toContain('confirmGateChange');
    expect(variant?.content).toContain('diff.summary');
  });

  it('seeds the new variant skill without overwriting existing skill files (AC-31)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'brook-agent-skills-'));
    dirs.push(dir);
    await fs.mkdir(path.join(dir, 'agent-skills'), { recursive: true });
    const customStart = '# My custom start guide\n\nDo it my way.\n';
    await fs.writeFile(path.join(dir, 'agent-skills', 'brook-start-workflow.md'), customStart);

    await seedAgentSkills(dir);

    expect(
      await fs.readFile(path.join(dir, 'agent-skills', 'brook-start-workflow.md'), 'utf8'),
    ).toBe(customStart);
    const variantSkill = await fs.readFile(
      path.join(dir, 'agent-skills', 'brook-workflow-variant.md'),
      'utf8',
    );
    expect(variantSkill).toContain('# Temporary workflow variant');
    expect(variantSkill).toContain('brook_workflow_variant');
  });

  it('documents pause/resume and the no-delete policy in the operate-project guide', () => {
    const guide = AGENT_SKILLS.find((skill) => skill.id === 'brook-operate-project');
    expect(guide?.content).toContain('`pause` and `resume` are project actions');
    expect(guide?.content).toContain('You may NOT delete a project from a conversation');
  });

  it('documents the coordinator completion gate and owner gate actions', () => {
    const author = AGENT_SKILLS.find((skill) => skill.id === 'brook-author-workflow');
    expect(author?.content).toContain('coordinator.gate');
    expect(author?.content).toContain('max_returns');
    expect(author?.content).toContain('"action":"proceed"');
    expect(author?.content).toContain('workflow.maxLoopCount');
    const operate = AGENT_SKILLS.find((skill) => skill.id === 'brook-operate-project');
    expect(operate?.content).toContain('accept-gate');
    expect(operate?.content).toContain('reopen-gate');
    expect(operate?.content).toContain('stop-gate');
    expect(operate?.content).toContain('gate_consultations');
    const examples = AGENT_SKILLS.find((skill) => skill.id === 'brook-asset-examples');
    expect(examples?.content).toContain('"gate": { "enabled": true, "max_returns": 3 }');
  });

  it('migrates the old default core intro while preserving custom rules', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'brook-agent-skills-'));
    dirs.push(dir);
    await fs.mkdir(path.join(dir, 'agent-skills'), { recursive: true });
    await fs.writeFile(path.join(dir, 'agent-skills', 'brook-core.md'), LEGACY_CORE);

    await seedAgentSkills(dir);

    const content = await fs.readFile(path.join(dir, 'agent-skills', 'brook-core.md'), 'utf8');
    expect(content).toContain('# Brook core rules');
    expect(content).toContain('You operate this Brook instance through the brook tools.');
    expect(content).not.toContain("You are Brook's operator assistant");
    expect(content).toContain('All persistent edits go through brook tools.');
  });

  it('leaves an owner-customized core guide untouched', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'brook-agent-skills-custom-'));
    dirs.push(dir);
    await fs.mkdir(path.join(dir, 'agent-skills'), { recursive: true });
    const custom = '# My custom core\n\nKeep this exact opening.\n';
    await fs.writeFile(path.join(dir, 'agent-skills', 'brook-core.md'), custom);

    await seedAgentSkills(dir);

    expect(await fs.readFile(path.join(dir, 'agent-skills', 'brook-core.md'), 'utf8')).toBe(custom);
  });

  it('seeds the start-workflow guide for new and existing app-data', async () => {
    expect(AGENT_SKILLS.some((skill) => skill.id === 'brook-start-workflow')).toBe(true);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'brook-agent-skills-start-'));
    dirs.push(dir);
    await fs.mkdir(path.join(dir, 'agent-skills'), { recursive: true });
    // Simulate an existing installation with a customized core guide.
    const custom = '# My custom core\n';
    await fs.writeFile(path.join(dir, 'agent-skills', 'brook-core.md'), custom);

    await seedAgentSkills(dir);

    const guide = await fs.readFile(
      path.join(dir, 'agent-skills', 'brook-start-workflow.md'),
      'utf8',
    );
    expect(guide).toContain('brook_workflow_candidates');
    expect(guide).toContain('brook_project_start');
    expect(guide).toContain('brook_recommend_workflow');
    expect(guide).toContain('brook_bind_target');
    expect(guide).toContain('inputs/requirement-notes.md');
    expect(guide).toContain('Do not create a project or write files in that turn');
    expect(guide).toContain('overwrite: true');
    expect(guide).toContain('Never call submit, approve, reject or answer-question');
    expect(await fs.readFile(path.join(dir, 'agent-skills', 'brook-core.md'), 'utf8')).toBe(custom);
  });
});
