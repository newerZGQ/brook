import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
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

export interface DshAgentRuntimeOptions {
  /** Executable name or absolute path. Defaults to `dsh`. */
  executable?: string;
  /** Deployment-layer DSH_HOME (profiles, plugins, credentials). Never a project path. */
  home?: string;
  /** Worker profile installed in the deployment DSH_HOME. Defaults to `workflow-worker`. */
  workerProfile?: string;
  /** Extra deployment-layer environment variables (for example a provider key). */
  env?: Record<string, string>;
  /** Grace periods for terminating a worker process. */
  shutdownGraceMs?: number;
  terminationGraceMs?: number;
}

interface JsonRpcPending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  cleanup(): void;
}

class JsonRpcClient {
  private buffer = '';
  private nextId = 1;
  private failure: Error | null = null;
  private readonly pending = new Map<number, JsonRpcPending>();

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onData(chunk));
    child.on('error', (error) => this.fail(error));
    child.on('close', (code, signal) => {
      this.fail(
        new Error(
          `DSH worker exited (code ${code === null ? 'null' : code}, signal ${
            signal === null ? 'null' : signal
          })`,
        ),
      );
    });
    child.stdin.on('error', () => undefined);
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pending.clear();
  }

  request(method: string, params: object | undefined, signal?: AbortSignal): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    if (signal?.aborted) return Promise.reject(new Error('aborted'));
    const id = this.nextId++;
    const message = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params === undefined ? {} : { params }),
    };
    return new Promise<unknown>((resolve, reject) => {
      let cleanup = (): void => undefined;
      if (signal) {
        const onAbort = (): void => {
          const pending = this.pending.get(id);
          if (!pending) return;
          this.pending.delete(id);
          pending.cleanup();
          pending.reject(new Error('aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      this.pending.set(id, {
        resolve: (value) => {
          cleanup();
          resolve(value);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
        cleanup,
      });
      try {
        this.child.stdin.write(`${JSON.stringify(message)}\n`);
      } catch (error) {
        this.pending.delete(id);
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) break;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (!message || typeof message !== 'object') continue;
      const frame = message as Record<string, unknown>;
      const id = frame.id;
      const method = frame.method;
      if (id !== undefined && typeof method === 'string') {
        // The worker does not support server-to-client requests (approvals or
        // user questions); fail closed instead of hanging the turn.
        try {
          this.child.stdin.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id,
              error: { code: -32601, message: 'client does not support requests' },
            })}\n`,
          );
        } catch {
          // The process is going away; pending requests will reject on close.
        }
        continue;
      }
      if (id === undefined || (typeof id !== 'number' && typeof id !== 'string')) continue;
      const pending = this.pending.get(id as number);
      if (!pending) continue;
      this.pending.delete(id as number);
      if (frame.error) {
        const error = frame.error as { message?: unknown; data?: unknown };
        pending.reject(
          new Error(
            typeof error.message === 'string' ? error.message : 'DSH JSON-RPC error',
          ),
        );
      } else {
        pending.resolve(frame.result);
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForExit(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (exited: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', onExit);
  });
}

async function terminateProcess(child: ChildProcessWithoutNullStreams, graceMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill('SIGTERM');
  } catch {
    // Process already gone.
  }
  if (await waitForExit(child, graceMs)) return;
  try {
    child.kill('SIGKILL');
  } catch {
    // Process already gone.
  }
  await waitForExit(child, 1000);
}

function renderTaskPrompt(request: AttemptRequest): string {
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
  lines.push('## Declared inputs (read-only snapshots)');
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
    lines.push('Use workflow_list_inputs to check availability and workflow_read_input(path) to read text.');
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
      'Write each output with workflow_write_artifact(path, content). Every required output must be written during this attempt. workflow_read_artifact(path) returns the current pre-attempt content of a declared output.',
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
  for (const rule of task.rules) {
    lines.push(`- ${rule}`);
  }
  lines.push('');
  lines.push('Finish with a short plain-text summary. The summary does not replace the written output artifacts.');
  return lines.join('\n');
}

export class DshAgentRuntime implements AgentRuntime {
  readonly id = 'dsh';
  readonly adapterVersion = '0.4.0';
  readonly protocolVersion = AGENT_PROTOCOL_VERSION;
  private readonly healthCache = new Map<
    string,
    { at: number; profileKey: string; result: RuntimeHealth }
  >();
  private readonly activeChildren = new Set<ChildProcessWithoutNullStreams>();

  constructor(private readonly options: DshAgentRuntimeOptions = {}) {}

  private executable(): string {
    return this.options.executable ?? 'dsh';
  }

  private workerProfile(): string {
    return this.options.workerProfile ?? 'workflow-worker';
  }

  private home(): string {
    return (
      this.options.home ||
      process.env.DSH_HOME ||
      path.join(os.homedir(), '.dsh')
    );
  }

  describe(): AgentRuntimeDescriptor {
    return {
      id: this.id,
      displayName: 'DeepSeek Harness worker (DSH adapter)',
      capabilities: {
        ioBindings: ['tool-bridge'],
        sessionTrace: 'project-jsonl',
        progressEvents: false,
        cancellation: 'process',
      },
    };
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
      'DEEPSEEK_API_KEY',
      'DEEPSEEK_BASE_URL',
      'DEEPSEEK_API_BASE',
    ];
    for (const key of allow) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    env.DSH_HOME = this.home();
    Object.assign(env, this.options.env ?? {});
    Object.assign(env, extra);
    return env;
  }

  async health(profile: ResolvedAgentProfile): Promise<RuntimeHealth> {
    const provider = profile.options.provider;
    const model = profile.options.model;
    const profileKey = `${profile.id}:${String(provider ?? '')}:${String(model ?? '')}`;
    const cached = this.healthCache.get(profile.id);
    if (cached && cached.profileKey === profileKey && Date.now() - cached.at < 5000) {
      return cached.result;
    }
    let result: RuntimeHealth;
    if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) {
      result = {
        ok: false,
        details: 'DSH agent profile requires provider and model options',
        checkedAt: new Date().toISOString(),
      };
      this.healthCache.set(profile.id, { at: Date.now(), profileKey, result });
      return result;
    }
    const env = this.childEnv({});
    const version = spawnSync(this.executable(), ['--version'], {
      env,
      encoding: 'utf8',
      timeout: 10000,
    });
    if (version.error) {
      result = {
        ok: false,
        details: `cannot execute ${this.executable()}: ${version.error.message}`,
        checkedAt: new Date().toISOString(),
      };
    } else if (version.status !== 0) {
      result = {
        ok: false,
        details: `dsh --version exited with ${version.status}: ${(version.stderr ?? '').trim().slice(0, 300)}`,
        checkedAt: new Date().toISOString(),
      };
    } else {
      const profileDir = path.join(this.home(), 'profiles', this.workerProfile());
      const manifestPath = path.join(profileDir, 'package.json');
      const pluginPath = path.join(profileDir, 'node_modules', '@brook', 'dsh-worker-plugin', 'package.json');
      const patchPath = path.join(profileDir, 'cordis.patch.yml');
      let patch = '';
      try {
        patch = await fs.readFile(patchPath, 'utf8');
      } catch {
        patch = '';
      }
      if (!existsSync(manifestPath)) {
        result = {
          ok: false,
          version: version.stdout.trim(),
          details: `DSH worker profile "${this.workerProfile()}" is not installed under ${this.home()}`,
          checkedAt: new Date().toISOString(),
        };
      } else if (!existsSync(pluginPath)) {
        result = {
          ok: false,
          version: version.stdout.trim(),
          details: `worker plugin @brook/dsh-worker-plugin is not installed in profile "${this.workerProfile()}"`,
          checkedAt: new Date().toISOString(),
        };
      } else if (!patch.includes('@brook/dsh-worker-plugin')) {
        result = {
          ok: false,
          version: version.stdout.trim(),
          details: `profile "${this.workerProfile()}" does not mount @brook/dsh-worker-plugin in cordis.patch.yml`,
          checkedAt: new Date().toISOString(),
        };
      } else {
        result = {
          ok: true,
          version: version.stdout.trim(),
          details: `worker profile "${this.workerProfile()}" is installed`,
          checkedAt: new Date().toISOString(),
        };
      }
    }
    this.healthCache.set(profile.id, { at: Date.now(), profileKey, result });
    return result;
  }

  async start(request: AttemptRequest, host: AttemptHost): Promise<AttemptResult> {
    if (!host.toolBridge) {
      return {
        status: 'failed',
        code: 'adapter_error',
        message: 'DSH adapter requires a tool bridge to expose workflow tools',
      };
    }
    if (host.signal.aborted) {
      return { status: 'aborted', message: 'attempt aborted before start' };
    }
    const provider = request.profile.options.provider;
    const model = request.profile.options.model;
    if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) {
      return {
        status: 'failed',
        code: 'agent_unavailable',
        message: 'DSH agent profile requires provider and model options',
      };
    }

    const sessionsRoot = path.join(host.runtimeDir, 'sessions');
    await fs.mkdir(sessionsRoot, { recursive: true });
    const patchPath = path.join(request.materials.attemptDir, 'dsh-launch.patch.yml');
    const launchPatch = [
      '# Generated per attempt by the Brook DSH adapter.',
      '- id: sessions',
      '  config:',
      `    root: ${JSON.stringify(sessionsRoot)}`,
      '    compression: none',
      '',
    ].join('\n');
    await fs.writeFile(patchPath, launchPatch, 'utf8');

    const env = this.childEnv({
      BROOK_TOOL_API_BASE: host.toolBridge.baseUrl,
      BROOK_ATTEMPT_ID: host.toolBridge.attemptId,
      BROOK_ATTEMPT_TOKEN: host.toolBridge.token,
      BROOK_PROTOCOL_VERSION: String(host.toolBridge.protocolVersion),
    });

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(
        this.executable(),
        ['--profile', this.workerProfile(), '--patch', patchPath],
        {
          cwd: request.materials.attemptDir,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
    } catch (error) {
      return {
        status: 'failed',
        code: 'agent_unavailable',
        message: `failed to spawn DSH worker: ${(error as Error).message}`,
      };
    }
    this.activeChildren.add(child);
    child.once('exit', () => this.activeChildren.delete(child));
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });

    const rpc = new JsonRpcClient(child);
    const sessionId = request.attemptId;
    const terminationGraceMs = this.options.terminationGraceMs ?? 3000;
    const shutdownGraceMs = this.options.shutdownGraceMs ?? 3000;
    let termination: Promise<void> | undefined;
    const terminate = (graceMs = terminationGraceMs): Promise<void> => {
      termination ??= terminateProcess(child, graceMs);
      return termination;
    };
    const onAbort = () => {
      void terminate();
    };
    host.signal.addEventListener('abort', onAbort, { once: true });

    try {
      const initializeParams: Record<string, unknown> = {
        cwd: request.materials.attemptDir,
        provider,
        model,
        approvalRequests: false,
        capabilities: { userQuestions: false },
      };
      if (typeof request.profile.options.reasoningEffort === 'string' && request.profile.options.reasoningEffort) {
        initializeParams.reasoningEffort = request.profile.options.reasoningEffort;
      }
      if (typeof request.profile.options.maxTokens === 'number' && request.profile.options.maxTokens > 0) {
        initializeParams.maxTokens = request.profile.options.maxTokens;
      }
      const initialized = (await rpc.request('initialize', initializeParams, host.signal)) as {
        serverInfo?: { name?: string; version?: string };
      };
      if (host.signal.aborted) throw new Error('aborted');
      if (!initialized?.serverInfo?.name) {
        throw new Error('DSH worker did not return serverInfo from initialize');
      }

      await rpc.request(
        'session/prompt',
        {
          sessionId,
          contentBlocks: [{ type: 'text', text: renderTaskPrompt(request) }],
          timeZone: 'UTC',
        },
        host.signal,
      );
      await rpc.request('session/wait', { sessionId }, host.signal);
      if (host.signal.aborted) throw new Error('aborted');

      // Ask the worker to shut down cleanly; the response may race process exit.
      await rpc.request('shutdown', {}, host.signal).catch(() => undefined);
      const exited = await waitForExit(child, shutdownGraceMs);
      if (!exited) await terminate(shutdownGraceMs);
      return {
        status: 'succeeded',
        summary: `DSH worker completed node ${request.nodeId} round ${request.round}`,
        sessionRef: sessionId,
      };
    } catch (error) {
      if (host.signal.aborted || (error as Error).message === 'aborted') {
        await terminate(terminationGraceMs);
        return { status: 'aborted', message: 'attempt aborted', sessionRef: sessionId };
      }
      await terminate(terminationGraceMs);
      const message = (error as Error).message || String(error);
      const detail = stderr.trim() ? ` | stderr: ${stderr.trim().slice(-800)}` : '';
      const exitInfo =
        child.exitCode !== null ? ` (worker exit code ${child.exitCode})` : '';
      return {
        status: 'failed',
        code: 'agent_error',
        message: `${message}${exitInfo}${detail}`,
        sessionRef: sessionId,
      };
    } finally {
      host.signal.removeEventListener('abort', onAbort);
      this.activeChildren.delete(child);
    }
  }

  async dispose(): Promise<void> {
    for (const child of [...this.activeChildren]) {
      await terminateProcess(child, 1000).catch(() => undefined);
    }
    this.activeChildren.clear();
  }
}
