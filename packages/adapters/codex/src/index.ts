import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Codex } from '@openai/codex-sdk';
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

export interface CodexAgentRuntimeOptions {
  /** Path to the Codex CLI. Defaults to the @openai/codex binary resolved by the SDK. */
  codexPath?: string;
  /** Extra deployment-layer environment variables. */
  env?: Record<string, string>;
  /** Codex CLI config overrides (structured). */
  config?: Record<string, unknown>;
  /** Raw --config overrides. */
  configOverrides?: string[];
  baseUrl?: string;
  apiKey?: string;
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
  approvalPolicy?: 'never' | 'on-request' | 'on-failure' | 'untrusted';
  networkAccessEnabled?: boolean;
  webSearchMode?: 'disabled' | 'cached' | 'indexed' | 'live';
  skipGitRepoCheck?: boolean;
}

const PLATFORM_PACKAGE: Record<string, string> = {
  'x86_64-unknown-linux-musl': '@openai/codex-linux-x64',
  'aarch64-unknown-linux-musl': '@openai/codex-linux-arm64',
  'x86_64-apple-darwin': '@openai/codex-darwin-x64',
  'aarch64-apple-darwin': '@openai/codex-darwin-arm64',
  'x86_64-pc-windows-msvc': '@openai/codex-win32-x64',
  'aarch64-pc-windows-msvc': '@openai/codex-win32-arm64',
};

function targetTriple(): string {
  const { platform, arch } = process;
  if ((platform === 'linux' || platform === 'android') && arch === 'x64') {
    return 'x86_64-unknown-linux-musl';
  }
  if ((platform === 'linux' || platform === 'android') && arch === 'arm64') {
    return 'aarch64-unknown-linux-musl';
  }
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin';
  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin';
  if (platform === 'win32' && arch === 'x64') return 'x86_64-pc-windows-msvc';
  if (platform === 'win32' && arch === 'arm64') return 'aarch64-pc-windows-msvc';
  throw new Error(`Unsupported platform for Codex SDK: ${platform} (${arch})`);
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function bundledCodexBinary(): string {
  const triple = targetTriple();
  const platformPackage = PLATFORM_PACKAGE[triple];
  if (!platformPackage) throw new Error(`Unsupported Codex target triple: ${triple}`);
  const req = createRequire(import.meta.url);
  const codexPkgPath = req.resolve('@openai/codex/package.json');
  const platformPkgPath = createRequire(codexPkgPath).resolve(`${platformPackage}/package.json`);
  const vendorRoot = path.join(path.dirname(platformPkgPath), 'vendor');
  const binaryName = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const packageRoot = path.join(vendorRoot, triple);
  const candidates = [
    path.join(packageRoot, 'bin', binaryName),
    path.join(packageRoot, 'codex', binaryName),
  ];
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  throw new Error(
    `Unable to locate the Codex CLI binary for ${triple}. Ensure @openai/codex is installed with its optional platform package.`,
  );
}

function resolveExecutable(name: string): string | undefined {
  if (name.includes('/') || path.isAbsolute(name)) {
    const candidate = path.resolve(name);
    return existsSync(candidate) ? candidate : undefined;
  }
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return path.resolve(candidate);
  }
  return undefined;
}

function safeResolve(base: string, rel: string): string {
  const candidate = path.resolve(base, rel);
  const root = path.resolve(base);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    throw new Error(`path escapes the attempt sandbox: ${rel}`);
  }
  return candidate;
}

async function copyRegularTree(src: string, dest: string): Promise<void> {
  const st = await fs.lstat(src).catch(() => null);
  if (!st || st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    await fs.mkdir(dest, { recursive: true });
    for (const entry of await fs.readdir(src, { withFileTypes: true })) {
      await copyRegularTree(path.join(src, entry.name), path.join(dest, entry.name));
    }
  } else if (st.isFile()) {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(src, dest);
  }
}

async function copyPath(srcBase: string, destBase: string, rel: string): Promise<void> {
  const src = safeResolve(srcBase, rel);
  const dest = safeResolve(destBase, rel);
  await copyRegularTree(src, dest);
}

function sha256(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

async function readSandboxFile(
  file: string,
): Promise<{ content: string; hash: string; mtimeMs: number } | null> {
  const st = await fs.lstat(file).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isFile()) return null;
  const buffer = await fs.readFile(file);
  if (buffer.includes(0)) {
    throw new Error(`declared output ${file} is binary; workflow outputs must be text`);
  }
  return { content: buffer.toString('utf8'), hash: sha256(buffer), mtimeMs: st.mtimeMs };
}

