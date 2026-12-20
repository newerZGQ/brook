import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  DEFAULT_DSH_PROFILE,
  resolveDshHome,
  resolveDshProfileHome,
  type DshAgentRuntimeOptions,
} from './config.js';

export const WORKER_PROFILE_PLUGIN = '@brook/dsh-worker-plugin';
export const WORKER_PROFILE_BUNDLES = ['@deepseek-ai/dsh-sdk-minimal'] as const;
export const WORKER_PROFILE_MARKER = 'Managed by Brook DSH adapter';

export const WORKER_PROFILE_PERSONA =
  'You are a workflow worker executing exactly one declared workflow node attempt. Work inside the provided workspace. Use the available file, command, and workflow tools as needed. Ask the project owner only through workflow_ask_user when the task rules allow it. Never ask outside that tool and never attempt to change workflow state.';

export function workerProfilePatch(credentialsPath?: string): string {
  return `# ${WORKER_PROFILE_MARKER}
# Standalone sdk-minimal worker profile with native file and shell tools
# confined to the node's workspace. Brook workflow_* tools are also mounted.
- id: tool-fs
  config:
    read: true
    readImage: true
    write: true
    edit: true
- id: sandbox-policy
  config:
    mode: workspace-write
    workspaceRoot: !!js process.cwd()
- id: system-prompt
  config:
    includeHarnessIdentity: false
    includeRuntimeContext: false
    personaPrefix: ${JSON.stringify(WORKER_PROFILE_PERSONA)}
- insert:
    # Read deployment-layer credentials from DSH_HOME/.credentials.yaml (the
    # same store the Web profile uses); never copy credentials into a project.
    - id: credentials
      name: "@deepseek-ai/dsh-credentials-local"
${
  credentialsPath
    ? `      config:
        path: ${JSON.stringify(credentialsPath)}
`
    : ''
}    - id: brook-workflow-tools
      name: "${WORKER_PROFILE_PLUGIN}"
`;
}

export function resolveWorkerProfileName(options: DshAgentRuntimeOptions): string {
  return options.workerProfile || DEFAULT_DSH_PROFILE;
}

export function resolveWorkerProfileDir(options: DshAgentRuntimeOptions): string {
  return path.join(
    resolveDshProfileHome(options),
    'profiles',
    resolveWorkerProfileName(options),
  );
}

function resolveCredentialsPath(options: DshAgentRuntimeOptions): string | undefined {
  if (options.credentialsPath) return path.resolve(options.credentialsPath);
  const profileHome = resolveDshProfileHome(options);
  const deploymentHome = resolveDshHome(options);
  if (profileHome !== deploymentHome) {
    const shared = path.join(deploymentHome, '.credentials.yaml');
    if (existsSync(shared)) return shared;
  }
  return undefined;
}

/**
 * Resolve the installed worker plugin package. The adapter depends on the
 * plugin, so a packaged installation resolves it from its own node_modules.
 */
export function resolveWorkerPluginDir(options: DshAgentRuntimeOptions): string {
  if (options.workerPluginDir) return path.resolve(options.workerPluginDir);
  const req = createRequire(import.meta.url);
  const manifestPath = req.resolve(`${WORKER_PROFILE_PLUGIN}/package.json`);
  return path.dirname(manifestPath);
}

function ensurePluginLink(profileDir: string, pluginDir: string): void {
  const target = path.join(
    profileDir,
    'node_modules',
    '@brook',
    'dsh-worker-plugin',
  );
  mkdirSync(path.dirname(target), { recursive: true });

  let targetStat: ReturnType<typeof lstatSync> | undefined;
  try {
    targetStat = lstatSync(target);
  } catch {
    targetStat = undefined;
  }
  if (targetStat?.isSymbolicLink()) {
    let current: string | undefined;
    try {
      current = realpathSync(target);
    } catch {
      current = undefined;
    }
    let desired: string;
    try {
      desired = realpathSync(pluginDir);
    } catch {
      desired = path.resolve(pluginDir);
    }
    if (current === desired) return;
    rmSync(target, { recursive: true, force: true });
  } else if (targetStat) {
    return;
  }

  try {
    symlinkSync(pluginDir, target, process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    cpSync(pluginDir, target, { recursive: true, dereference: true });
  }
}

export interface WorkerProfileInstall {
  created: boolean;
  home: string;
  profileName: string;
  profileDir: string;
  pluginDir: string;
}

/**
 * Make the Brook worker profile usable without a manual deployment step.
 * A missing shipped-style profile is created; an existing profile keeps its
 * own user patch, but a missing/broken plugin link is repaired.
 */
export function ensureWorkerProfile(
  options: DshAgentRuntimeOptions,
): WorkerProfileInstall {
  const profileHome = resolveDshProfileHome(options);
  const profileName = resolveWorkerProfileName(options);
  const profileDir = path.join(profileHome, 'profiles', profileName);
  const pluginDir = resolveWorkerPluginDir(options);
  if (!existsSync(pluginDir)) {
    throw new Error(`worker plugin package not found: ${pluginDir}`);
  }

  let created = false;
  const manifestPath = path.join(profileDir, 'package.json');
  if (!existsSync(manifestPath)) {
    created = true;
    mkdirSync(profileDir, { recursive: true });
    const manifest = {
      name: `dsh-profile-${profileName}`,
      private: true,
      dependencies: {
        [WORKER_PROFILE_PLUGIN]: `file:${pluginDir}`,
      },
      dsh: {
        profile: {
          bundles: [...WORKER_PROFILE_BUNDLES],
        },
      },
    };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const workspacePath = path.join(profileDir, 'pnpm-workspace.yaml');
    if (!existsSync(workspacePath)) {
      writeFileSync(
        workspacePath,
        'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
      );
    }
  }
  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  const desiredPatch = workerProfilePatch(resolveCredentialsPath(options));
  if (!existsSync(patchPath)) {
    writeFileSync(patchPath, desiredPatch);
  } else {
    const current = readFileSync(patchPath, 'utf8');
    if (current.startsWith(`# ${WORKER_PROFILE_MARKER}`) && current !== desiredPatch) {
      writeFileSync(patchPath, desiredPatch);
    }
  }

  ensurePluginLink(profileDir, pluginDir);
  return { created, home: profileHome, profileName, profileDir, pluginDir };
}

export interface WorkerProfileStatus {
  profileDir: string;
  manifestPath: string;
  pluginPath: string;
  patchPath: string;
  hasManifest: boolean;
  hasPlugin: boolean;
  mountsPlugin: boolean;
}

export function workerProfileStatus(options: DshAgentRuntimeOptions): WorkerProfileStatus {
  const profileDir = resolveWorkerProfileDir(options);
  const manifestPath = path.join(profileDir, 'package.json');
  const pluginPath = path.join(
    profileDir,
    'node_modules',
    '@brook',
    'dsh-worker-plugin',
    'package.json',
  );
  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  let patch = '';
  try {
    patch = readFileSync(patchPath, 'utf8');
  } catch {
    patch = '';
  }
  return {
    profileDir,
    manifestPath,
    pluginPath,
    patchPath,
    hasManifest: existsSync(manifestPath),
    hasPlugin: existsSync(pluginPath),
    mountsPlugin: patch.includes(WORKER_PROFILE_PLUGIN),
  };
}
