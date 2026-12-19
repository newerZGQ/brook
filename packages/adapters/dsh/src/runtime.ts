import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DeepSeekHarness, type DeepSeekHarnessOptions } from '@deepseek-ai/dsh-sdk-client';
import { HealthCache } from '@brook/agent-adapter-kit';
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
import { bundledDshBin, resolveDshBin } from './binary.js';
import {
  resolveDshHome,
  resolveDshProfileHome,
  type DshAgentRuntimeOptions,
} from './config.js';
import { buildDshEnv } from './env.js';
import {
  ensureWorkerProfile,
  resolveWorkerProfileName,
  workerProfileStatus,
} from './profile.js';
import { renderTaskPrompt } from './prompt.js';

export class DshAgentRuntime implements AgentRuntime {
  readonly id = 'dsh';
  readonly adapterVersion = '0.5.0';
  readonly protocolVersion = AGENT_PROTOCOL_VERSION;
  private readonly healthCache = new HealthCache();

  constructor(private readonly options: DshAgentRuntimeOptions = {}) {}

  private home(): string {
    return resolveDshHome(this.options);
  }

  private profileHome(): string {
    return resolveDshProfileHome(this.options);
  }

  private workerProfile(): string {
    return resolveWorkerProfileName(this.options);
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
        userQuestions: true,
      },
    };
  }

  async health(profile: ResolvedAgentProfile): Promise<RuntimeHealth> {
    const cached = this.healthCache.get(profile.id, profile.id);
    if (cached) return cached;
    const env = buildDshEnv(this.options, this.profileHome(), {});
    let result: RuntimeHealth;
    let bin: string;
    try {
      const launch = resolveDshBin(this.options);
      bin = launch.bin ?? bundledDshBin();
    } catch (error) {
      result = {
        ok: false,
        details: `cannot resolve DSH runtime: ${(error as Error).message}`,
        checkedAt: new Date().toISOString(),
      };
      this.healthCache.set(profile.id, profile.id, result);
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
      if (this.options.autoProvisionProfile !== false) {
        try {
          ensureWorkerProfile(this.options);
        } catch (error) {
          result = {
            ok: false,
            version: version.stdout.trim(),
            details: `cannot prepare DSH worker profile: ${(error as Error).message}`,
            checkedAt: new Date().toISOString(),
          };
          this.healthCache.set(profile.id, profile.id, result);
          return result;
        }
      }
      const status = workerProfileStatus(this.options);
      if (!status.hasManifest) {
        result = {
          ok: false,
          version: version.stdout.trim(),
          details: `DSH worker profile "${this.workerProfile()}" is not installed under ${this.profileHome()}`,
          checkedAt: new Date().toISOString(),
        };
      } else if (!status.hasPlugin) {
        result = {
          ok: false,
          version: version.stdout.trim(),
          details: `worker plugin @brook/dsh-worker-plugin is not installed in profile "${this.workerProfile()}"`,
          checkedAt: new Date().toISOString(),
        };
      } else if (!status.mountsPlugin) {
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
          details: `worker profile "${this.workerProfile()}" is ready (DSH SDK client)`,
          checkedAt: new Date().toISOString(),
        };
      }
    }
    this.healthCache.set(profile.id, profile.id, result);
    return result;
  }

  private ensureProfileForStart(): string | null {
    if (this.options.autoProvisionProfile !== false) {
      try {
        ensureWorkerProfile(this.options);
      } catch (error) {
        return `cannot prepare DSH worker profile: ${(error as Error).message}`;
      }
    }
    const status = workerProfileStatus(this.options);
    if (!status.hasManifest) {
      return `DSH worker profile "${this.workerProfile()}" is not installed under ${this.profileHome()}`;
    }
    if (!status.hasPlugin) {
      return `worker plugin @brook/dsh-worker-plugin is not installed in profile "${this.workerProfile()}"`;
    }
    if (!status.mountsPlugin) {
      return `profile "${this.workerProfile()}" does not mount @brook/dsh-worker-plugin in cordis.patch.yml`;
    }
    return null;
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
    const profileError = this.ensureProfileForStart();
    if (profileError) {
      return { status: 'failed', code: 'agent_unavailable', message: profileError };
    }

    const provider =
      typeof request.profile.options.provider === 'string' && request.profile.options.provider
        ? request.profile.options.provider
        : undefined;
    const model =
      typeof request.profile.options.model === 'string' && request.profile.options.model
        ? request.profile.options.model
        : undefined;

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
      launch = resolveDshBin(this.options);
    } catch (error) {
      return {
        status: 'failed',
        code: 'agent_unavailable',
        message: (error as Error).message,
      };
    }

    const env = buildDshEnv(this.options, this.profileHome(), {
      BROOK_TOOL_API_BASE: host.toolBridge.baseUrl,
      BROOK_ATTEMPT_ID: host.toolBridge.attemptId,
      BROOK_ATTEMPT_TOKEN: host.toolBridge.token,
      BROOK_PROTOCOL_VERSION: String(host.toolBridge.protocolVersion),
      BROOK_ASK_USER_LEVEL: request.task.askUserLevel,
    });

    const disposeGraceMs =
      this.options.disposeGraceMs ?? this.options.terminationGraceMs ?? 3000;
    const disposeEofGraceMs =
      this.options.disposeEofGraceMs ?? this.options.shutdownGraceMs ?? 6000;
    const sdkOptions: DeepSeekHarnessOptions = {
      ...(launch.bin ? { dshBin: launch.bin } : {}),
      profile: this.workerProfile(),
      patches: [patchPath],
      dshHome: this.profileHome(),
      processCwd: request.materials.attemptDir,
      cwd: request.materials.attemptDir,
      env,
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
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
