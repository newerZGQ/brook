import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyAssetProposals,
  diffAssetValues,
  dryRunAssetProposals,
  parseAssetProposalPackage,
  type AssetProposalEntry,
} from '../src/asset-proposal-apply.js';
import { AgentLibrary } from '../src/agent-library.js';
import { badRequest } from '../src/errors.js';
import { SkillLibrary } from '../src/skill-library.js';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

interface WorkspaceFixture {
  root: string;
  skillsDir: string;
  agentsDir: string;
}

async function createWorkspace(): Promise<WorkspaceFixture> {
  const root = await tempDir('brook-proposal-');
  const skillsDir = path.join(root, 'skills');
  const agentsDir = path.join(root, 'agents');
  await fs.mkdir(skillsDir, { recursive: true });
  await fs.mkdir(agentsDir, { recursive: true });
  return { root, skillsDir, agentsDir };
}

function skillValue(
  id: string,
  revision: number,
  instructions: string,
): Record<string, unknown> {
  return {
    schema: 'skill/v1',
    id,
    name: `Skill ${id}`,
    revision,
    description: `desc ${id}`,
    instructions,
  };
}

function agentValue(
  id: string,
  revision: number,
  prompt: string,
): Record<string, unknown> {
  return {
    schema: 'agent/v1',
    id,
    name: `Agent ${id}`,
    revision,
    description: `desc ${id}`,
    pass_method: 'ai_ready',
    inputs: [],
    outputs: [],
    ai: { agent: 'fake', prompt },
  };
}

async function writeAssetYaml(filePath: string, value: unknown): Promise<void> {
  await fs.writeFile(filePath, YAML.stringify(value), 'utf8');
}

async function writeSkill(ws: WorkspaceFixture, value: Record<string, unknown>): Promise<string> {
  const file = path.join(ws.skillsDir, `${String(value.id)}.yaml`);
  await writeAssetYaml(file, value);
  return file;
}

async function writeAgent(ws: WorkspaceFixture, value: Record<string, unknown>): Promise<string> {
  const file = path.join(ws.agentsDir, `${String(value.id)}.yaml`);
  await writeAssetYaml(file, value);
  return file;
}

async function writePatchPackage(
  dir: string,
  proposals: Array<Record<string, unknown>>,
): Promise<string> {
  const file = path.join(dir, 'asset-patches.json');
  await fs.writeFile(
    file,
    `${JSON.stringify({ generated_at: '2027-01-01T08:18:08.972Z', proposals }, null, 2)}\n`,
    'utf8',
  );
  return file;
}

function skillProposal(
  propId: string,
  id: string,
  baseRevision: number,
  value: Record<string, unknown>,
): Record<string, unknown> {
  return {
    prop_id: propId,
    kind: 'skills',
    id,
    revision: baseRevision,
    action: 'update',
    evidence: ['RETRO-1'],
    value,
  };
}

function agentProposal(
  propId: string,
  id: string,
  baseRevision: number,
  value: Record<string, unknown>,
): Record<string, unknown> {
  return {
    prop_id: propId,
    kind: 'agents',
    id,
    revision: baseRevision,
    action: 'update',
    evidence: ['RETRO-1'],
    value,
  };
}

