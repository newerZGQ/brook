import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import {
  appDataLocationFileSchema,
  type AppDataLocationFile,
  type AppDataLocationInfo,
} from '@brook/contracts';
import { badRequest } from './errors.js';
import { atomicWrite, ensureDir, toYaml } from './fs.js';

export const APP_DATA_LOCATION_FILE = 'app-data-location.yaml';

export interface ResolvedAppDataLocation {
  launchDir: string;
  appDataDir: string;
  locationFile: string;
  pendingCopyFrom: string | null;
}

export interface AppDataLocationState {
  launchDir: string;
  /** Directory currently serving the running process. */
  appDataDir: string;
  /** Directory that the next start will use. */
  configuredAppDataDir: string;
  locationFile: string;
  pendingCopyFrom: string | null;
}

export interface UpdateAppDataLocationOptions {
  launchDir: string;
  /** Directory currently serving the running process. */
  activeDir: string;
  target: string;
  /** Copy the active directory when the target has no config.yaml. Defaults to true. */
  copy?: boolean;
}

function locationFileFor(dir: string): string {
  return path.join(dir, APP_DATA_LOCATION_FILE);
}

function resolveFrom(baseDir: string, value: string): string {
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(baseDir, value);
}

function expandHome(value: string): string {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return (
    rel.length > 0 &&
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  );
}

export async function readAppDataLocationFile(dir: string): Promise<AppDataLocationFile | null> {
  const file = locationFileFor(dir);
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(raw);
  } catch (err) {
    throw new Error(`${file} is not valid YAML: ${(err as Error).message}`);
  }
  const result = appDataLocationFileSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    const detail = issue ? `${issue.path.join('.') || 'file'}: ${issue.message}` : 'invalid file';
    throw new Error(`${file} is invalid: ${detail}`);
  }
  return result.data;
}

export async function writeAppDataLocationFile(
  dir: string,
  data: AppDataLocationFile,
): Promise<void> {
  await ensureDir(dir);
  const file: AppDataLocationFile = {
    schema: 'app-data-location/v1',
    appDataDir: data.appDataDir,
    ...(data.copyFrom ? { copyFrom: data.copyFrom } : {}),
  };
  await atomicWrite(locationFileFor(dir), toYaml(file));
}

async function removeAppDataLocationFile(dir: string): Promise<void> {
  await fs.rm(locationFileFor(dir), { force: true });
}

function rewritePathString(value: string, fromDir: string, toDir: string): string {
  if (!path.isAbsolute(value)) return value;
  const normalized = path.normalize(value);
  const from = path.resolve(fromDir);
  if (normalized === from) return path.resolve(toDir);
  const prefix = from.endsWith(path.sep) ? from : `${from}${path.sep}`;
  if (normalized.startsWith(prefix)) {
    return path.join(path.resolve(toDir), path.relative(from, normalized));
  }
  return value;
}

export function rewritePathReferences(value: unknown, fromDir: string, toDir: string): unknown {
  if (typeof value === 'string') return rewritePathString(value, fromDir, toDir);
  if (Array.isArray(value)) {
    return value.map((item) => rewritePathReferences(item, fromDir, toDir));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = rewritePathReferences(item, fromDir, toDir);
    }
    return out;
  }
  return value;
}

async function rewriteConfigFile(targetDir: string, fromDir: string, toDir = targetDir): Promise<void> {
  const file = path.join(targetDir, 'config.yaml');
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(raw);
  } catch (err) {
    throw new Error(`cannot rewrite ${file}: ${(err as Error).message}`);
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const rewritten = rewritePathReferences(parsed, fromDir, toDir);
    await atomicWrite(file, toYaml(rewritten));
  }
}

async function rewriteProjectsRegistry(targetDir: string, fromDir: string, toDir = targetDir): Promise<void> {
  const file = path.join(targetDir, 'projects.json');
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`cannot rewrite ${file}: ${(err as Error).message}`);
  }
  const rewritten = rewritePathReferences(parsed, fromDir, toDir);
  await atomicWrite(file, `${JSON.stringify(rewritten, null, 2)}\n`);
}

