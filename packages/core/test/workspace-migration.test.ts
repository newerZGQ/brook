import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createWorkspace,
  ensureDeploymentLayout,
  migrateLegacyAppData,
} from '../src/workspace-migration.js';
import { workspacePaths } from '../src/workspace-paths.js';
import { loadDeploymentConfig, loadWorkspaceConfig } from '../src/config.js';
import { WorkspaceRegistry } from '../src/workspace-registry.js';
import { readFile as readText } from 'node:fs/promises';

const dirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function seedLegacyAppData(dir: string): Promise<void> {
  await mkdir(path.join(dir, 'skills'), { recursive: true });
  await mkdir(path.join(dir, 'agents'), { recursive: true });
  await mkdir(path.join(dir, 'workflows'), { recursive: true });
  await mkdir(path.join(dir, 'blueprints'), { recursive: true });
  await mkdir(path.join(dir, 'mcp-servers'), { recursive: true });
  await mkdir(path.join(dir, 'projects', 'prj_1', 'workspace'), { recursive: true });
  await mkdir(path.join(dir, 'projects', 'prj_1', 'progress'), { recursive: true });
  await mkdir(path.join(dir, 'conversations', 'conv-1'), { recursive: true });
  await mkdir(path.join(dir, 'agent-skills'), { recursive: true });
  await mkdir(path.join(dir, 'dsh-home'), { recursive: true });
  await mkdir(path.join(dir, 'locks'), { recursive: true });
  await writeFile(path.join(dir, 'skills', 's1.yaml'), 'id: s1\nname: Skill One\n');
  await writeFile(path.join(dir, 'agents', 'a1.yaml'), 'id: a1\nname: Agent One\n');
  await writeFile(path.join(dir, 'workflows', 'w1.yaml'), 'id: w1\nname: Workflow One\n');
  await writeFile(path.join(dir, 'conversations', 'conv-1', 'conversation.yaml'), 'id: conv-1\n');
  await writeFile(path.join(dir, 'agent-skills', 'brook-core.md'), '# Brook core\n');
  await writeFile(path.join(dir, 'dsh-home', 'state.json'), '{"ok":true}\n');
  await writeFile(path.join(dir, 'worker-presets.json'), '{"schema":"worker-presets/v1","presets":[]}\n');
  await writeFile(path.join(dir, 'locks', 'service.lock'), 'lock\n');
  // A workflow whose content would run a command if it were ever executed.
  await writeFile(
    path.join(dir, 'workflows', 'evil.yaml'),
    `id: evil\nname: Evil\nsteps:\n  - run: "touch ${path.join(dir, 'EXECUTED')}"\n`,
  );
  await writeFile(
    path.join(dir, 'projects.json'),
    JSON.stringify(
      {
        schema: 'projects-registry/v1',
        projects: [
          {
            id: 'prj_1',
            name: 'Project One',
            path: path.join(dir, 'projects', 'prj_1'),
            source: { segments: [] },
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
      null,
      2,
    ),
  );
  await writeFile(
    path.join(dir, 'config.yaml'),
    YAML.stringify({
      schema: 'app-config/v1',
      server: { host: '127.0.0.1', port: 8787 },
      agentRuntimes: {
        fake: { adapter: 'builtin:fake', options: {} },
        dsh: {
          adapter: 'builtin:dsh',
          options: {
            profileHome: path.join(dir, 'dsh-home'),
            env: { DEEPSEEK_API_KEY: 'deployment-key' },
            workerProfile: 'workflow-worker',
          },
        },
      },
      agentProfiles: { default: { runtime: 'fake', options: {} } },
      environment: { GITHUB_TOKEN: 'secret-token' },
      context: { prompt: 'Legacy prompt', paths: [{ path: dir, access: 'read', desc: 'data' }] },
      assistant: { runtime: '', model: '', provider: '', reasoningEffort: '' },
      ai: { concurrency: 3 },
      paths: {
        workflows: path.join(dir, 'workflows'),
        agents: path.join(dir, 'agents'),
        blueprints: path.join(dir, 'blueprints'),
        skills: path.join(dir, 'skills'),
        mcpServers: path.join(dir, 'mcp-servers'),
        projects: path.join(dir, 'projects'),
      },
    }),
  );
}

describe('legacy app-data migration', () => {
  it('AC-32 / AC-1: moves every data directory into ws_default and leaves only deployment files', async () => {
    const appDataDir = await tempDir('brook-migrate-');
    await seedLegacyAppData(appDataDir);
    const result = await ensureDeploymentLayout({ appDataDir, launchDir: appDataDir });
    expect(result.status).toBe('migrated');
    expect(result.backupDir).toBeTruthy();
    await expect(access(result.backupDir!)).resolves.toBeUndefined();

    const root = workspacePaths(appDataDir, 'ws_default').root;
    for (const item of [
      'skills',
      'agents',
      'workflows',
      'blueprints',
      'mcp-servers',
      'projects',
      'projects.json',
      'conversations',
      'agent-skills',
      'dsh-home',
      'worker-presets.json',
    ]) {
      await expect(access(path.join(root, item))).resolves.toBeUndefined();
    }
    const top = await readdir(appDataDir);
    for (const legacy of [
      'skills',
      'agents',
      'workflows',
      'blueprints',
      'mcp-servers',
      'projects',
      'projects.json',
      'conversations',
      'agent-skills',
      'dsh-home',
      'worker-presets.json',
    ]) {
      expect(top).not.toContain(legacy);
    }
    expect(top).toContain('config.yaml');
    expect(top).toContain('workspaces-index.yaml');
    expect(top).toContain('locks');
    await expect(access(path.join(root, 'locks'))).resolves.toBeUndefined();

    const registry = await WorkspaceRegistry.load(appDataDir);
    expect(registry.currentId()).toBe('ws_default');
    expect(registry.list()).toHaveLength(1);
    expect(registry.list()[0]?.name).toBe('默认工作区');

    // AC-37: absolute paths become workspace-relative; paths.projects rewritten.
    const workspaceConfig = await loadWorkspaceConfig(root);
    expect(workspaceConfig.paths.skills).toBe('skills');
    expect(workspaceConfig.paths.projects).toBe('projects');
    expect(workspaceConfig.context.prompt).toBe('Legacy prompt');
    expect(workspaceConfig.environment).toEqual({ GITHUB_TOKEN: 'secret-token' });
    expect(workspaceConfig.ai.concurrency).toBe(3);

    // AC-34: project registry paths point into the default workspace.
    const projectsRegistry = JSON.parse(
      await readText(path.join(root, 'projects.json'), 'utf8'),
    ) as { projects: Array<{ path: string }> };
    expect(projectsRegistry.projects[0]?.path).toBe(path.join(root, 'projects', 'prj_1'));

    // Deployment config is v2 and no longer carries workspace sections.
    const deployment = await loadDeploymentConfig(appDataDir);
    expect(deployment.schema).toBe('app-config/v2');
    const rawRoot = YAML.parse(await readFile(path.join(appDataDir, 'config.yaml'), 'utf8')) as Record<string, unknown>;
    for (const section of ['context', 'environment', 'assistant', 'ai', 'paths']) {
      expect(rawRoot[section]).toBeUndefined();
    }
    const dsh = rawRoot.agentRuntimes as Record<string, { options: Record<string, unknown> }>;
    expect(dsh.dsh?.options.profileHome).toBeUndefined();
    expect(dsh.dsh?.options.env).toEqual({ DEEPSEEK_API_KEY: 'deployment-key' });

    // AC-36: migration never executes workflow content.
    await expect(access(path.join(appDataDir, 'EXECUTED'))).rejects.toThrow();
    await expect(access(path.join(root, 'EXECUTED'))).rejects.toThrow();
  });

  it('AC-33: a second start is a no-op and data stays byte-identical', async () => {
    const appDataDir = await tempDir('brook-migrate-idempotent-');
    await seedLegacyAppData(appDataDir);
    await ensureDeploymentLayout({ appDataDir, launchDir: appDataDir });
    const root = workspacePaths(appDataDir, 'ws_default').root;
    const before = {
      skills: await readFile(path.join(root, 'skills', 's1.yaml'), 'utf8'),
      config: await readFile(path.join(root, 'config.yaml'), 'utf8'),
      registry: await readFile(path.join(appDataDir, 'workspaces-index.yaml'), 'utf8'),
    };
    const second = await ensureDeploymentLayout({ appDataDir, launchDir: appDataDir });
    expect(second.status).toBe('already-migrated');
    expect(await readFile(path.join(root, 'skills', 's1.yaml'), 'utf8')).toBe(before.skills);
    expect(await readFile(path.join(root, 'config.yaml'), 'utf8')).toBe(before.config);
    expect(await readFile(path.join(appDataDir, 'workspaces-index.yaml'), 'utf8')).toBe(before.registry);
  });

  it('AC-35: resumes a partially migrated directory without losing data', async () => {
    const appDataDir = await tempDir('brook-migrate-resume-');
    await seedLegacyAppData(appDataDir);
    // Simulate a crash after the backup + first directory moves.
    const backupDir = path.join(path.dirname(appDataDir), `app-data-backup-test-${Date.now()}`);
    dirs.push(backupDir);
    await mkdir(backupDir, { recursive: true });
    const root = workspacePaths(appDataDir, 'ws_default').root;
    await mkdir(path.join(root, 'skills'), { recursive: true });
    await mkdir(path.join(root, 'agents'), { recursive: true });
    await (await import('node:fs/promises')).rename(path.join(appDataDir, 'skills'), path.join(root, 'skills'));
    await (await import('node:fs/promises')).rename(path.join(appDataDir, 'agents'), path.join(root, 'agents'));
    await writeFile(
      path.join(appDataDir, 'locks', 'migration.journal.json'),
      JSON.stringify({
        schema: 'workspace-migration/v1',
        startedAt: '2027-01-01T00:00:00.000Z',
        backupDir,
        steps: { backup: true, dirs: true, moved: ['skills', 'agents'] },
      }),
    );

    const result = await ensureDeploymentLayout({ appDataDir, launchDir: appDataDir });
    expect(result.status).toBe('migrated');
    await expect(access(path.join(root, 'skills', 's1.yaml'))).resolves.toBeUndefined();
    await expect(access(path.join(root, 'agents', 'a1.yaml'))).resolves.toBeUndefined();
    await expect(access(path.join(root, 'workflows', 'w1.yaml'))).resolves.toBeUndefined();
    await expect(access(path.join(appDataDir, 'skills'))).rejects.toThrow();
    await expect(access(path.join(appDataDir, 'workflows'))).rejects.toThrow();
    // No duplicate workspace data: the moved skills only live in the workspace.
    expect(await readdir(path.join(root, 'skills'))).toEqual(['s1.yaml']);
  });

  it('initialises a brand-new install with an empty default workspace', async () => {
    const appDataDir = await tempDir('brook-fresh-');
    const result = await ensureDeploymentLayout({ appDataDir, launchDir: appDataDir });
    expect(result.status).toBe('fresh');
    const root = workspacePaths(appDataDir, 'ws_default').root;
    const meta = YAML.parse(await readFile(path.join(root, 'workspace.yaml'), 'utf8')) as {
      schema: string;
      id: string;
      name: string;
    };
    expect(meta).toMatchObject({ schema: 'workspace/v1', id: 'ws_default', name: '默认工作区' });
    const registry = await WorkspaceRegistry.load(appDataDir);
    expect(registry.currentId()).toBe('ws_default');
  });

  it('recovers every workspace when the index file is missing but the layout exists', async () => {
    const appDataDir = await tempDir('brook-layout-recover-');
    await ensureDeploymentLayout({ appDataDir, launchDir: appDataDir });
    await createWorkspace({ appDataDir, name: 'Second' });
    await rm(path.join(appDataDir, 'workspaces-index.yaml'));

    const result = await ensureDeploymentLayout({ appDataDir, launchDir: appDataDir });
    expect(result.status).toBe('recovered');
    const registry = await WorkspaceRegistry.load(appDataDir);
    expect(registry.list()).toHaveLength(2);
    expect(registry.list().map((entry) => entry.id)).toContain('ws_default');
    expect(registry.currentId()).toBe('ws_default');
    expect(registry.list().find((entry) => entry.name === 'Second')).toBeTruthy();
  });

  it('migrates when called directly even without an index file', async () => {
    const appDataDir = await tempDir('brook-migrate-direct-');
    await seedLegacyAppData(appDataDir);
    const result = await migrateLegacyAppData({ appDataDir, launchDir: appDataDir });
    expect(result.status).toBe('migrated');
  });
});

describe('createWorkspace', () => {
  it('AC-43 / AC-44 / AC-45: copies assets only, atomically and independently', async () => {
    const appDataDir = await tempDir('brook-create-ws-');
    await ensureDeploymentLayout({ appDataDir, launchDir: appDataDir });
    const source = workspacePaths(appDataDir, 'ws_default').root;
    await mkdir(path.join(source, 'skills'), { recursive: true });
    await mkdir(path.join(source, 'agents'), { recursive: true });
    await mkdir(path.join(source, 'workflows'), { recursive: true });
    await mkdir(path.join(source, 'projects', 'prj_1'), { recursive: true });
    await mkdir(path.join(source, 'conversations', 'conv-1'), { recursive: true });
    await mkdir(path.join(source, 'dsh-home'), { recursive: true });
    await writeFile(path.join(source, 'skills', 's1.yaml'), 'id: s1\nname: Skill One\n');
    await writeFile(path.join(source, 'agents', 'a1.yaml'), 'id: a1\nname: Agent One\n');
    await writeFile(path.join(source, 'workflows', 'w1.yaml'), 'id: w1\nname: Workflow One\n');
    await writeFile(path.join(source, 'worker-presets.json'), '{"schema":"worker-presets/v1","presets":[]}\n');
    await writeFile(
      path.join(source, 'config.yaml'),
      YAML.stringify({
        schema: 'workspace-config/v1',
        context: { prompt: 'Source prompt', paths: [] },
        environment: { SECRET: 'source-secret' },
        assistant: { runtime: '', model: '', provider: '', reasoningEffort: '' },
        ai: { concurrency: 5 },
        paths: { workflows: 'workflows', agents: 'agents', blueprints: 'blueprints', skills: 'skills', mcpServers: 'mcp-servers', projects: 'projects' },
      }),
    );

    const entry = await createWorkspace({
      appDataDir,
      name: 'Copied workspace',
      copyAssetsFrom: 'ws_default',
    });
    expect(entry.id).toMatch(/^ws_/);
    const target = workspacePaths(appDataDir, entry.id).root;
    expect(await readdir(path.join(target, 'skills'))).toEqual(['s1.yaml']);
    expect(await readdir(path.join(target, 'agents'))).toEqual(['a1.yaml']);
    expect(await readdir(path.join(target, 'workflows'))).toEqual(['w1.yaml']);
    await expect(access(path.join(target, 'worker-presets.json'))).resolves.toBeUndefined();
    // Data directories stay empty; credentials/context/ai are not copied.
    expect(await readdir(path.join(target, 'projects'))).toEqual([]);
    expect(await readdir(path.join(target, 'conversations'))).toEqual([]);
    expect(await readdir(path.join(target, 'dsh-home'))).toEqual([]);
    const copiedConfig = await loadWorkspaceConfig(target);
    expect(copiedConfig.environment).toEqual({});
    expect(copiedConfig.context.prompt).toBe('');
    expect(copiedConfig.ai.concurrency).toBe(1);
    const meta = YAML.parse(await readFile(path.join(target, 'workspace.yaml'), 'utf8')) as {
      copiedFrom?: string;
    };
    expect(meta.copiedFrom).toBe('ws_default');

    // Independent copies: editing one side never changes the other.
    await writeFile(path.join(source, 'skills', 's1.yaml'), 'id: s1\nname: Changed\n');
    expect(await readFile(path.join(target, 'skills', 's1.yaml'), 'utf8')).toContain('Skill One');
    await writeFile(path.join(target, 'skills', 's1.yaml'), 'id: s1\nname: Target changed\n');
    expect(await readFile(path.join(source, 'skills', 's1.yaml'), 'utf8')).toContain('Changed');

    const registry = await WorkspaceRegistry.load(appDataDir);
    expect(registry.currentId()).toBe(entry.id);
    expect(registry.list()).toHaveLength(2);
  });

  it('rejects invalid names and unknown asset sources (AC-6)', async () => {
    const appDataDir = await tempDir('brook-create-invalid-');
    await ensureDeploymentLayout({ appDataDir, launchDir: appDataDir });
    await expect(createWorkspace({ appDataDir, name: '   ' })).rejects.toThrow(/1-60/);
    await expect(createWorkspace({ appDataDir, name: 'x'.repeat(61) })).rejects.toThrow(/1-60/);
    await expect(
      createWorkspace({ appDataDir, name: 'Valid', copyAssetsFrom: 'ws_missing' }),
    ).rejects.toThrow(/not found/);
    // Trimmed names are stored; duplicate names are allowed.
    const first = await createWorkspace({ appDataDir, name: '  Same  ' });
    expect(first.name).toBe('Same');
    const second = await createWorkspace({ appDataDir, name: 'Same' });
    expect(second.id).not.toBe(first.id);
  });
});
