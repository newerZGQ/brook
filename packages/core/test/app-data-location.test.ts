import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { loadAppConfig } from '../src/config.js';
import {
  APP_DATA_LOCATION_FILE,
  readAppDataLocationFile,
  readAppDataLocationState,
  resolveAppDataLocation,
  updateAppDataLocation,
} from '../src/app-data-location.js';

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

async function seedAppData(dir: string): Promise<void> {
  await mkdir(path.join(dir, 'workflows'), { recursive: true });
  await mkdir(path.join(dir, 'agents'), { recursive: true });
  await mkdir(path.join(dir, 'blueprints'), { recursive: true });
  await mkdir(path.join(dir, 'skills'), { recursive: true });
  await mkdir(path.join(dir, 'projects', 'prj_test'), { recursive: true });
  await mkdir(path.join(dir, 'locks'), { recursive: true });
  await mkdir(path.join(dir, 'dsh-home', 'profiles', 'workflow-worker'), { recursive: true });
  await writeFile(path.join(dir, 'workflows', 'sample.yaml'), 'id: sample\nname: Sample\n');
  await writeFile(path.join(dir, 'locks', 'service.lock'), 'locked\n');
  await writeFile(
    path.join(dir, 'config.yaml'),
    YAML.stringify({
      schema: 'app-config/v1',
      agentRuntimes: {
        dsh: {
          adapter: 'builtin:dsh',
          options: {
            profileHome: path.join(dir, 'dsh-home'),
            workerProfile: 'workflow-worker',
          },
        },
      },
      paths: {
        workflows: path.join(dir, 'workflows'),
        agents: path.join(dir, 'agents'),
        blueprints: path.join(dir, 'blueprints'),
        skills: path.join(dir, 'skills'),
        projects: path.join(dir, 'projects'),
      },
    }),
  );
  await writeFile(
    path.join(dir, 'projects.json'),
    JSON.stringify(
      {
        schema: 'projects-registry/v1',
        projects: [
          {
            id: 'prj_test',
            name: 'Test',
            path: path.join(dir, 'projects', 'prj_test'),
            source: { segments: [] },
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
      null,
      2,
    ),
  );
}

describe('application data location', () => {
  it('copies pending data to a new directory and rewrites stored paths', async () => {
    const launch = await tempDir('brook-app-data-launch-');
    await seedAppData(launch);
    const target = path.join(await tempDir('brook-app-data-target-'), 'data');

    const state = await updateAppDataLocation({
      launchDir: launch,
      activeDir: launch,
      target,
    });
    expect(state.configuredAppDataDir).toBe(target);
    expect(state.pendingCopyFrom).toBe(launch);
    expect(state.appDataDir).toBe(launch);

    const locator = await readAppDataLocationFile(launch);
    expect(locator).toEqual({
      schema: 'app-data-location/v1',
      appDataDir: target,
      copyFrom: launch,
    });
    const pendingState = await readAppDataLocationState(launch, launch);
    expect(pendingState.pendingCopyFrom).toBe(launch);

    const resolved = await resolveAppDataLocation(launch);
    expect(resolved.appDataDir).toBe(target);
    expect(resolved.pendingCopyFrom).toBeNull();

    // Data and project workspaces were copied; runtime locks were not.
    await expect(access(path.join(target, 'workflows', 'sample.yaml'))).resolves.toBeUndefined();
    await expect(
      access(path.join(target, 'projects', 'prj_test')),
    ).resolves.toBeUndefined();
    await expect(access(path.join(target, 'locks', 'service.lock'))).rejects.toThrow();
    await expect(access(path.join(target, APP_DATA_LOCATION_FILE))).rejects.toThrow();
    await expect(access(path.join(launch, 'workflows', 'sample.yaml'))).resolves.toBeUndefined();

    const config = await loadAppConfig(target);
    expect(config.paths.workflows).toBe(path.join(target, 'workflows'));
    expect(config.paths.projects).toBe(path.join(target, 'projects'));
    expect(config.agentRuntimes.dsh?.options.profileHome).toBe(path.join(target, 'dsh-home'));

    const registry = JSON.parse(
      await readFile(path.join(target, 'projects.json'), 'utf8'),
    ) as { projects: Array<{ path: string }> };
    expect(registry.projects[0]?.path).toBe(path.join(target, 'projects', 'prj_test'));

    const cleared = await readAppDataLocationFile(launch);
    expect(cleared).toEqual({ schema: 'app-data-location/v1', appDataDir: target });

    // A second resolution uses the already-copied directory.
    const second = await resolveAppDataLocation(launch);
    expect(second.appDataDir).toBe(target);
    expect(second.pendingCopyFrom).toBeNull();
  });

  it('switches to an existing application data directory without copying', async () => {
    const launch = await tempDir('brook-app-data-launch-');
    await seedAppData(launch);
    const target = await tempDir('brook-app-data-existing-');
    await writeFile(
      path.join(target, 'config.yaml'),
      YAML.stringify({
        schema: 'app-config/v1',
        paths: { workflows: path.join(target, 'workflows') },
      }),
    );
    await mkdir(path.join(target, 'workflows'));
    await writeFile(path.join(target, 'workflows', 'existing.yaml'), 'id: existing\n');

    const state = await updateAppDataLocation({
      launchDir: launch,
      activeDir: launch,
      target,
    });
    expect(state.pendingCopyFrom).toBeNull();
    expect(state.configuredAppDataDir).toBe(target);

    const resolved = await resolveAppDataLocation(launch);
    expect(resolved.appDataDir).toBe(target);
    await expect(access(path.join(target, 'workflows', 'existing.yaml'))).resolves.toBeUndefined();
    // The launch directory keeps its own data untouched.
    await expect(access(path.join(launch, 'workflows', 'sample.yaml'))).resolves.toBeUndefined();
  });

  it('does not copy when copying is disabled', async () => {
    const launch = await tempDir('brook-app-data-launch-');
    await seedAppData(launch);
    const target = path.join(await tempDir('brook-app-data-target-'), 'fresh');

    const state = await updateAppDataLocation({
      launchDir: launch,
      activeDir: launch,
      target,
      copy: false,
    });
    expect(state.pendingCopyFrom).toBeNull();
    const resolved = await resolveAppDataLocation(launch);
    expect(resolved.appDataDir).toBe(target);
    await expect(access(path.join(target, 'workflows'))).rejects.toThrow();
  });

  it('rejects targets inside the current directory and non-empty non-app-data targets', async () => {
    const launch = await tempDir('brook-app-data-launch-');
    await seedAppData(launch);

    await expect(
      updateAppDataLocation({
        launchDir: launch,
        activeDir: launch,
        target: path.join(launch, 'nested'),
      }),
    ).rejects.toThrow(/inside the current app data directory/);

    const occupied = await tempDir('brook-app-data-occupied-');
    await writeFile(path.join(occupied, 'notes.txt'), 'not app data\n');
    await expect(
      updateAppDataLocation({
        launchDir: launch,
        activeDir: launch,
        target: occupied,
      }),
    ).rejects.toThrow(/not empty/);
  });

  it('resets to the launch directory by removing the locator file', async () => {
    const launch = await tempDir('brook-app-data-launch-');
    await seedAppData(launch);
    const target = path.join(await tempDir('brook-app-data-target-'), 'data');
    await updateAppDataLocation({ launchDir: launch, activeDir: launch, target });
    await resolveAppDataLocation(launch);

    const state = await updateAppDataLocation({
      launchDir: launch,
      activeDir: target,
      target: launch,
    });
    expect(state.configuredAppDataDir).toBe(launch);
    expect(state.appDataDir).toBe(target);
    await expect(access(path.join(launch, APP_DATA_LOCATION_FILE))).rejects.toThrow();
    const resolved = await resolveAppDataLocation(launch);
    expect(resolved.appDataDir).toBe(launch);
  });

  it('uses the active directory as the copy source when the launch directory redirects', async () => {
    const launch = await tempDir('brook-app-data-launch-');
    await seedAppData(launch);
    const active = path.join(await tempDir('brook-app-data-active-'), 'data');
    await updateAppDataLocation({ launchDir: launch, activeDir: launch, target: active });
    await resolveAppDataLocation(launch);
    await mkdir(path.join(active, 'workflows'), { recursive: true });
    await writeFile(path.join(active, 'workflows', 'after-copy.yaml'), 'id: after-copy\n');

    const target = path.join(await tempDir('brook-app-data-target-'), 'data');
    const state = await updateAppDataLocation({
      launchDir: launch,
      activeDir: active,
      target,
    });
    expect(state.pendingCopyFrom).toBe(active);
    const resolved = await resolveAppDataLocation(launch);
    expect(resolved.appDataDir).toBe(target);
    await expect(
      access(path.join(target, 'workflows', 'after-copy.yaml')),
    ).resolves.toBeUndefined();
  });
});