/**
 * Copy an application data directory to a new location and rewrite the
 * configured library/project paths that pointed into the old directory.
 * Runtime locks and the launch locator file are not copied.
 */
export async function copyAppDataDirectory(fromDir: string, toDir: string): Promise<void> {
  const from = path.resolve(fromDir);
  const to = path.resolve(toDir);
  if (from === to) return;
  if (isInside(from, to)) {
    throw new Error(`cannot copy application data into a directory inside ${from}`);
  }
  const sourceStat = await fs.stat(from);
  if (!sourceStat.isDirectory()) {
    throw new Error(`application data source is not a directory: ${from}`);
  }
  await ensureDir(to);
  await fs.cp(from, to, {
    recursive: true,
    force: true,
    filter: (source) => {
      const rel = path.relative(from, source);
      if (!rel) return true;
      const top = rel.split(path.sep)[0];
      if (top === 'locks') return false;
      if (rel === APP_DATA_LOCATION_FILE) return false;
      return true;
    },
  });
  await rewriteConfigFile(to, from);
  await rewriteProjectsRegistry(to, from);
  await rewriteWorkspaceLayouts(to, from);
}

/**
 * Rewrite the per-workspace `config.yaml` and `projects.json` after the whole
 * app-data directory moved, so paths that pointed into the old root keep
 * pointing at the same files under the new root.
 */
async function rewriteWorkspaceLayouts(targetDir: string, fromDir: string): Promise<void> {
  const workspacesDir = path.join(targetDir, 'workspaces');
  const entries = await fs.readdir(workspacesDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const workspaceRoot = path.join(workspacesDir, entry.name);
    await rewriteConfigFile(workspaceRoot, fromDir, targetDir);
    await rewriteProjectsRegistry(workspaceRoot, fromDir, targetDir);
  }
}

/**
 * Copy an application data directory as a faithful pre-migration backup.
 * Unlike `copyAppDataDirectory` no path rewriting happens; deployment locks and
 * the launch locator file are skipped, and the backup directory itself is never
 * copied into.
 */
export async function backupAppDataDirectory(fromDir: string, toDir: string): Promise<void> {
  const from = path.resolve(fromDir);
  const to = path.resolve(toDir);
  if (from === to) return;
  if (isInside(from, to)) {
    throw new Error(`cannot back up application data into a directory inside ${from}`);
  }
  const sourceStat = await fs.stat(from);
  if (!sourceStat.isDirectory()) {
    throw new Error(`application data source is not a directory: ${from}`);
  }
  await ensureDir(to);
  await fs.chmod(to, 0o700).catch(() => undefined);
  await fs.cp(from, to, {
    recursive: true,
    force: true,
    filter: (source) => {
      const abs = path.resolve(source);
      if (abs === to || isInside(to, abs)) return false;
      const rel = path.relative(from, abs);
      if (!rel) return true;
      const top = rel.split(path.sep)[0];
      if (top === 'locks') return false;
      if (rel === APP_DATA_LOCATION_FILE) return false;
      return true;
    },
  });
}

/**
 * Resolve the directory actually serving application data from the launch
 * directory. A locator file in the launch directory can redirect the next
 * start. A pending copy is applied before the target is used.
 */
export async function resolveAppDataLocation(
  launchDir: string,
  options: { applyPendingCopy?: boolean } = {},
): Promise<ResolvedAppDataLocation> {
  const launch = path.resolve(launchDir);
  const locationFile = locationFileFor(launch);
  const file = await readAppDataLocationFile(launch);
  if (!file) {
    return { launchDir: launch, appDataDir: launch, locationFile, pendingCopyFrom: null };
  }
  const target = resolveFrom(launch, expandHome(file.appDataDir));
  if (target === launch) {
    return { launchDir: launch, appDataDir: launch, locationFile, pendingCopyFrom: null };
  }
  const copyFrom = file.copyFrom ? resolveFrom(launch, expandHome(file.copyFrom)) : null;
  if (copyFrom) {
    if (options.applyPendingCopy === false) {
      return { launchDir: launch, appDataDir: target, locationFile, pendingCopyFrom: copyFrom };
    }
    await copyAppDataDirectory(copyFrom, target);
    await writeAppDataLocationFile(launch, { schema: 'app-data-location/v1', appDataDir: target });
  }
  return { launchDir: launch, appDataDir: target, locationFile, pendingCopyFrom: null };
}