async function snapshotTree(
  dir: string,
): Promise<Record<string, { content: string; mtimeMs: number }>> {
  const out: Record<string, { content: string; mtimeMs: number }> = {};
  async function walk(current: string): Promise<void> {
    const entries = (await fs.readdir(current, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else {
        const stat = await fs.stat(full);
        out[path.relative(dir, full).split(path.sep).join('/')] = {
          content: await fs.readFile(full, 'utf8'),
          mtimeMs: stat.mtimeMs,
        };
      }
    }
  }
  await walk(dir);
  return out;
}

/** Relative paths of every entry (directories end with `/`), sorted. */
async function snapshotTreeEntries(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(current: string): Promise<void> {
    const entries = (await fs.readdir(current, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        out.push(`${rel}/`);
        await walk(full);
      } else {
        out.push(rel);
      }
    }
  }
  await walk(dir);
  return out;
}

describe('asset proposal dry-run', () => {
  it('reports field-level changes for skills and agents without writing any file', async () => {
    const ws = await createWorkspace();
    const oldInstructions = 'short instructions';
    const newInstructions = `${oldInstructions} plus a much longer body of instructions`;
    const oldPrompt = 'old prompt';
    const newPrompt = `${oldPrompt} with extra review steps and a detailed, explicit checklist`;
    await writeSkill(ws, skillValue('tech-design-review', 1, oldInstructions));
    await writeAgent(ws, agentValue('tech-design-reviewer', 1, oldPrompt));
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal(
        'PROP-1',
        'tech-design-review',
        1,
        skillValue('tech-design-review', 1, newInstructions),
      ),
      agentProposal(
        'PROP-6',
        'tech-design-reviewer',
        1,
        agentValue('tech-design-reviewer', 1, newPrompt),
      ),
    ]);
    const before = await snapshotTree(ws.root);

    const report = await dryRunAssetProposals({
      patchSource,
      workspaceRoot: ws.root,
    });

    expect(report.mode).toBe('dry-run');
    expect(report.proposals_total).toBe(2);
    expect(report.applicable_count).toBe(2);
    expect(report.not_applicable_count).toBe(0);
    expect(report.items.map((item) => item.prop_id)).toEqual(['PROP-1', 'PROP-6']);
    expect(report.items[0]).toMatchObject({
      kind: 'skills',
      id: 'tech-design-review',
      current_revision: 1,
      base_revision: 1,
      revision_matches: true,
      applicable: true,
      selected: true,
      reasons: [],
    });
    expect(report.items[0].changes).toEqual([
      {
        field: 'instructions',
        kind: 'changed',
        summary: `${oldInstructions.length} → ${newInstructions.length} 字符`,
      },
    ]);
    expect(report.items[1].changes).toEqual([
      {
        field: 'ai.prompt',
        kind: 'changed',
        summary: `${oldPrompt.length} → ${newPrompt.length} 字符`,
      },
    ]);

    const after = await snapshotTree(ws.root);
    expect(after).toEqual(before);
    await expect(fs.access(path.join(ws.root, 'asset-proposals'))).rejects.toThrow();
  });

  it('previews a six-proposal package matching the library revisions', async () => {
    const ws = await createWorkspace();
    const targets = [
      ['PROP-1', 'skills', 'tech-design-review', 1],
      ['PROP-2', 'skills', 'implement-from-design', 3],
      ['PROP-3', 'skills', 'implement-from-request', 1],
      ['PROP-4', 'skills', 'tech-design-code-aware', 1],
      ['PROP-5', 'skills', 'ui-spec-review', 1],
      ['PROP-6', 'agents', 'tech-design-reviewer', 1],
    ] as const;
    const proposals: Array<Record<string, unknown>> = [];
    for (const [propId, kind, id, revision] of targets) {
      if (kind === 'skills') {
        await writeSkill(ws, skillValue(id, revision, `old ${id}`));
        proposals.push(
          skillProposal(propId, id, revision, skillValue(id, revision, `new ${id} body`)),
        );
      } else {
        await writeAgent(ws, agentValue(id, revision, `old ${id}`));
        proposals.push(
          agentProposal(propId, id, revision, agentValue(id, revision, `new ${id} prompt`)),
        );
      }
    }
    const patchSource = await writePatchPackage(ws.root, proposals);

    const report = await dryRunAssetProposals({ patchSource, workspaceRoot: ws.root });

    expect(report.items).toHaveLength(6);
    expect(report.items.map((item) => [item.prop_id, item.kind, item.id])).toEqual(
      targets.map(([propId, kind, id]) => [propId, kind, id]),
    );
    expect(report.items.every((item) => item.applicable)).toBe(true);
    expect(report.items.every((item) => item.revision_matches)).toBe(true);
    expect(report.items.map((item) => item.current_revision)).toEqual([1, 3, 1, 1, 1, 1]);
    expect(report.items.map((item) => item.base_revision)).toEqual([1, 3, 1, 1, 1, 1]);
  });

  it('marks unselected proposals as not selected in the report', async () => {
    const ws = await createWorkspace();
    await writeSkill(ws, skillValue('a', 1, 'old a'));
    await writeSkill(ws, skillValue('b', 1, 'old b'));
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal('PROP-1', 'a', 1, skillValue('a', 1, 'new a content')),
      skillProposal('PROP-2', 'b', 1, skillValue('b', 1, 'new b content')),
    ]);

    const report = await dryRunAssetProposals({
      patchSource,
      workspaceRoot: ws.root,
      propIds: ['PROP-2'],
    });

    expect(report.not_selected).toEqual(['PROP-1']);
    expect(report.items.map((item) => [item.prop_id, item.selected])).toEqual([
      ['PROP-1', false],
      ['PROP-2', true],
    ]);
  });

  it('keeps a missing skills directory missing (strictly read-only, no ensureDir)', async () => {
    const root = await tempDir('brook-proposal-readonly-');
    const agentsDir = path.join(root, 'agents');
    await fs.mkdir(agentsDir, { recursive: true });
    await writeAssetYaml(path.join(agentsDir, 'reviewer.yaml'), agentValue('reviewer', 1, 'old'));
    const packageDir = await tempDir('brook-proposal-pkg-');
    const patchSource = await writePatchPackage(packageDir, [
      skillProposal('PROP-1', 'ghost-skill', 1, skillValue('ghost-skill', 1, 'body')),
      agentProposal('PROP-2', 'reviewer', 1, agentValue('reviewer', 1, 'new prompt')),
    ]);
    const before = await snapshotTreeEntries(root);
    expect(before).toEqual(['agents/', 'agents/reviewer.yaml']);

    const report = await dryRunAssetProposals({ patchSource, workspaceRoot: root });

    expect(await snapshotTreeEntries(root)).toEqual(before);
    expect(await fs.readdir(root)).toEqual(['agents']);
    expect(report.items[0].applicable).toBe(false);
    expect(report.items[0].reasons.join(' ')).toMatch(
      /target asset not found in library: skills\/ghost-skill/,
    );
    expect(report.items[1].applicable).toBe(true);
  });

  it('flags values the write path rejects: blank instructions, blank name, duplicate names', async () => {
    const ws = await createWorkspace();
    await writeSkill(ws, skillValue('a', 1, 'old a'));
    await writeSkill(ws, { ...skillValue('b', 1, 'old b'), name: 'Taken Name' });
    await writeAgent(ws, { ...agentValue('reviewer', 1, 'old'), name: 'Agent Taken' });
    await writeAgent(ws, { ...agentValue('other', 1, 'old'), name: 'Other Agent' });
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal('PROP-1', 'a', 1, skillValue('a', 1, '   ')),
      skillProposal('PROP-2', 'a', 1, { ...skillValue('a', 1, 'new body'), name: '   ' }),
      skillProposal('PROP-3', 'a', 1, { ...skillValue('a', 1, 'new body'), name: 'Taken Name' }),
      agentProposal('PROP-4', 'reviewer', 1, {
        ...agentValue('reviewer', 1, 'new prompt'),
        name: 'Other Agent',
      }),
    ]);
    const before = await snapshotTree(ws.root);

    const report = await dryRunAssetProposals({ patchSource, workspaceRoot: ws.root });

    expect(report.applicable_count).toBe(0);
    expect(report.items.map((item) => item.applicable)).toEqual([false, false, false, false]);
    expect(report.items[0].reasons.join(' ')).toMatch(/skill instructions must not be empty/);
    expect(report.items[1].reasons.join(' ')).toMatch(/proposal value is invalid/);
    expect(report.items[2].reasons.join(' ')).toMatch(/skill name already exists: Taken Name/);
    expect(report.items[3].reasons.join(' ')).toMatch(/agent name already exists: Other Agent/);
    expect(await snapshotTree(ws.root)).toEqual(before);

    const applied = await applyAssetProposals({
      patchSource,
      workspaceRoot: ws.root,
      now: () => '2027-01-02T05:40:00.000Z',
    });
    expect(applied.applied_count).toBe(0);
    expect(applied.rejected_count).toBe(4);
    expect(applied.failed_count).toBe(0);
    await expect(fs.access(path.join(ws.root, 'asset-proposals'))).rejects.toThrow();
  });

  it('does not select everything when propIds is an explicit empty array', async () => {
    const ws = await createWorkspace();
    await writeSkill(ws, skillValue('a', 1, 'old a'));
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal('PROP-1', 'a', 1, skillValue('a', 1, 'new a body')),
    ]);

    await expect(
      dryRunAssetProposals({ patchSource, workspaceRoot: ws.root, propIds: [] }),
    ).rejects.toThrow(/no proposal id selected/);
    await expect(
      applyAssetProposals({
        patchSource,
        workspaceRoot: ws.root,
        propIds: [],
        now: () => '2027-01-02T05:45:00.000Z',
      }),
    ).rejects.toThrow(/no proposal id selected/);
    const after = await new SkillLibrary({ dir: ws.skillsDir }).get('a');
    expect(after.revision).toBe(1);
    await expect(fs.access(path.join(ws.root, 'asset-proposals'))).rejects.toThrow();
  });
});

