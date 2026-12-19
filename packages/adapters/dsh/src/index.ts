import { spawnSync } from 'node:child_process';
import { existsSync, promises as fs, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {
  DeepSeekHarness,
  type DeepSeekHarnessOptions,
} from '@deepseek-ai/dsh-sdk-client';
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
  /**
   * Path to the DSH Node CLI entry passed to `@deepseek-ai/dsh-sdk-client`.
   * Optional: when omitted the SDK resolves its same-version bundled DSH.
   */
  dshBin?: string;
  /**
   * Legacy executable name or path. Kept for configuration compatibility when
   * it points at the DSH Node entry (for example the `dsh` bin symlink).
   */
  executable?: string;
  /** Deployment-layer DSH_HOME (profiles, plugins, credentials). Never a project path. */
  home?: string;
  /** Worker profile installed in the deployment DSH_HOME. Defaults to `workflow-worker`. */
  workerProfile?: string;
  /** Extra deployment-layer environment variables (for example a provider key). */
  env?: Record<string, string>;
  /** Bounds passed to the SDK client process lifecycle. */
  initializeTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  disposeEofGraceMs?: number;
  disposeGraceMs?: number;
  /** Legacy process-termination grace options (mapped to SDK dispose bounds). */
  terminationGraceMs?: number;
  shutdownGraceMs?: number;
}

function isNodeEntry(file: string): boolean {
  try {
    const st = statSync(file);
    if (!st.isFile()) return false;
  } catch {
    return false;
  }
  if (/\.(?:mjs|cjs|js)$/i.test(file)) return true;
  try {
    const head = readFileSync(file, 'utf8').slice(0, 128);
    return head.startsWith('#!') && /\bnode\b/.test(head.split('\n')[0] ?? '');
  } catch {
    return false;
  }
}

function resolveExecutable(name: string): string | undefined {
  if (name.includes('/') || path.isAbsolute(name)) {
    const candidate = path.resolve(name);
    return existsSync(candidate) ? candidate : undefined;
  }
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, name);
    if (!existsSync(candidate)) continue;
    try {
      return path.resolve(candidate);
    } catch {
      continue;
    }
  }
  return undefined;
}