export async function readAppDataLocationState(
  launchDir: string,
  activeDir: string,
): Promise<AppDataLocationState> {
  const launch = path.resolve(launchDir);
  const active = path.resolve(activeDir);
  const file = await readAppDataLocationFile(launch);
  let configured = launch;
  let pendingCopyFrom: string | null = null;
  if (file) {
    const target = resolveFrom(launch, expandHome(file.appDataDir));
    if (target !== launch) {
      configured = target;
      if (file.copyFrom) pendingCopyFrom = resolveFrom(launch, expandHome(file.copyFrom));
    }
  }
  return {
    launchDir: launch,
    appDataDir: active,
    configuredAppDataDir: configured,
    locationFile: locationFileFor(launch),
    pendingCopyFrom,
  };
}

/**
 * Persist a new application data location for the next start. The running
 * process keeps using its active directory until it is restarted.
 */
export async function updateAppDataLocation(
  options: UpdateAppDataLocationOptions,
): Promise<AppDataLocationState> {
  const launch = path.resolve(options.launchDir);
  const active = path.resolve(options.activeDir);
  const rawTarget = options.target.trim();
  if (!rawTarget) throw badRequest('app data directory is required');
  if (rawTarget.includes('\0')) throw badRequest('app data directory must not contain NUL');
  const target = resolveFrom(launch, expandHome(rawTarget));
  const locationFile = locationFileFor(launch);

  if (target === launch) {
    await removeAppDataLocationFile(launch);
    return {
      launchDir: launch,
      appDataDir: active,
      configuredAppDataDir: launch,
      locationFile,
      pendingCopyFrom: null,
    };
  }

  if (target === active) {
    if (active === launch) {
      await removeAppDataLocationFile(launch);
    } else {
      await writeAppDataLocationFile(launch, { schema: 'app-data-location/v1', appDataDir: active });
    }
    return {
      launchDir: launch,
      appDataDir: active,
      configuredAppDataDir: active,
      locationFile,
      pendingCopyFrom: null,
    };
  }

  if (isInside(active, target)) {
    throw badRequest(
      'The new app data directory cannot be inside the current app data directory.',
    );
  }

  const targetStat = await fs.stat(target).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (targetStat && !targetStat.isDirectory()) {
    throw badRequest(`app data path is not a directory: ${target}`);
  }
  const configStat = await fs
    .stat(path.join(target, 'config.yaml'))
    .then((stat) => stat.isFile())
    .catch(() => false);
  let copyFrom: string | null = null;
  if (!configStat) {
    if (targetStat) {
      const entries = await fs.readdir(target);
      if (entries.length > 0) {
        throw badRequest(
          `target directory is not empty and has no config.yaml: ${target}`,
        );
      }
    }
    if (options.copy !== false) {
      copyFrom = active;
    }
    await ensureDir(target);
  }
  await writeAppDataLocationFile(launch, {
    schema: 'app-data-location/v1',
    appDataDir: target,
    ...(copyFrom ? { copyFrom } : {}),
  });
  return {
    launchDir: launch,
    appDataDir: active,
    configuredAppDataDir: target,
    locationFile,
    pendingCopyFrom: copyFrom,
  };
}

export function appDataLocationInfo(state: AppDataLocationState): AppDataLocationInfo {
  const active = path.resolve(state.appDataDir);
  const configured = path.resolve(state.configuredAppDataDir);
  return {
    launchDir: path.resolve(state.launchDir),
    appDataDir: active,
    configuredAppDataDir: configured,
    locationFile: state.locationFile,
    pendingCopyFrom: state.pendingCopyFrom,
    restartRequired: configured !== active,
  };
}