function renderPrompt(request: AttemptRequest): string {
  const task = request.task;
  const lines: string[] = [];
  lines.push('You are executing one workflow node attempt for Brook.');
  lines.push('');
  lines.push(`Project: ${task.projectName} (${task.projectId})`);
  lines.push(`Node: ${task.nodeTitle} (${task.nodeId})`);
  lines.push(`Round: ${task.round} · Attempt: ${task.attempt} · Pass method: ${task.passMethod}`);
  lines.push('');
  lines.push('The workflow engine owns all node state. Do not attempt to approve, reject, retry, or change workflow state.');
  lines.push('');
  lines.push('## Stage task');
  lines.push('');
  lines.push(task.prompt);
  lines.push('');
  lines.push('## Working directory and declared inputs');
  lines.push('');
  lines.push(
    'You are working inside an isolated per-attempt workspace. Declared inputs are copied at their workspace-relative paths and are read-only snapshots for reference.',
  );
  lines.push('');
  if (task.inputs.length === 0) {
    lines.push('No inputs are declared.');
  } else {
    for (const input of task.inputs) {
      lines.push(
        `- ${input.path} — ${input.required ? 'required' : 'optional'}${
          input.description ? ` — ${input.description}` : ''
        }`,
      );
    }
    lines.push('');
    lines.push('Read each declared input from the same relative path inside this workspace.');
  }
  lines.push('');
  lines.push('## Declared outputs');
  lines.push('');
  if (task.outputs.length === 0) {
    lines.push('No outputs are declared.');
  } else {
    for (const output of task.outputs) {
      lines.push(
        `- ${output.path} — ${output.required ? 'required' : 'optional'}${
          output.description ? ` — ${output.description}` : ''
        }`,
      );
    }
    lines.push('');
    lines.push(
      'Previous versions of declared outputs, when they exist, are present at the same relative path; modify them in place. Write each output to its exact declared relative path. Only files written or modified during this attempt are committed. Every required output must be written or modified during this attempt. Do not create undeclared output files.',
    );
  }
  lines.push('');
  if (task.openChangeRequests.length > 0) {
    lines.push('## Open change requests for this node');
    lines.push('');
    for (const cr of task.openChangeRequests) {
      lines.push(`- From ${cr.sourceNode} (${cr.id}): ${cr.comment}`);
    }
    lines.push('');
  }
  if (task.openComments.length > 0) {
    lines.push('## Open comments for this node');
    lines.push('');
    for (const comment of task.openComments) {
      lines.push(`- (${comment.id}) ${comment.body}`);
    }
    lines.push('');
  }
  lines.push('## Execution rules');
  lines.push('');
  lines.push('- Only write files inside this working directory.');
  lines.push('- Do not ask the user questions; there is no interactive human in this attempt.');
  lines.push('- A final chat summary does not replace the required output files.');
  lines.push('- Do not attempt to approve, reject, or change workflow state; the workflow engine owns state transitions.');
  lines.push('');
  lines.push('Finish with a short plain-text summary. The summary does not replace the written output artifacts.');
  return lines.join('\n');
}

export class CodexAgentRuntime implements AgentRuntime {
  readonly id = 'codex';
  readonly adapterVersion = '0.5.0';
  readonly protocolVersion = AGENT_PROTOCOL_VERSION;
  private readonly healthCache = new Map<
    string,
    { at: number; profileKey: string; result: RuntimeHealth }
  >();

  constructor(private readonly options: CodexAgentRuntimeOptions = {}) {}

  private resolveCodexPath(): string {
    if (this.options.codexPath) {
      const resolved = resolveExecutable(this.options.codexPath);
      if (!resolved) throw new Error(`Codex executable not found: ${this.options.codexPath}`);
      return resolved;
    }
    return bundledCodexBinary();
  }

