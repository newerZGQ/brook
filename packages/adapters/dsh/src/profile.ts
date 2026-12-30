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
import os from 'node:os';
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
  'You are a workflow worker executing exactly one declared workflow agent attempt. Work inside the provided workspace or any additional writable directories the task allows. Use the available file, command, and workflow tools as needed. Ask the project owner only through workflow_ask_user when the task rules allow it. Never ask outside that tool and never attempt to change workflow state.';

/**
 * pi-ai provider route rows for a profile whose base bundle (sdk-minimal)
 * only ships the official DeepSeek route. The adapter row mounts pi-ai
 * dormant; the provider rows below register the configured routes.
 */
function providerRoutesPatch(
  providerRoutes: Record<string, Record<string, unknown>> | undefined,
): string {
  const entries = Object.entries(providerRoutes ?? {});
  if (entries.length === 0) return '';
  const lines = [
    '    # pi-ai provider routes from the DSH runtime `providerRoutes` option.',
    '    - id: llm-pi-ai',
    '      name: "@deepseek-ai/dsh-llm-pi-ai"',
  ];
  for (const [provider, config] of entries) {
    if (!/^[A-Za-z0-9._-]+$/.test(provider)) {
      throw new Error(
        `providerRoutes key must contain only letters, digits, ".", "_" or "-": ${provider}`,
      );
    }
    if (typeof config !== 'object' || config === null || Array.isArray(config)) {
      throw new Error(`providerRoutes["${provider}"] must be a mapping`);
    }
    lines.push(
      `    - id: "llm-pi-ai-${provider}"`,
      '      name: "@deepseek-ai/dsh-llm-pi-ai/provider"',
      `      config: ${JSON.stringify({ ...config, provider })}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export function workerProfilePatch(
  credentialsPath?: string,
  providerRoutes?: Record<string, Record<string, unknown>>,
): string {
  return `# ${WORKER_PROFILE_MARKER}
# Standalone sdk-minimal worker profile with native file and shell tools
# confined to the agent's workspace plus per-attempt writable roots.
# Brook workflow_* tools are also mounted.
- id: filesystem
  disabled: true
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
    # Replace fs-local with the sandbox-enforcing backend so native file tools
    # honor the same workspace-write policy as shell commands.
    - id: brook-worker-filesystem
      name: "@deepseek-ai/dsh-fs-sandbox"
      config:
        cwd: !!js process.cwd()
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
}${providerRoutesPatch(providerRoutes)}    - id: brook-workflow-tools
      name: "${WORKER_PROFILE_PLUGIN}"
`;
}

export function resolveWorkerProfileName(options: DshAgentRuntimeOptions): string {
  return options.workerProfile || DEFAULT_DSH_PROFILE;
}

export const DEFAULT_CHAT_PROFILE = 'brook-agent';
export const CHAT_PROFILE_MARKER = 'Managed by Brook DSH adapter — agent conversation profile';

export function resolveChatProfileName(options: DshAgentRuntimeOptions): string {
  return options.chatProfile || DEFAULT_CHAT_PROFILE;
}

export function resolveChatProfileDir(options: DshAgentRuntimeOptions): string {
  return path.join(
    resolveDshProfileHome(options),
    'profiles',
    resolveChatProfileName(options),
  );
}

/**
 * Resolve shared Context read/write paths to existing physical absolute
 * directories. DSH's additionalWritableRoots rejects missing paths,
 * non-directories and symlinks on every call, so normalize them once here.
 */
export function resolveConversationWritableRoots(
  configured: string[] | undefined,
): string[] {
  if (configured === undefined) return [];
  if (!Array.isArray(configured)) {
    throw new Error('Context read/write paths must be an array of absolute directory paths');
  }
  const roots: string[] = [];
  for (const raw of configured) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new Error('Context read/write path entries must be non-empty strings');
    }
    let candidate = raw.trim();
    if (candidate === '~' || candidate.startsWith('~/')) {
      candidate = path.join(os.homedir(), candidate.slice(1));
    }
    if (!path.isAbsolute(candidate)) {
      throw new Error(`conversation writable path must be absolute: ${raw}`);
    }
    let stat;
    try {
      stat = lstatSync(candidate);
    } catch {
      throw new Error(`conversation writable path does not exist: ${raw}`);
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`conversation writable path must not be a symlink: ${raw}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`conversation writable path must be a directory: ${raw}`);
    }
    const physical = realpathSync(candidate);
    if (!roots.includes(physical)) roots.push(physical);
  }
  return roots;
}

/**
 * The conversation profile is read-only and tool-less by default. When the
 * owner explicitly configures writable roots, native file and shell tools are
 * enabled under DSH's workspace-write sandbox: writes are confined to those
 * roots, the conversation workspace and OS temp dirs. DSH does not confine
 * reads once file tools are enabled; this is called out in the settings UI.
 */
