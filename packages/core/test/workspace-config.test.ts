import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_LOOP_COUNT,
  LOOP_COUNT_HARD_MAX,
  appConfigSchema,
  workspaceConfigSchema,
} from '@brook/contracts';
import {
  defaultDeploymentConfig,
  defaultWorkspaceConfig,
  diffRuntimeOverrides,
  loadDeploymentConfig,
  loadWorkspaceConfig,
  mergeWorkspaceRuntimeConfig,
  writeDeploymentConfig,
  writeWorkspaceConfig,
} from '../src/config.js';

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

describe('app-config/v2 (deployment config)', () => {
  it('AC-2: rejects workspace-scoped sections with a pointer to the workspace config', () => {
    for (const section of ['context', 'environment', 'assistant', 'paths']) {
      const result = appConfigSchema.safeParse({ schema: 'app-config/v2', [section]: {} });
      expect(result.success).toBe(false);
    }
    expect(appConfigSchema.safeParse({ schema: 'app-config/v2', ai: { concurrency: 2 } }).success).toBe(false);
    // ai.maxConcurrency is the reserved deployment-level cap (FR-17).
    expect(appConfigSchema.safeParse({ schema: 'app-config/v2', ai: { maxConcurrency: 3 } }).success).toBe(true);
  });

  it('reports a clear error when loading a legacy-shaped deployment config', async () => {
    const dir = await tempDir('brook-deploy-config-');
    await writeFile(
      path.join(dir, 'config.yaml'),
      YAML.stringify({ schema: 'app-config/v2', context: { prompt: 'x' } }),
    );
    await expect(loadDeploymentConfig(dir)).rejects.toThrow(/workspaces\/<workspaceId>\/config\.yaml/);
  });

  it('creates and reloads a deployment config without workspace sections', async () => {
    const dir = await tempDir('brook-deploy-default-');
    const created = await loadDeploymentConfig(dir);
    expect(created.schema).toBe('app-config/v2');
    expect(Object.keys(created)).not.toContain('context');
    const written = defaultDeploymentConfig(dir);
    expect(written.agentRuntimes.dsh?.options.profileHome).toBeUndefined();
    await writeDeploymentConfig(dir, written);
    const reloaded = await loadDeploymentConfig(dir);
    expect(reloaded.agentProfiles['product-writer']?.runtime).toBe('fake');
  });
});

describe('workspace-config/v1', () => {
  it('AC-3: holds its own context, environment, assistant, ai and paths', async () => {
    const dir = await tempDir('brook-ws-config-');
    const config = defaultWorkspaceConfig('ws_default');
    config.context.prompt = 'PA';
    config.environment = { FOO: '1' };
    config.ai.concurrency = 2;
    config.paths.skills = 'skills';
    expect(workspaceConfigSchema.safeParse(config).success).toBe(true);
    await writeWorkspaceConfig(dir, config);
    const loaded = await loadWorkspaceConfig(dir);
    expect(loaded.context.prompt).toBe('PA');
    expect(loaded.environment).toEqual({ FOO: '1' });
    expect(loaded.ai.concurrency).toBe(2);
    expect(loaded.paths.skills).toBe('skills');
  });

  it('defaults workflow.maxLoopCount and accepts a configured value', async () => {
    const defaults = defaultWorkspaceConfig('ws_default');
    expect(defaults.workflow.maxLoopCount).toBe(DEFAULT_MAX_LOOP_COUNT);

    const dir = await tempDir('brook-ws-workflow-config-');
    await writeFile(
      path.join(dir, 'config.yaml'),
      YAML.stringify({ schema: 'workspace-config/v1', workflow: { maxLoopCount: 5000 } }),
    );
    const loaded = await loadWorkspaceConfig(dir);
    expect(loaded.workflow.maxLoopCount).toBe(5000);

    expect(
      workspaceConfigSchema.safeParse({ schema: 'workspace-config/v1', workflow: {} }).data?.workflow
        .maxLoopCount,
    ).toBe(DEFAULT_MAX_LOOP_COUNT);
    for (const invalid of [0, -1, 1.5, LOOP_COUNT_HARD_MAX + 1]) {
      expect(
        workspaceConfigSchema.safeParse({
          schema: 'workspace-config/v1',
          workflow: { maxLoopCount: invalid },
        }).success,
      ).toBe(false);
    }
  });
});

