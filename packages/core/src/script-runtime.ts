import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  AGENT_PROTOCOL_VERSION,
  type AgentRuntime,
  type AgentRuntimeDescriptor,
  type AttemptHost,
  type AttemptRequest,
  type AttemptResult,
  type ResolvedAgentProfile,
  type RuntimeHealth,
} from '@brook/agent-runtime';
import { atomicWrite, ensureDir } from './fs.js';

/** Internal runtime id; script nodes do not choose a configurable agent runtime. */
export const SCRIPT_RUNTIME_ID = '__brook_script__';
export const SCRIPT_ADAPTER_VERSION = '0.4.0';

const OUTPUT_LIMIT = 64 * 1024;
const ABORT_GRACE_MS = 1500;
// Node 24 needs --experimental-transform-types for TypeScript enum/namespace
// syntax and still accepts the flag. Node 26 removed the flag; its default
// type-stripping path runs ordinary .mts scripts without it.
const NODE_TYPE_ARGS = process.allowedNodeEnvironmentFlags.has('--experimental-transform-types')
  ? ['--experimental-transform-types']
  : [];

/**
 * The fixed runner gives every script a small typed-by-example context while
 * still running the owner's module as ordinary Node TypeScript. Top-level
 * scripts keep working; a default (or named `run`) export receives `ctx`.
 */
const RUNNER_SOURCE = `import { promises as fs } from 'node:fs';
import path from 'node:path';

const env = process.env;
const contextFile = new URL('./context.json', import.meta.url);
const metadata = JSON.parse(await fs.readFile(contextFile, 'utf8'));

const inputsDir = env.BROOK_INPUTS_DIR;
const currentDir = env.BROOK_CURRENT_DIR;
const stagingDir = env.BROOK_STAGING_DIR;
const workspaceDir = env.BROOK_WORKSPACE_DIR;

const declaredDirectoryInputs = (Array.isArray(metadata.inputs) ? metadata.inputs : [])
  .map((input) => (input && typeof input.path === 'string' ? input.path : ''))
  .filter((value) => value.endsWith('/'));

function normalizeInputPath(relativePath) {
  const value = String(relativePath).replaceAll('\\\\', '/');
  const normalized = path.posix.normalize(value);
  if (normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) {
    throw new Error('path escapes the attempt material area: ' + relativePath);
  }
  return normalized;
}

function isUnderDirectoryInput(normalizedPath) {
  return declaredDirectoryInputs.some(
    (dir) => normalizedPath.startsWith(dir) && normalizedPath.length > dir.length,
  );
}

function resolveInside(baseDir, relativePath) {
  const candidate = path.resolve(baseDir, String(relativePath));
  const root = path.resolve(baseDir);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    throw new Error('path escapes attempt material area: ' + relativePath);
  }
  return candidate;
}

async function readText(baseDir, relativePath) {
  return fs.readFile(resolveInside(baseDir, relativePath), 'utf8');
}

async function writeText(baseDir, relativePath, content) {
  const target = resolveInside(baseDir, relativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, String(content), 'utf8');
}

const context = {
  ...metadata,
  env,
  inputsDir,
  currentDir,
  stagingDir,
  workspaceDir,
  readInput: (relativePath) => {
    const normalized = normalizeInputPath(relativePath);
    if (isUnderDirectoryInput(normalized)) {
      return readText(workspaceDir, normalized);
    }
    return readText(inputsDir, normalized);
  },
  readArtifact: (relativePath) => readText(currentDir, relativePath),
  writeArtifact: (relativePath, content) => writeText(stagingDir, relativePath, content),
};

const stageModule = await import('./stage.mts');
const handler =
  typeof stageModule.default === 'function'
    ? stageModule.default
    : typeof stageModule.run === 'function'
      ? stageModule.run
      : null;
if (handler) await handler(context);
`;

const ALLOWED_ENV = [
  'PATH',
  'HOME',
  'USER',
  'LANG',
  'LC_ALL',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
] as const;

function scriptOptions(profile: ResolvedAgentProfile): {
  source: string;
  env: Record<string, string>;
} | null {
  const options = profile.options;
  if (typeof options.source !== 'string' || !options.source.trim()) return null;
  const env: Record<string, string> = {};
  if (options.env && typeof options.env === 'object' && !Array.isArray(options.env)) {
    for (const [key, value] of Object.entries(options.env)) {
      if (typeof value === 'string') env[key] = value;
    }
  }
  return { source: options.source, env };
}

function buildChildEnv(
  request: AttemptRequest,
  configuredEnv: Record<string, string>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ALLOWED_ENV) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  Object.assign(env, configuredEnv);
  Object.assign(env, {
    BROOK_PROJECT_ID: request.projectId,
    BROOK_PROJECT_NAME: request.task.projectName,
    BROOK_NODE_ID: request.nodeId,
    BROOK_NODE_TITLE: request.task.nodeTitle,
    BROOK_ROUND: String(request.round),
    BROOK_ATTEMPT: String(request.attempt),
    BROOK_PASS_METHOD: request.task.passMethod,
    BROOK_ATTEMPT_DIR: request.materials.attemptDir,
    BROOK_INPUTS_DIR: request.materials.workspaceDir,
    BROOK_CURRENT_DIR: request.materials.workspaceDir,
    BROOK_STAGING_DIR: request.materials.workspaceDir,
    BROOK_WORKSPACE_DIR: request.materials.workspaceDir,
  });
  return env;
}