describe('asset proposal apply', () => {
  it('applies one selected proposal: revision +1, content equals value, backup and log exist', async () => {
    const ws = await createWorkspace();
    const oldSkill = skillValue('tech-design-review', 1, 'old instructions');
    const newSkill = skillValue('tech-design-review', 1, 'new instructions with more detail');
    const oldAgent = agentValue('tech-design-reviewer', 1, 'old prompt');
    await writeSkill(ws, oldSkill);
    await writeAgent(ws, oldAgent);
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal('PROP-1', 'tech-design-review', 1, newSkill),
      agentProposal(
        'PROP-6',
        'tech-design-reviewer',
        1,
        agentValue('tech-design-reviewer', 1, 'new prompt'),
      ),
    ]);

    const report = await applyAssetProposals({
      patchSource,
      workspaceRoot: ws.root,
      propIds: ['PROP-1'],
      appliedBy: 'local-owner',
      now: () => '2027-01-02T05:00:00.000Z',
    });

    expect(report.mode).toBe('apply');
    expect(report.applied_count).toBe(1);
    expect(report.rejected_count).toBe(0);
    expect(report.failed_count).toBe(0);
    expect(report.not_selected).toEqual(['PROP-6']);
    expect(report.items[0].status).toBe('applied');
    expect(report.items[0].to_revision).toBe(2);
    expect(report.items[1].status).toBe('not_selected');

    const updatedSkill = await new SkillLibrary({ dir: ws.skillsDir }).get('tech-design-review');
    expect(updatedSkill.revision).toBe(2);
    expect(updatedSkill.instructions).toBe('new instructions with more detail');
    expect(updatedSkill).toMatchObject({ ...newSkill, revision: 2 });

    const untouchedAgent = await new AgentLibrary({ dir: ws.agentsDir }).get(
      'tech-design-reviewer',
    );
    expect(untouchedAgent.revision).toBe(1);
    expect(untouchedAgent.ai?.prompt).toBe('old prompt');

    const backupPath = report.items[0].backup_path;
    expect(backupPath).toBeTruthy();
    expect(backupPath?.startsWith(path.join(ws.root, 'asset-proposals', 'backups'))).toBe(true);
    const backup = YAML.parse(await fs.readFile(backupPath as string, 'utf8'));
    expect(backup).toEqual(oldSkill);

    const logPath = path.join(ws.root, 'asset-proposals', 'applied.jsonl');
    expect(report.applied_log).toBe(logPath);
    const lines = (await fs.readFile(logPath, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      prop_id: 'PROP-1',
      kind: 'skills',
      id: 'tech-design-review',
      from_revision: 1,
      to_revision: 2,
      at: '2027-01-02T05:00:00.000Z',
      patch_source: path.resolve(patchSource),
      backup_path: backupPath,
      applied_by: 'local-owner',
    });
  });

  it('appends to applied.jsonl across runs without rewriting earlier lines', async () => {
    const ws = await createWorkspace();
    await writeSkill(ws, skillValue('a', 1, 'old a'));
    await writeAgent(ws, agentValue('b', 1, 'old b'));
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal('PROP-1', 'a', 1, skillValue('a', 1, 'new a body')),
      agentProposal('PROP-2', 'b', 1, agentValue('b', 1, 'new b prompt')),
    ]);
    let tick = 0;
    const now = () => `2027-01-02T05:00:0${tick++}.000Z`;

    const first = await applyAssetProposals({
      patchSource,
      workspaceRoot: ws.root,
      propIds: ['PROP-1'],
      appliedBy: 'owner',
      now,
    });
    expect(first.applied_count).toBe(1);
    const logPath = path.join(ws.root, 'asset-proposals', 'applied.jsonl');
    const firstLine = (await fs.readFile(logPath, 'utf8')).trim();
    expect(firstLine.split('\n')).toHaveLength(1);

    const second = await applyAssetProposals({
      patchSource,
      workspaceRoot: ws.root,
      propIds: ['PROP-2'],
      appliedBy: 'owner',
      now,
    });
    expect(second.applied_count).toBe(1);
    const lines = (await fs.readFile(logPath, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(firstLine);
    const firstRecord = JSON.parse(lines[0]);
    const secondRecord = JSON.parse(lines[1]);
    expect(firstRecord.prop_id).toBe('PROP-1');
    expect(secondRecord.prop_id).toBe('PROP-2');
    expect(secondRecord.kind).toBe('agents');
    expect(secondRecord.from_revision).toBe(1);
    expect(secondRecord.to_revision).toBe(2);
    const updatedAgent = await new AgentLibrary({ dir: ws.agentsDir }).get('b');
    expect(updatedAgent.revision).toBe(2);
    expect(updatedAgent.ai?.prompt).toBe('new b prompt');
  });

  it('rejects a proposal whose base revision does not match and leaves it untouched', async () => {
    const ws = await createWorkspace();
    const conflictFile = await writeSkill(ws, skillValue('a', 1, 'library current a'));
    await writeSkill(ws, skillValue('b', 1, 'old b'));
    const patchSource = await writePatchPackage(ws.root, [
      // Library is at revision 1; this proposal claims base revision 2.
      skillProposal('PROP-1', 'a', 2, skillValue('a', 2, 'proposed a rewrite')),
      skillProposal('PROP-2', 'b', 1, skillValue('b', 1, 'new b content')),
    ]);
    const frozenBefore = await fs.readFile(conflictFile, 'utf8');
    const statBefore = await fs.stat(conflictFile);

    const report = await applyAssetProposals({
      patchSource,
      workspaceRoot: ws.root,
      appliedBy: 'owner',
      now: () => '2027-01-02T05:10:00.000Z',
    });

    expect(report.applied_count).toBe(1);
    expect(report.rejected_count).toBe(1);
    expect(report.failed_count).toBe(0);
    expect(report.items[0].status).toBe('rejected');
    expect(report.items[0].applicable).toBe(false);
    expect(report.items[0].reasons.join(' ')).toMatch(/revision conflict/);
    expect(report.items[0].reasons.join(' ')).toMatch(/revision 1/);
    expect(report.items[0].reasons.join(' ')).toMatch(/revision 2/);
    expect(report.items[0].error).toMatch(/revision conflict/);

    const conflictAfter = await fs.readFile(conflictFile, 'utf8');
    const statAfter = await fs.stat(conflictFile);
    expect(conflictAfter).toBe(frozenBefore);
    expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs);
    const stillOriginal = await new SkillLibrary({ dir: ws.skillsDir }).get('a');
    expect(stillOriginal.revision).toBe(1);
    expect(stillOriginal.instructions).toBe('library current a');

    expect(report.items[1].status).toBe('applied');
    const updatedB = await new SkillLibrary({ dir: ws.skillsDir }).get('b');
    expect(updatedB.revision).toBe(2);
    expect(updatedB.instructions).toBe('new b content');

    const backupDir = path.join(ws.root, 'asset-proposals', 'backups');
    expect((await fs.readdir(backupDir)).length).toBe(1);
    const lines = (
      await fs.readFile(path.join(ws.root, 'asset-proposals', 'applied.jsonl'), 'utf8')
    )
      .trim()
      .split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).prop_id).toBe('PROP-2');
  });

  it('reports a missing target asset clearly and does not guess or write', async () => {
    const ws = await createWorkspace();
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal('PROP-1', 'ghost-skill', 1, skillValue('ghost-skill', 1, 'body')),
    ]);
    const before = await snapshotTree(ws.root);

    const report = await applyAssetProposals({
      patchSource,
      workspaceRoot: ws.root,
      now: () => '2027-01-02T05:20:00.000Z',
    });

    expect(report.items[0].status).toBe('rejected');
    expect(report.items[0].current_revision).toBeNull();
    expect(report.items[0].reasons.join(' ')).toMatch(
      /target asset not found in library: skills\/ghost-skill/,
    );
    expect(report.applied_count).toBe(0);
    expect(await snapshotTree(ws.root)).toEqual(before);
  });

  it('rejects an invalid proposal value without touching the library file', async () => {
    const ws = await createWorkspace();
    const file = await writeSkill(ws, skillValue('a', 1, 'old content'));
    const before = await fs.readFile(file, 'utf8');
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal('PROP-1', 'a', 1, skillValue('a', 1, '')),
    ]);

    const report = await applyAssetProposals({
      patchSource,
      workspaceRoot: ws.root,
      now: () => '2027-01-02T05:25:00.000Z',
    });

    expect(report.items[0].status).toBe('rejected');
    expect(report.items[0].reasons.join(' ')).toMatch(/proposal value is invalid/);
    expect(await fs.readFile(file, 'utf8')).toBe(before);
    await expect(fs.access(path.join(ws.root, 'asset-proposals'))).rejects.toThrow();
  });

  it('rejects an unknown selected proposal id before writing anything', async () => {
    const ws = await createWorkspace();
    await writeSkill(ws, skillValue('a', 1, 'old'));
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal('PROP-1', 'a', 1, skillValue('a', 1, 'new body')),
    ]);

    await expect(
      applyAssetProposals({
        patchSource,
        workspaceRoot: ws.root,
        propIds: ['PROP-9'],
      }),
    ).rejects.toThrow(/unknown proposal id\(s\) in selection: PROP-9/);
    await expect(fs.access(path.join(ws.root, 'asset-proposals'))).rejects.toThrow();
  });

  it('removes the backup when the library update throws after the copy', async () => {
    const ws = await createWorkspace();
    await writeSkill(ws, skillValue('a', 1, 'old a'));
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal('PROP-1', 'a', 1, skillValue('a', 1, 'new a body')),
    ]);
    const spy = vi
      .spyOn(SkillLibrary.prototype, 'update')
      .mockRejectedValueOnce(badRequest('simulated write failure'));
    try {
      const report = await applyAssetProposals({
        patchSource,
        workspaceRoot: ws.root,
        now: () => '2027-01-02T05:35:00.000Z',
      });

      expect(report.applied_count).toBe(0);
      expect(report.failed_count).toBe(1);
      expect(report.items[0].status).toBe('failed');
      expect(report.items[0].error).toMatch(/simulated write failure/);
      const backupDir = path.join(ws.root, 'asset-proposals', 'backups');
      expect(await fs.readdir(backupDir)).toEqual([]);
      await expect(
        fs.access(path.join(ws.root, 'asset-proposals', 'applied.jsonl')),
      ).rejects.toThrow();
      const skill = await new SkillLibrary({ dir: ws.skillsDir }).get('a');
      expect(skill.revision).toBe(1);
      expect(skill.instructions).toBe('old a');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('asset proposal package validation', () => {
  const baseValue = skillValue('a', 1, 'body');

  it('rejects malformed packages with entry-specific messages', () => {
    expect(() => parseAssetProposalPackage(null)).toThrow(/must be a JSON object/);
    expect(() => parseAssetProposalPackage({})).toThrow(/missing a proposals array/);
    expect(() =>
      parseAssetProposalPackage({
        proposals: [{ kind: 'skills', id: 'a', revision: 1, action: 'update', value: baseValue }],
      }),
    ).toThrow(/missing prop_id/);
    expect(() =>
      parseAssetProposalPackage({
        proposals: [
          { prop_id: 'PROP-1', kind: 'workflows', id: 'a', revision: 1, action: 'update', value: baseValue },
        ],
      }),
    ).toThrow(/unknown kind "workflows"; expected "skills" or "agents"/);
    expect(() =>
      parseAssetProposalPackage({
        proposals: [
          { prop_id: 'PROP-1', kind: 'skills', id: 'a', revision: 1, action: 'create', value: baseValue },
        ],
      }),
    ).toThrow(/unsupported action "create"; only "update" is supported/);
    expect(() =>
      parseAssetProposalPackage({
        proposals: [
          { prop_id: 'PROP-1', kind: 'skills', id: 'a', revision: 0, action: 'update', value: baseValue },
        ],
      }),
    ).toThrow(/invalid revision 0/);
    expect(() =>
      parseAssetProposalPackage({
        proposals: [
          { prop_id: 'PROP-1', kind: 'skills', id: 'a', revision: 1, action: 'update' },
        ],
      }),
    ).toThrow(/missing a value object/);
    expect(() =>
      parseAssetProposalPackage({
        proposals: [
          { prop_id: 'PROP-1', kind: 'skills', id: '../escape', revision: 1, action: 'update', value: baseValue },
        ],
      }),
    ).toThrow(/invalid id/);
    expect(() =>
      parseAssetProposalPackage({
        proposals: [
          { prop_id: 'PROP-1', kind: 'skills', id: 'a', revision: 1, action: 'update', value: baseValue },
          { prop_id: 'PROP-1', kind: 'skills', id: 'a', revision: 1, action: 'update', value: baseValue },
        ],
      }),
    ).toThrow(/duplicates prop_id "PROP-1"/);
    expect(() =>
      parseAssetProposalPackage({
        proposals: [
          {
            prop_id: 'PROP-1',
            kind: 'agents',
            id: 'a',
            revision: 1,
            action: 'update',
            value: baseValue,
          },
        ],
      }),
    ).toThrow(/value\.schema must be "agent\/v1"/);
  });

  it('reports invalid JSON with the package path', async () => {
    const dir = await tempDir('brook-proposal-bad-json-');
    const file = path.join(dir, 'asset-patches.json');
    await fs.writeFile(file, '{ not json', 'utf8');
    await expect(dryRunAssetProposals({ patchSource: file, workspaceRoot: dir })).rejects.toThrow(
      /not valid JSON/,
    );
  });

  it('rejects malformed or path-like prop_id values with entry position and value', () => {
    const badPropIds = [
      'x/../../../../escaped',
      '..',
      '../PROP-1',
      'PROP/1',
      'PROP\u00001',
      '-leading',
      '',
      'p'.repeat(65),
    ];
    for (const propId of badPropIds) {
      expect(
        () =>
          parseAssetProposalPackage({
            proposals: [
              {
                prop_id: propId,
                kind: 'skills',
                id: 'a',
                revision: 1,
                action: 'update',
                value: baseValue,
              },
            ],
          }),
      ).toThrow(/proposals\[0\] (is missing prop_id|has invalid prop_id)/);
    }
    expect(() =>
      parseAssetProposalPackage({
        proposals: [
          {
            prop_id: 'x/../../../../escaped',
            kind: 'skills',
            id: 'a',
            revision: 1,
            action: 'update',
            value: baseValue,
          },
        ],
      }),
    ).toThrow(/proposals\[0\] has invalid prop_id "x\/\.\.\/\.\.\/\.\.\/\.\.\/escaped"/);
    // A leading digit or a normal id still parses.
    expect(
      parseAssetProposalPackage({
        proposals: [
          {
            prop_id: 'PROP-1.v2_a',
            kind: 'skills',
            id: 'a',
            revision: 1,
            action: 'update',
            value: baseValue,
          },
        ],
      }).proposals[0].prop_id,
    ).toBe('PROP-1.v2_a');
  });

  it('never writes a backup outside the backup directory for a malicious prop_id', async () => {
    const ws = await createWorkspace();
    const skillFile = await writeSkill(ws, skillValue('a', 1, 'old content'));
    const before = await snapshotTree(ws.root);
    const packageDir = await tempDir('brook-proposal-pkg-');
    const patchSource = await writePatchPackage(packageDir, [
      skillProposal('x/../../../../escaped', 'a', 1, skillValue('a', 1, 'new content')),
    ]);
    const escapedPrefix = 'escaped-skills-a-';
    const escapedBefore = (await fs.readdir(os.tmpdir())).filter((name) =>
      name.startsWith(escapedPrefix),
    );

    await expect(
      applyAssetProposals({
        patchSource,
        workspaceRoot: ws.root,
        now: () => '2027-01-02T05:50:00.000Z',
      }),
    ).rejects.toThrow(/invalid prop_id/);

    expect(await fs.readFile(skillFile, 'utf8')).toBe(before['skills/a.yaml'].content);
    expect(await snapshotTree(ws.root)).toEqual(before);
    await expect(fs.access(path.join(ws.root, 'asset-proposals'))).rejects.toThrow();
    const escapedAfter = (await fs.readdir(os.tmpdir())).filter((name) =>
      name.startsWith(escapedPrefix),
    );
    expect(escapedAfter).toEqual(escapedBefore);
  });

  it('reports a missing package file clearly', async () => {
    const dir = await tempDir('brook-proposal-missing-');
    await expect(
      dryRunAssetProposals({
        patchSource: path.join(dir, 'nope.json'),
        workspaceRoot: dir,
      }),
    ).rejects.toThrow(/asset proposal package not found/);
  });
});

describe('asset proposal diff', () => {
  it('reports added, removed and nested field changes, skipping identity fields', () => {
    const changes = diffAssetValues(
      { schema: 'agent/v1', id: 'a', revision: 1, name: 'Old', extra: 'x', ai: { prompt: 'p', mcp: [] } },
      { schema: 'agent/v1', id: 'a', revision: 2, name: 'New', ai: { prompt: 'p2', skills: ['s'] }, added: 1 },
    );
    expect(changes).toEqual(
      expect.arrayContaining([
        { field: 'name', kind: 'changed', summary: '"Old" → "New"' },
        { field: 'ai.prompt', kind: 'changed', summary: '"p" → "p2"' },
        { field: 'ai.mcp', kind: 'removed', summary: '删除 0 项' },
        { field: 'ai.skills', kind: 'added', summary: '新增 1 项' },
        { field: 'added', kind: 'added', summary: '新增 1' },
        { field: 'extra', kind: 'removed', summary: '删除 "x"' },
      ]),
    );
    expect(changes.some((change) => change.field === 'schema')).toBe(false);
    expect(changes.some((change) => change.field === 'id')).toBe(false);
    expect(changes.some((change) => change.field === 'revision')).toBe(false);
  });
});

describe('apply-asset-proposals CLI', () => {
  it('defaults to dry-run and writes only when the apply subcommand is used', async () => {
    const ws = await createWorkspace();
    await writeSkill(ws, skillValue('a', 1, 'old a'));
    const patchSource = await writePatchPackage(ws.root, [
      skillProposal('PROP-1', 'a', 1, skillValue('a', 1, 'new a body')),
    ]);
    const script = fileURLToPath(
      new URL('../../../scripts/apply-asset-proposals.mjs', import.meta.url),
    );
    const env = { ...process.env, NO_COLOR: '1' };

    const dry = spawnSync(
      process.execPath,
      [
        script,
        'dry-run',
        '--patch-source',
        patchSource,
        '--workspace-root',
        ws.root,
      ],
      { encoding: 'utf8', env, timeout: 20000 },
    );
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout).toContain('PROP-1  skills/a');
    expect(dry.stdout).toContain('APPLICABLE');
    expect(dry.stdout).toContain('no files written (dry-run)');
    await expect(fs.access(path.join(ws.root, 'asset-proposals'))).rejects.toThrow();
    const afterDry = await new SkillLibrary({ dir: ws.skillsDir }).get('a');
    expect(afterDry.revision).toBe(1);

    const applied = spawnSync(
      process.execPath,
      [
        script,
        'apply',
        '--patch-source',
        patchSource,
        '--workspace-root',
        ws.root,
        '--prop',
        'PROP-1',
        '--applied-by',
        'cli-owner',
      ],
      { encoding: 'utf8', env, timeout: 20000 },
    );
    expect(applied.status, applied.stderr).toBe(0);
    expect(applied.stdout).toContain('APPLIED');
    expect(applied.stdout).toContain('r1 → r2');
    const afterApply = await new SkillLibrary({ dir: ws.skillsDir }).get('a');
    expect(afterApply.revision).toBe(2);
    expect(afterApply.instructions).toBe('new a body');
    const log = await fs.readFile(path.join(ws.root, 'asset-proposals', 'applied.jsonl'), 'utf8');
    expect(JSON.parse(log.trim()).applied_by).toBe('cli-owner');
  });

  it('prints usage and exits 2 when --patch-source is missing', () => {
    const script = fileURLToPath(
      new URL('../../../scripts/apply-asset-proposals.mjs', import.meta.url),
    );
    const result = spawnSync(process.execPath, [script, 'dry-run'], {
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('missing --patch-source');
  });

  it('exits 2 and writes nothing when --prop is given but selects no proposal', async () => {
    const ws = await createWorkspace();
    await writeSkill(ws, skillValue('a', 1, 'old a'));
    const packageDir = await tempDir('brook-proposal-pkg-');
    const patchSource = await writePatchPackage(packageDir, [
      skillProposal('PROP-1', 'a', 1, skillValue('a', 1, 'new a body')),
    ]);
    const script = fileURLToPath(
      new URL('../../../scripts/apply-asset-proposals.mjs', import.meta.url),
    );
    for (const value of ['', ',']) {
      const result = spawnSync(
        process.execPath,
        [
          script,
          'apply',
          '--patch-source',
          patchSource,
          '--workspace-root',
          ws.root,
          '--prop',
          value,
        ],
        { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, timeout: 20000 },
      );
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toContain('--prop requires at least one proposal id');
    }
    const after = await new SkillLibrary({ dir: ws.skillsDir }).get('a');
    expect(after.revision).toBe(1);
    expect(after.instructions).toBe('old a');
    await expect(fs.access(path.join(ws.root, 'asset-proposals'))).rejects.toThrow();
  });
});