function bundledDshBin(): string {
  const req = createRequire(import.meta.url);
  const sdkPkgPath = req.resolve('@deepseek-ai/dsh-sdk-client/package.json');
  const sdkReq = createRequire(sdkPkgPath);
  const dshPkgPath = sdkReq.resolve('@deepseek-ai/dsh/package.json');
  const manifest = JSON.parse(readFileSync(dshPkgPath, 'utf8')) as {
    version?: string;
    bin?: string | Record<string, string>;
  };
  const bin =
    typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.dsh;
  if (!bin) throw new Error('@deepseek-ai/dsh declares no dsh executable');
  return path.resolve(path.dirname(dshPkgPath), bin);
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
  readonly adapterVersion = '0.5.0';
  readonly protocolVersion = AGENT_PROTOCOL_VERSION;
  private readonly healthCache = new Map<
    string,
    { at: number; profileKey: string; result: RuntimeHealth }
  >();

  constructor(private readonly options: DshAgentRuntimeOptions = {}) {}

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

  /**
   * Resolve the DSH Node entry used by the SDK client. `explicit` means the
   * deployment configured a path/executable that must exist.
   */
  private launchBin(): { bin?: string; explicit: boolean } {
    if (this.options.dshBin !== undefined && this.options.dshBin !== '') {
      const bin = path.resolve(this.options.dshBin);
      if (!existsSync(bin)) throw new Error(`dshBin not found: ${bin}`);
      if (!isNodeEntry(bin)) {
        throw new Error(`dshBin is not a Node entry: ${bin}`);
      }
      return { bin, explicit: true };
    }
    if (this.options.executable !== undefined && this.options.executable !== '') {
      const resolved = resolveExecutable(this.options.executable);
      if (!resolved) throw new Error(`cannot execute ${this.options.executable}`);
      if (!isNodeEntry(resolved)) {
        throw new Error(
          `DSH executable "${this.options.executable}" is not a Node entry; configure dshBin with the DSH CLI module (for example .../node_modules/@deepseek-ai/dsh/lib/bin.js)`,
        );
      }
      return { bin: resolved, explicit: true };
    }
    return { explicit: false };
  }

  describe(): AgentRuntimeDescriptor {
    return {
      id: this.id,
      displayName: 'DeepSeek Harness worker (DSH SDK adapter)',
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
    let bin: string;
    try {
      const launch = this.launchBin();
      bin = launch.bin ?? bundledDshBin();
    } catch (error) {
      result = {
        ok: false,
        details: `cannot resolve DSH runtime: ${(error as Error).message}`,
        checkedAt: new Date().toISOString(),
      };
      this.healthCache.set(profile.id, { at: Date.now(), profileKey, result });
      return result;
    }
    const version = spawnSync(process.execPath, [bin, '--version'], {
      env,
      encoding: 'utf8',
      timeout: 10000,
    });
    if (version.error) {
      result = {
        ok: false,
        details: `cannot execute DSH runtime ${bin}: ${version.error.message}`,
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
        patch = readFileSync(patchPath, 'utf8');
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
          details: `worker profile "${this.workerProfile()}" is installed (DSH SDK client)`,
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
      '# Generated per attempt by the Brook DSH SDK adapter.',
      '- id: sessions',
      '  config:',
      `    root: ${JSON.stringify(sessionsRoot)}`,
      '    compression: none',
      '',
    ].join('\n');
    await fs.writeFile(patchPath, launchPatch, 'utf8');

    let launch: { bin?: string; explicit: boolean };
    try {
      launch = this.launchBin();
    } catch (error) {
      return {
        status: 'failed',
        code: 'agent_unavailable',
        message: (error as Error).message,
      };
    }

    const env = this.childEnv({
      BROOK_TOOL_API_BASE: host.toolBridge.baseUrl,
      BROOK_ATTEMPT_ID: host.toolBridge.attemptId,
      BROOK_ATTEMPT_TOKEN: host.toolBridge.token,
      BROOK_PROTOCOL_VERSION: String(host.toolBridge.protocolVersion),
    });

    const disposeGraceMs =
      this.options.disposeGraceMs ?? this.options.terminationGraceMs ?? 3000;
    const disposeEofGraceMs =
      this.options.disposeEofGraceMs ?? this.options.shutdownGraceMs ?? 6000;
    const sdkOptions: DeepSeekHarnessOptions = {
      ...(launch.bin ? { dshBin: launch.bin } : {}),
      profile: this.workerProfile(),
      patches: [patchPath],
      dshHome: this.home(),
      processCwd: request.materials.attemptDir,
      cwd: request.materials.attemptDir,
      env,
      provider,
      model,
      approvalRequests: false,
      ...(typeof request.profile.options.reasoningEffort === 'string' &&
      request.profile.options.reasoningEffort
        ? { reasoningEffort: request.profile.options.reasoningEffort as never }
        : {}),
      ...(typeof request.profile.options.maxTokens === 'number' &&
      request.profile.options.maxTokens > 0
        ? { maxTokens: request.profile.options.maxTokens }
        : {}),
      ...(this.options.initializeTimeoutMs !== undefined
        ? { initializeTimeoutMs: this.options.initializeTimeoutMs }
        : {}),
      ...(this.options.shutdownTimeoutMs !== undefined
        ? { shutdownTimeoutMs: this.options.shutdownTimeoutMs }
        : {}),
      disposeGraceMs,
      disposeEofGraceMs,
    };

    const harness = new DeepSeekHarness(sdkOptions);
    const sessionId = request.attemptId;
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      void harness.close().catch(() => undefined);
    };
    host.signal.addEventListener('abort', onAbort, { once: true });
    try {
      await harness.start();
      if (host.signal.aborted || aborted) throw new Error('aborted');
      await harness.client.prompt(
        sessionId,
        [{ type: 'text', text: renderTaskPrompt(request) }],
        { timeZone: 'UTC' },
      );
      await harness.client.request('session/wait', { sessionId });
      if (host.signal.aborted || aborted) throw new Error('aborted');
      await harness.close();
      return {
        status: 'succeeded',
        summary: `DSH SDK worker completed node ${request.nodeId} round ${request.round}`,
        sessionRef: sessionId,
      };
    } catch (error) {
      await harness.close().catch(() => undefined);
      if (host.signal.aborted || aborted || (error as Error).message === 'aborted') {
        return { status: 'aborted', message: 'attempt aborted', sessionRef: sessionId };
      }
      const message = (error as Error).message || String(error);
      return {
        status: 'failed',
        code: 'agent_error',
        message,
        sessionRef: sessionId,
      };
    } finally {
      host.signal.removeEventListener('abort', onAbort);
    }
  }

  async dispose(): Promise<void> {
    // Each attempt owns and closes its own SDK harness subprocess.
  }
}