function captureOutput(stream: NodeJS.ReadableStream): { text: string; truncated: boolean } {
  const state = { text: '', truncated: false };
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    if (state.text.length >= OUTPUT_LIMIT) {
      state.truncated = true;
      return;
    }
    const remaining = OUTPUT_LIMIT - state.text.length;
    if (chunk.length > remaining) {
      state.text += chunk.slice(0, remaining);
      state.truncated = true;
    } else {
      state.text += chunk;
    }
  });
  return state;
}

export class ScriptRuntime implements AgentRuntime {
  readonly id = SCRIPT_RUNTIME_ID;
  readonly adapterVersion = SCRIPT_ADAPTER_VERSION;
  readonly protocolVersion = AGENT_PROTOCOL_VERSION;

  describe(): AgentRuntimeDescriptor {
    return {
      id: this.id,
      displayName: 'TypeScript stage script',
      capabilities: {
        ioBindings: ['sandbox-fs'],
        sessionTrace: 'project-files',
        progressEvents: false,
        cancellation: 'process',
        userQuestions: false,
      },
    };
  }

  async health(): Promise<RuntimeHealth> {
    return { ok: true, version: SCRIPT_ADAPTER_VERSION, checkedAt: new Date().toISOString() };
  }

  async start(request: AttemptRequest, host: AttemptHost): Promise<AttemptResult> {
    const options = scriptOptions(request.profile);
    if (!options) {
      return {
        status: 'failed',
        code: 'script_invalid',
        message: 'script worker has no TypeScript source',
      };
    }
    if (host.signal.aborted) {
      return { status: 'failed', code: 'aborted', message: 'attempt stopped before script started' };
    }

    const scriptDir = path.join(request.materials.attemptDir, 'script');
    await ensureDir(scriptDir);
    await atomicWrite(path.join(scriptDir, 'stage.mts'), options.source);
    await atomicWrite(path.join(scriptDir, 'runner.mjs'), RUNNER_SOURCE);
    await atomicWrite(
      path.join(scriptDir, 'context.json'),
      `${JSON.stringify(
        {
          projectId: request.projectId,
          projectName: request.task.projectName,
          nodeId: request.nodeId,
          nodeTitle: request.task.nodeTitle,
          round: request.round,
          attempt: request.attempt,
          passMethod: request.task.passMethod,
          variables: request.task.variables,
          inputs: request.task.inputs,
          outputs: request.task.outputs,
          openChangeRequests: request.task.openChangeRequests,
          openComments: request.task.openComments,
          reworkDocuments: request.task.reworkDocuments.map((doc) => ({
            requestId: doc.requestId,
            sourceNode: doc.sourceNode,
            sourceRound: doc.sourceRound,
            path: doc.path,
            description: doc.description,
            required: doc.required,
            round: doc.round,
            sha256: doc.sha256,
            bytes: doc.bytes,
            content: doc.content,
          })),
        },
        null,
        2,
      )}\n`,
    );

    const child = spawn(
      process.execPath,
      [...NODE_TYPE_ARGS, path.join(scriptDir, 'runner.mjs')],
      {
        cwd: request.materials.workspaceDir,
        env: buildChildEnv(request, options.env),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const stdout = captureOutput(child.stdout);
    const stderr = captureOutput(child.stderr);
    let aborted = false;
    let killTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      aborted = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), ABORT_GRACE_MS);
      killTimer.unref?.();
    };
    host.signal.addEventListener('abort', onAbort, { once: true });
    if (host.signal.aborted) onAbort();

    try {
      const close = await new Promise<
        { code: number | null; signal: NodeJS.Signals | null } | { error: Error }
      >((resolve) => {
        child.once('error', (error) => resolve({ error }));
        child.once('close', (code, signal) => resolve({ code, signal }));
      });
      if ('error' in close) {
        return {
          status: 'failed',
          code: 'script_spawn_failed',
          message: String(close.error.message ?? close.error),
        };
      }
      if (aborted) {
        return { status: 'failed', code: 'aborted', message: 'script was stopped' };
      }
      if (close.code === 0) {
        const summary = stdout.text.trim();
        return {
          status: 'succeeded',
          ...(summary ? { summary: summary.slice(0, 4000) } : {}),
        };
      }
      const detail = (stderr.text.trim() || stdout.text.trim()).slice(0, 4000);
      const why =
        close.code !== null
          ? `script exited with code ${close.code}`
          : `script was terminated by signal ${close.signal ?? 'unknown'}`;
      return {
        status: 'failed',
        code: 'script_error',
        message: detail ? `${why}: ${detail}` : why,
      };
    } finally {
      host.signal.removeEventListener('abort', onAbort);
      if (killTimer) clearTimeout(killTimer);
    }
  }
}

/** Exported for tests so the runner source cannot silently drift from expectations. */
export const scriptRunnerSource = RUNNER_SOURCE;