describe('mergeWorkspaceRuntimeConfig', () => {
  it('merges deployment runtimes with workspace overrides and derives profileHome', () => {
    const appDataDir = '/tmp/brook-app';
    const workspaceRoot = path.join(appDataDir, 'workspaces', 'ws_a');
    const deployment = defaultDeploymentConfig(appDataDir);
    deployment.agentRuntimes.dsh!.options = {
      home: '/deployment/dsh',
      env: { DEEPSEEK_API_KEY: 'deployment-key', SHARED: 'base' },
      workerProfile: 'workflow-worker',
    };
    const workspace = defaultWorkspaceConfig('ws_a');
    workspace.agentRuntimes = {
      dsh: { options: { env: { DEEPSEEK_API_KEY: 'keyA' } } },
    };
    const merged = mergeWorkspaceRuntimeConfig({
      appDataDir,
      workspaceId: 'ws_a',
      workspaceRoot,
      deployment,
      workspace,
    });
    const dsh = merged.agentRuntimes.dsh!;
    expect((dsh.options.env as Record<string, string>).DEEPSEEK_API_KEY).toBe('keyA');
    expect((dsh.options.env as Record<string, string>).SHARED).toBe('base');
    expect(dsh.options.home).toBe('/deployment/dsh');
    expect(dsh.options.profileHome).toBe(path.join(workspaceRoot, 'dsh-home'));
    expect(merged.paths.skills).toBe(path.join(workspaceRoot, 'skills'));
    expect(merged.workspaceId).toBe('ws_a');
    expect(merged.workspaceRoot).toBe(workspaceRoot);
    expect(merged.appDataDir).toBe(appDataDir);
  });

  it('AC-25: another workspace keeps the deployment default credentials', () => {
    const appDataDir = '/tmp/brook-app';
    const deployment = defaultDeploymentConfig(appDataDir);
    deployment.agentRuntimes.dsh!.options = {
      home: '',
      env: { DEEPSEEK_API_KEY: 'deployment-key' },
      workerProfile: 'workflow-worker',
    };
    const a = defaultWorkspaceConfig('ws_a');
    a.agentRuntimes = { dsh: { options: { env: { DEEPSEEK_API_KEY: 'keyA' } } } };
    const b = defaultWorkspaceConfig('ws_b');
    const mergedA = mergeWorkspaceRuntimeConfig({
      appDataDir,
      workspaceId: 'ws_a',
      workspaceRoot: path.join(appDataDir, 'workspaces', 'ws_a'),
      deployment,
      workspace: a,
    });
    const mergedB = mergeWorkspaceRuntimeConfig({
      appDataDir,
      workspaceId: 'ws_b',
      workspaceRoot: path.join(appDataDir, 'workspaces', 'ws_b'),
      deployment,
      workspace: b,
    });
    expect((mergedA.agentRuntimes.dsh!.options.env as Record<string, string>).DEEPSEEK_API_KEY).toBe('keyA');
    expect((mergedB.agentRuntimes.dsh!.options.env as Record<string, string>).DEEPSEEK_API_KEY).toBe('deployment-key');
  });

  it('merges workspace workflow.maxLoopCount into the runtime config', () => {
    const appDataDir = '/tmp/brook-app';
    const workspaceRoot = path.join(appDataDir, 'workspaces', 'ws_a');
    const workspace = defaultWorkspaceConfig('ws_a');
    workspace.workflow.maxLoopCount = 5000;
    const merged = mergeWorkspaceRuntimeConfig({
      appDataDir,
      workspaceId: 'ws_a',
      workspaceRoot,
      deployment: defaultDeploymentConfig(appDataDir),
      workspace,
    });
    expect(merged.workflow).toEqual({ maxLoopCount: 5000 });

    const defaultMerged = mergeWorkspaceRuntimeConfig({
      appDataDir,
      workspaceId: 'ws_a',
      workspaceRoot,
      deployment: defaultDeploymentConfig(appDataDir),
      workspace: defaultWorkspaceConfig('ws_a'),
    });
    expect(defaultMerged.workflow).toEqual({ maxLoopCount: DEFAULT_MAX_LOOP_COUNT });
  });

  it('AC-22: rejects a profileHome outside the workspace', () => {
    const appDataDir = '/tmp/brook-app';
    const workspace = defaultWorkspaceConfig('ws_a');
    workspace.agentRuntimes = { dsh: { options: { profileHome: path.join(appDataDir, 'dsh-home') } } };
    expect(() =>
      mergeWorkspaceRuntimeConfig({
        appDataDir,
        workspaceId: 'ws_a',
        workspaceRoot: path.join(appDataDir, 'workspaces', 'ws_a'),
        deployment: defaultDeploymentConfig(appDataDir),
        workspace,
      }),
    ).toThrow(/profileHome must stay inside/);
  });

  it('rejects overriding the deployment-level home and unknown runtimes', () => {
    const appDataDir = '/tmp/brook-app';
    const workspaceRoot = path.join(appDataDir, 'workspaces', 'ws_a');
    const withHome = defaultWorkspaceConfig('ws_a');
    withHome.agentRuntimes = { dsh: { options: { home: '/somewhere' } } };
    expect(() =>
      mergeWorkspaceRuntimeConfig({
        appDataDir,
        workspaceId: 'ws_a',
        workspaceRoot,
        deployment: defaultDeploymentConfig(appDataDir),
        workspace: withHome,
      }),
    ).toThrow(/must not override/);
    const withUnknown = defaultWorkspaceConfig('ws_a');
    withUnknown.agentRuntimes = { nope: { options: {} } };
    expect(() =>
      mergeWorkspaceRuntimeConfig({
        appDataDir,
        workspaceId: 'ws_a',
        workspaceRoot,
        deployment: defaultDeploymentConfig(appDataDir),
        workspace: withUnknown,
      }),
    ).toThrow(/unknown agent runtime/);
  });

  it('resolves workspace paths relative to the workspace root and rejects escapes', () => {
    const appDataDir = '/tmp/brook-app';
    const workspaceRoot = path.join(appDataDir, 'workspaces', 'ws_a');
    const workspace = defaultWorkspaceConfig('ws_a');
    workspace.paths.skills = 'custom-skills';
    const merged = mergeWorkspaceRuntimeConfig({
      appDataDir,
      workspaceId: 'ws_a',
      workspaceRoot,
      deployment: defaultDeploymentConfig(appDataDir),
      workspace,
    });
    expect(merged.paths.skills).toBe(path.join(workspaceRoot, 'custom-skills'));

    workspace.paths.projects = '../ws_b/projects';
    expect(() =>
      mergeWorkspaceRuntimeConfig({
        appDataDir,
        workspaceId: 'ws_a',
        workspaceRoot,
        deployment: defaultDeploymentConfig(appDataDir),
        workspace,
      }),
    ).toThrow(/must stay inside the workspace/);
  });

  it('diffRuntimeOverrides keeps only keys that differ from the deployment base', () => {
    const base = {
      dsh: {
        adapter: 'builtin:dsh',
        options: { home: '/deployment/dsh', env: { DEEPSEEK_API_KEY: 'base' }, workerProfile: 'workflow-worker' },
      },
    };
    const effective = {
      dsh: {
        adapter: 'builtin:dsh',
        options: {
          home: '/deployment/dsh',
          env: { DEEPSEEK_API_KEY: 'keyA' },
          workerProfile: 'workflow-worker',
          profileHome: '/tmp/app/workspaces/ws_a/dsh-home',
        },
      },
    };
    const diff = diffRuntimeOverrides(base, effective, '/tmp/app/workspaces/ws_a');
    expect(diff).toEqual({ dsh: { options: { env: { DEEPSEEK_API_KEY: 'keyA' } } } });
  });
});
