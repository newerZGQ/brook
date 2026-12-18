#!/usr/bin/env node
/**
 * Install the Brook DSH worker profile into a deployment-layer DSH_HOME.
 *
 * The profile is a standalone sdk-minimal composition with shell and file
 * tools disabled and the Brook workflow_* tool plugin mounted. It never lives
 * inside a project directory; projects only keep session JSONL under
 * progress/runtime/dsh/sessions via a per-attempt launch patch.
 *
 * Usage:
 *   node deploy/adapters/dsh/install-profile.mjs \
 *     [--home /path/to/dsh-home] [--profile workflow-worker] \
 *     [--plugin-dir packages/adapters/dsh-worker-plugin] [--force]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    if (key === 'force') {
      args.force = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`missing value for --${key}`);
    }
    args[key] = value;
    i += 1;
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const home = path.resolve(
    args.home ?? process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'),
  );
  const profileName = args.profile ?? 'workflow-worker';
  const pluginDir = path.resolve(
    args['plugin-dir'] ?? path.join(repoRoot, 'packages/adapters/dsh-worker-plugin'),
  );
  const dshBin = process.env.DSH_BIN ?? 'dsh';
  const pnpmBin = process.env.PNPM_BIN ?? 'pnpm';
  const force = Boolean(args.force);

  if (!existsSync(path.join(pluginDir, 'dist/index.js'))) {
    throw new Error(
      `worker plugin is not built: ${path.join(pluginDir, 'dist/index.js')}. Run: pnpm --filter @brook/dsh-worker-plugin build`,
    );
  }

  const profileDir = path.join(home, 'profiles', profileName);
  mkdirSync(profileDir, { recursive: true });
  console.log(`Installing Brook worker profile "${profileName}" under ${home}`);

  // --- package.json ---------------------------------------------------------
  const manifestPath = path.join(profileDir, 'package.json');
  let manifest = {
    name: `dsh-profile-${profileName}`,
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-sdk-minimal'] } },
  };
  if (existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      throw new Error(`cannot parse ${manifestPath}: ${error.message}`);
    }
  }
  manifest.name = manifest.name ?? `dsh-profile-${profileName}`;
  manifest.private = true;
  manifest.dependencies = {
    ...(manifest.dependencies ?? {}),
    '@brook/dsh-worker-plugin': `file:${pluginDir}`,
  };
  const bundles = Array.isArray(manifest.dsh?.profile?.bundles)
    ? manifest.dsh.profile.bundles
    : [];
  if (!bundles.includes('@deepseek-ai/dsh-sdk-minimal')) {
    bundles.unshift('@deepseek-ai/dsh-sdk-minimal');
  }
  manifest.dsh = { ...(manifest.dsh ?? {}), profile: { ...(manifest.dsh?.profile ?? {}), bundles } };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  // --- pnpm workspace settings (same as DSH initProfile) --------------------
  const workspacePath = path.join(profileDir, 'pnpm-workspace.yaml');
  if (!existsSync(workspacePath)) {
    writeFileSync(
      workspacePath,
      `packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n`,
    );
  }

  // --- profile patch --------------------------------------------------------
  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  const marker = 'Managed by Brook deploy/adapters/dsh/install-profile.mjs';
  if (existsSync(patchPath)) {
    const existing = readFileSync(patchPath, 'utf8');
    const withoutComments = existing
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('')
      .trim();
    if (!existing.includes(marker) && withoutComments !== '' && withoutComments !== '[]' && !force) {
      throw new Error(
        `profile patch ${patchPath} already contains custom content. Inspect it and merge the Brook worker rows manually, or pass --force to back it up and replace it.`,
      );
    }
    if (force) {
      copyFileSync(patchPath, `${patchPath}.bak`);
    }
  }
  const persona =
    'You are a workflow worker executing exactly one declared workflow node attempt. Use only the workflow_* tools provided. Never ask the user questions and never attempt to change workflow state.';
  const patch = `# ${marker}
# Standalone sdk-minimal worker profile. This profile intentionally exposes no
# shell, file, image, web, network, MCP, skill, subagent, scheduled task, or
# interactive question tools. Only the Brook workflow_* tools are available;
# the plugin also denies every other tool name at execution time.
- id: persistent-bash
  disabled: true
- id: persistent-pwsh
  disabled: true
- id: tool-fs
  disabled: true
- id: system-prompt
  config:
    includeHarnessIdentity: false
    includeRuntimeContext: false
    personaPrefix: ${JSON.stringify(persona)}
- insert:
    # Read deployment-layer credentials from DSH_HOME/.credentials.yaml (the
    # same store the Web profile uses); never copy credentials into a project.
    - id: credentials
      name: "@deepseek-ai/dsh-credentials-local"
    - id: brook-workflow-tools
      name: "@brook/dsh-worker-plugin"
`;
  writeFileSync(patchPath, patch);

  // --- install the plugin into the profile ----------------------------------
  const installEnv = { ...process.env, DSH_HOME: home };
  console.log('Installing profile dependencies with pnpm…');
  execFileSync(pnpmBin, ['install', '--ignore-scripts'], {
    cwd: profileDir,
    env: installEnv,
    stdio: 'inherit',
  });

  const pluginEntry = path.join(
    profileDir,
    'node_modules',
    '@brook',
    'dsh-worker-plugin',
    'package.json',
  );
  if (!existsSync(pluginEntry)) {
    throw new Error(`plugin was not installed into the profile: ${pluginEntry}`);
  }

  // --- verify the composed profile -----------------------------------------
  console.log('Verifying composed profile with `dsh --dump-config`…');
  const dump = spawnSync(dshBin, ['--profile', profileName, '--dump-config'], {
    env: installEnv,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (dump.error) {
    throw new Error(`failed to run ${dshBin}: ${dump.error.message}`);
  }
  if (dump.status !== 0) {
    throw new Error(
      `dsh --dump-config exited with ${dump.status}: ${(dump.stderr ?? '').trim().slice(-2000)}`,
    );
  }
  if (!dump.stdout.includes('brook-workflow-tools')) {
    throw new Error('composed profile does not contain the brook-workflow-tools row');
  }
  console.log('Brook worker profile installed and composed successfully.');
  console.log('');
  console.log('Next steps:');
  console.log('  1. Set agentRuntimes.dsh.options.home to this DSH_HOME in the app config.');
  console.log('  2. Bind agentProfiles.product-writer / engineering to runtime "dsh".');
  console.log(
    `     Example: deploy/config.dsh.example.yaml (home: ${home}, profile: ${profileName})`,
  );
  console.log('  3. Make sure the DSH deployment layer can reach the configured model provider.');
}

try {
  main();
} catch (error) {
  console.error(`\nInstall failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