export function chatProfilePatch(
  credentialsPath?: string,
  contextPaths: string[] = [],
  providerRoutes?: Record<string, Record<string, unknown>>,
  hasReadableContextPaths = false,
): string {
  const toolsEnabled = contextPaths.length > 0 || hasReadableContextPaths;
  const fileAndShellTools =
    contextPaths.length === 0
      ? hasReadableContextPaths
        ? `# Shared Context read-only paths are configured. Native file reads are enabled;
# writes and shell remain disabled.
- id: persistent-bash
  disabled: true
- id: persistent-pwsh
  disabled: true
- id: filesystem
  disabled: true
- id: tool-fs
  config:
    read: true
    readImage: true
    write: false
    edit: false
- id: sandbox-policy
  config:
    mode: read-only
    workspaceRoot: !!js process.cwd()
`
        : `# Conversation-only sdk-minimal profile. Native shell and filesystem tools are
# disabled; model writes go through the per-turn Brook MCP tool bridge.
- id: persistent-bash
  disabled: true
- id: persistent-pwsh
  disabled: true
- id: tool-fs
  config:
    read: false
    readImage: false
    write: false
    edit: false
- id: sandbox-policy
  config:
    mode: read-only
    workspaceRoot: !!js process.cwd()
`
      : `# The owner configured shared Context read/write paths. Native file and shell tools
# are enabled under workspace-write. Reads use DSH's normal unconfined policy;
# writes are limited to the workspace, these roots, and OS temp directories.
- id: persistent-bash
  disabled: !!js process.platform === 'win32'
- id: persistent-pwsh
  disabled: !!js process.platform !== 'win32'
- id: filesystem
  disabled: true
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
    additionalWritableRoots:
${contextPaths.map((root) => `      - ${JSON.stringify(root)}`).join('\n')}
`;
  return `# ${CHAT_PROFILE_MARKER}
${fileAndShellTools}- insert:
${toolsEnabled ? `    # Replace fs-local with the sandbox-enforcing backend. A loader patch\n    # cannot rename an existing row, so disable it and insert the provider.\n    - id: brook-conversation-filesystem\n      name: "@deepseek-ai/dsh-fs-sandbox"\n      config:\n        cwd: !!js process.cwd()\n` : ''}    # Resolve deployment-layer credentials when the profile home is separate.
    # This uses the same DSH credentials store as the workflow worker profile.
    - id: credentials
      name: "@deepseek-ai/dsh-credentials-local"
${
  credentialsPath
    ? `      config:
        path: ${JSON.stringify(credentialsPath)}
`
    : ''
}${providerRoutesPatch(providerRoutes)}
`;
}


export interface ChatProfileInstall {
  created: boolean;
  home: string;
  profileName: string;
  profileDir: string;
}

/** Create/refresh the restricted DSH conversation profile on demand. */
export function ensureChatProfile(
  options: DshAgentRuntimeOptions,
  writableRoots: string[] = [],
  hasReadableContextPaths = false,
): ChatProfileInstall {
  const profileHome = resolveDshProfileHome(options);
  const profileName = resolveChatProfileName(options);
  const profileDir = path.join(profileHome, 'profiles', profileName);
  let created = false;
  const manifestPath = path.join(profileDir, 'package.json');
  if (!existsSync(manifestPath)) {
    created = true;
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(
      manifestPath,
      `${JSON.stringify(
        {
          name: `dsh-profile-${profileName}`,
          private: true,
          dsh: { profile: { bundles: [...WORKER_PROFILE_BUNDLES] } },
        },
        null,
        2,
      )}\n`,
    );
    const workspacePath = path.join(profileDir, 'pnpm-workspace.yaml');
    if (!existsSync(workspacePath)) {
      writeFileSync(
        workspacePath,
        'packages:\n  - .\n\nagentLinker: hoisted\nautoInstallPeers: false\n',
      );
    }
  }
  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  const desiredPatch = chatProfilePatch(
    resolveCredentialsPath(options),
    resolveConversationWritableRoots(writableRoots),
    options.providerRoutes,
    hasReadableContextPaths,
  );
  if (!existsSync(patchPath)) {
    writeFileSync(patchPath, desiredPatch);
  } else {
    const current = readFileSync(patchPath, 'utf8');
    if (current.startsWith(`# ${CHAT_PROFILE_MARKER}`) && current !== desiredPatch) {
      writeFileSync(patchPath, desiredPatch);
    }
  }
  return { created, home: profileHome, profileName, profileDir };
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
        'packages:\n  - .\n\nagentLinker: hoisted\nautoInstallPeers: false\n',
      );
    }
  }
  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  const desiredPatch = workerProfilePatch(resolveCredentialsPath(options), options.providerRoutes);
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
