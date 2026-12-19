import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Codex } from '@openai/codex-sdk';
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
import { bundledCodexBinary, resolveExecutable } from './binary.js';
import type { CodexAgentRuntimeOptions } from './config.js';
import { buildCodexEnv } from './env.js';
import { withAskServer } from './mcp/config.js';
import { renderPrompt } from './prompt.js';
import { copyPath, readSandboxFile, safeResolve } from './workspace.js';

export class CodexAgentRuntime implements AgentRuntime {
  readonly id = 'codex';
  readonly adapterVersion = '0.5.0';
  readonly protocolVersion = AGENT_PROTOCOL_VERSION;
  private readonly healthCache = new HealthCache();

  constructor(private readonly options: CodexAgentRuntimeOptions = {}) {}

  private resolveCodexPath(): string {
    if (this.options.codexPath) {
      const resolved = resolveExecutable(this.options.codexPath);
      if (!resolved) throw new Error(`Codex executable not found: ${this.options.codexPath}`);
      return resolved;
    }
    return bundledCodexBinary();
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
        userQuestions: true,
      },
    };
  }

  async health(profile: ResolvedAgentProfile): Promise<RuntimeHealth> {
    const model = profile.options.model;
    const profileKey = `${profile.id}:${String(model ?? '')}`;
    const cached = this.healthCache.get(profile.id, profileKey);
    if (cached) return cached;
    let result: RuntimeHealth;
    try {
      const bin = this.resolveCodexPath();
      const version = spawnSync(bin, ['--version'], {
        env: buildCodexEnv(this.options),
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
    this.healthCache.set(profile.id, profileKey, result);
    return result;
  }

  async start(request: AttemptRequest, host: AttemptHost): Promise<AttemptResult> {
    if (host.signal.aborted) {
      return { status: 'aborted', message: 'attempt aborted before start' };
    }
    const askEnabled = request.task.askUserLevel !== 'off';
    if (askEnabled && !host.toolBridge) {
      return {
        status: 'failed',
        code: 'adapter_error',
        message: 'Codex owner questions require the Worker Tool bridge',
      };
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

    const bridgeEnv: Record<string, string> = {};
    if (askEnabled && host.toolBridge) {
      bridgeEnv.BROOK_TOOL_API_BASE = host.toolBridge.baseUrl;
      bridgeEnv.BROOK_ATTEMPT_ID = host.toolBridge.attemptId;
      bridgeEnv.BROOK_ATTEMPT_TOKEN = host.toolBridge.token;
      bridgeEnv.BROOK_PROTOCOL_VERSION = String(host.toolBridge.protocolVersion);
      bridgeEnv.BROOK_ASK_USER_LEVEL = request.task.askUserLevel;
    }
    const askServerPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'mcp',
      'ask-brook.js',
    );
    const config = askEnabled
      ? withAskServer(this.options.config, askServerPath)
      : this.options.config;

    const codex = new Codex({
      codexPathOverride: codexPath,
      env: buildCodexEnv(this.options, bridgeEnv) as Record<string, string>,
      ...(this.options.baseUrl ? { baseUrl: this.options.baseUrl } : {}),
      ...(this.options.apiKey ? { apiKey: this.options.apiKey } : {}),
      ...(config ? { config: config as never } : {}),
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