  private childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    const allow = [
      'PATH',
      'HOME',
      'USER',
      'LOGNAME',
      'SHELL',
      'LANG',
      'LC_ALL',
      'TZ',
      'TMPDIR',
      'TEMP',
      'TMP',
      'XDG_CONFIG_HOME',
      'XDG_CACHE_HOME',
      'XDG_DATA_HOME',
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'NO_PROXY',
      'http_proxy',
      'https_proxy',
      'no_proxy',
      'SSL_CERT_FILE',
      'NODE_EXTRA_CA_CERTS',
      'CODEX_HOME',
      'CODEX_API_KEY',
      'OPENAI_API_KEY',
      'OPENAI_BASE_URL',
      'OPENAI_ORG_ID',
      'OPENAI_PROJECT_ID',
    ];
    for (const key of allow) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    Object.assign(env, this.options.env ?? {});
    Object.assign(env, extra);
    return env;
  }

  describe(): AgentRuntimeDescriptor {
    return {
      id: this.id,
      displayName: 'OpenAI Codex worker (Codex SDK adapter)',
      capabilities: {
        ioBindings: ['sandbox-fs'],
        sessionTrace: 'project-ref',
        progressEvents: false,
        cancellation: 'process',
      },
    };
  }

  async health(profile: ResolvedAgentProfile): Promise<RuntimeHealth> {
    const model = profile.options.model;
    const profileKey = `${profile.id}:${String(model ?? '')}`;
    const cached = this.healthCache.get(profile.id);
    if (cached && cached.profileKey === profileKey && Date.now() - cached.at < 5000) {
      return cached.result;
    }
    let result: RuntimeHealth;
    try {
      const bin = this.resolveCodexPath();
      const version = spawnSync(bin, ['--version'], {
        env: this.childEnv({}),
        encoding: 'utf8',
        timeout: 10000,
      });
      if (version.error) {
        result = {
          ok: false,
          details: `cannot execute Codex CLI ${bin}: ${version.error.message}`,
          checkedAt: new Date().toISOString(),
        };
      } else if (version.status !== 0) {
        result = {
          ok: false,
          details: `codex --version exited with ${version.status}: ${(version.stderr ?? '').trim().slice(0, 300)}`,
          checkedAt: new Date().toISOString(),
        };
      } else {
        result = {
          ok: true,
          version: (version.stdout || version.stderr).trim(),
          details:
            typeof model === 'string' && model
              ? `Codex SDK ready; model ${model}`
              : 'Codex SDK ready; model uses Codex default',
          checkedAt: new Date().toISOString(),
        };
      }
    } catch (error) {
      result = {
        ok: false,
        details: (error as Error).message,
        checkedAt: new Date().toISOString(),
      };
    }
    this.healthCache.set(profile.id, { at: Date.now(), profileKey, result });
    return result;
  }

  async start(request: AttemptRequest, host: AttemptHost): Promise<AttemptResult> {
    if (host.signal.aborted) {
      return { status: 'aborted', message: 'attempt aborted before start' };
    }
    const sandboxDir = path.join(request.materials.attemptDir, 'codex-workspace');
    await fs.rm(sandboxDir, { recursive: true, force: true });
    await fs.mkdir(sandboxDir, { recursive: true });

    try {
      for (const input of request.task.inputs) {
        await copyPath(request.materials.inputsDir, sandboxDir, input.path);
      }
      for (const output of request.task.outputs) {
        await copyPath(request.materials.currentDir, sandboxDir, output.path);
      }
    } catch (error) {
      return {
        status: 'failed',
        code: 'adapter_error',
        message: `failed to prepare Codex attempt workspace: ${(error as Error).message}`,
      };
    }

    const initialOutputs = new Map<string, { hash: string; mtimeMs: number } | null>();
    for (const output of request.task.outputs) {
      const file = safeResolve(sandboxDir, output.path);
      const existing = await readSandboxFile(file).catch(() => null);
      initialOutputs.set(
        output.path,
        existing ? { hash: existing.hash, mtimeMs: existing.mtimeMs } : null,
      );
    }

    let codexPath: string | undefined;
    try {
      codexPath = this.resolveCodexPath();
    } catch (error) {
      return {
        status: 'failed',
        code: 'agent_unavailable',
        message: (error as Error).message,
      };
    }

    const model =
      typeof request.profile.options.model === 'string' && request.profile.options.model
        ? request.profile.options.model
        : undefined;
    const reasoningEffort =
      typeof request.profile.options.reasoningEffort === 'string' &&
      request.profile.options.reasoningEffort
        ? request.profile.options.reasoningEffort
        : undefined;

    const codex = new Codex({
      codexPathOverride: codexPath,
      env: this.childEnv({}) as Record<string, string>,
      ...(this.options.baseUrl ? { baseUrl: this.options.baseUrl } : {}),
      ...(this.options.apiKey ? { apiKey: this.options.apiKey } : {}),
      ...(this.options.config ? { config: this.options.config as never } : {}),
      ...(this.options.configOverrides ? { configOverrides: this.options.configOverrides } : {}),
    });
    const thread = codex.startThread({
      workingDirectory: sandboxDir,
      skipGitRepoCheck: this.options.skipGitRepoCheck ?? true,
      sandboxMode: this.options.sandboxMode ?? 'workspace-write',
      approvalPolicy: this.options.approvalPolicy ?? 'never',
      networkAccessEnabled: this.options.networkAccessEnabled ?? false,
      webSearchMode: this.options.webSearchMode ?? 'disabled',
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { modelReasoningEffort: reasoningEffort as never } : {}),
    });

    try {
      const turn = await thread.run(renderPrompt(request), { signal: host.signal });
      if (host.signal.aborted) {
        return { status: 'aborted', message: 'attempt aborted', sessionRef: thread.id ?? undefined };
      }
      for (const output of request.task.outputs) {
        const file = safeResolve(sandboxDir, output.path);
        const result = await readSandboxFile(file);
        if (!result) continue;
        const initial = initialOutputs.get(output.path) ?? null;
        if (initial && result.hash === initial.hash && result.mtimeMs === initial.mtimeMs) {
          continue;
        }
        await host.tools.writeArtifact(output.path, result.content);
      }
      return {
        status: 'succeeded',
        summary:
          turn.finalResponse.trim().slice(0, 2000) ||
          `Codex SDK worker completed node ${request.nodeId} round ${request.round}`,
        sessionRef: thread.id ?? undefined,
      };
    } catch (error) {
      if (host.signal.aborted) {
        return { status: 'aborted', message: 'attempt aborted', sessionRef: thread.id ?? undefined };
      }
      return {
        status: 'failed',
        code: 'agent_error',
        message: (error as Error).message || String(error),
        sessionRef: thread.id ?? undefined,
      };
    }
  }

  async dispose(): Promise<void> {
    // Each attempt spawns and reaps its own Codex CLI process.
  }
}
