import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { seedAgentSkills } from '../src/conversation-skills.js';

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
});
