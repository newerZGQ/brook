#!/usr/bin/env node
/**
 * Optional explicit DSH worker-profile installer.
 *
 * The TypeScript DSH adapter now prepares the same profile automatically on
 * first health check/attempt (see packages/adapters/dsh/src/profile.ts). This
 * deployment script is kept for operators who want to pre-provision or verify
 * the profile before starting Brook.
 *
 * Usage:
 *   node deploy/adapters/dsh/install-profile.mjs \
 *     [--home /path/to/dsh-home] [--profile workflow-worker] \
 *     [--plugin-dir packages/adapters/dsh-worker-plugin] [--force]
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const adapterDist = path.join(repoRoot, 'packages/adapters/dsh/dist');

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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const home = path.resolve(
    args.home ?? process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'),
  );
  const profileName = args.profile ?? 'workflow-worker';
  const pluginDir = path.resolve(
    args['plugin-dir'] ?? path.join(repoRoot, 'packages/adapters/dsh-worker-plugin'),
  );
  if (!existsSync(path.join(pluginDir, 'dist/index.js'))) {
    throw new Error(
      `worker plugin is not built: ${path.join(pluginDir, 'dist/index.js')}. Run: pnpm --filter @brook/dsh-worker-plugin build`,
    );
  }
  const profileModulePath = path.join(adapterDist, 'profile.js');
  const binaryModulePath = path.join(adapterDist, 'binary.js');
  if (!existsSync(profileModulePath) || !existsSync(binaryModulePath)) {
    throw new Error(
      `DSH adapter is not built: ${adapterDist}. Run: pnpm --filter @brook/adapter-dsh build`,
    );
  }
  const { ensureWorkerProfile } = await import(pathToFileURL(profileModulePath).href);
  const { bundledDshBin } = await import(pathToFileURL(binaryModulePath).href);

  const profileDir = path.join(home, 'profiles', profileName);
  if (args.force && existsSync(profileDir)) {
    const patch = path.join(profileDir, 'cordis.patch.yml');
    if (existsSync(patch)) copyFileSync(patch, `${patch}.bak`);
    rmSync(profileDir, { recursive: true, force: true });
  }

  const result = ensureWorkerProfile({
    home,
    workerProfile: profileName,
    workerPluginDir: pluginDir,
  });
  console.log(
    result.created
      ? `Installed Brook worker profile "${profileName}" under ${home}`
      : `Ensured Brook worker profile "${profileName}" under ${home}`,
  );

  console.log('Verifying composed profile with `dsh --dump-config`…');
  const dshBin = process.env.DSH_BIN ? path.resolve(process.env.DSH_BIN) : bundledDshBin();
  const dump = spawnSync(
    process.execPath,
    [dshBin, '--profile', profileName, '--dump-config'],
    {
      env: { ...process.env, DSH_HOME: home },
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (dump.error) {
    throw new Error(`failed to run DSH runtime ${dshBin}: ${dump.error.message}`);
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
  console.log('The DSH adapter will auto-provision this profile on first use; no manual step is required.');
  console.log(
    `Configure a logical agent profile with runtime "dsh" (provider/model optional; DSH SDK defaults apply).`,
  );
  console.log('Make sure the DSH deployment layer can reach the configured model provider.');
}

main().catch((error) => {
  console.error(`\nInstall failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
