import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Codex, type ThreadOptions } from '@openai/codex-sdk';
import { HealthCache, preflightMcpServers } from '@brook/agent-adapter-kit';
import {
  AGENT_PROTOCOL_VERSION,
  type AgentRuntime,
  type AgentRuntimeDescriptor,
  type AttemptHost,
  type AttemptRequest,
  type AttemptResult,
  type ConversationToolServer,
  type ConversationTurnHost,
  type ConversationTurnRequest,
  type ConversationTurnResult,
  type ResolvedAgentProfile,
  type RuntimeHealth,
} from '@brook/agent-runtime';
import { bundledCodexBinary } from './binary.js';
import type { CodexAgentRuntimeOptions } from './config.js';
import { buildCodexEnv } from './env.js';
import {
  ASK_TOOL_NAME,
  COORDINATOR_TOOL_NAME,
  NOTIFY_TOOL_NAME,
  withAskServer,
} from './mcp/config.js';
import { renderPrompt } from './prompt.js';
import { CodexMcpConfigError, withUserMcpServers } from './mcp/user.js';

function withConversationToolServer(
  baseConfig: Record<string, unknown> | undefined,
  tools: ConversationToolServer,
): Record<string, unknown> {
  const existing = baseConfig?.mcp_servers;
  const mcpServers =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  const existingFeatures = baseConfig?.features;
  const features =
    existingFeatures && typeof existingFeatures === 'object' && !Array.isArray(existingFeatures)
      ? { ...(existingFeatures as Record<string, unknown>) }
      : {};
  return {
    ...(baseConfig ?? {}),
    // Conversations must write through Brook tools only. The read-only sandbox
    // already blocks file writes; disabling the shell tools also removes the
    // generic shell surface from the model's tool list.
    features: { ...features, shell_tool: false, unified_exec: false },
    mcp_servers: {
      ...mcpServers,
      brook: {
        command: tools.command,
        args: tools.args,
        env_vars: Object.keys(tools.env),
        default_tools_approval_mode: 'approve',
        tool_timeout_sec: 900,
        startup_timeout_sec: 30,
      },
    },
  };
}

export class CodexAgentRuntime implements AgentRuntime {
  readonly id = 'codex';
  readonly adapterVersion = '0.5.0';
  readonly protocolVersion = AGENT_PROTOCOL_VERSION;
  private readonly healthCache = new HealthCache();

  constructor(
    private readonly options: CodexAgentRuntimeOptions = {},
    /** Defaults to the Codex CLI bundled with @openai/codex; tests may inject a stub. */
    private readonly binaryResolver: () => string = bundledCodexBinary,
  ) {}

  private resolveCodexPath(): string {
    return this.binaryResolver();
  }

  describe(): AgentRuntimeDescriptor {
    return {
      id: this.id,
      displayName: 'Codex',
      capabilities: {
        ioBindings: ['sandbox-fs'],
        sessionTrace: 'project-ref',
        progressEvents: false,
        cancellation: 'process',
        userQuestions: true,
        conversation: true,
        mcp: { stdio: true, streamableHttp: true, toolFilter: 'config' },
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
    const coordinator = request.task.role === 'coordinator';
    // Every agent attempt can tell the owner it needs help through the
    // non-blocking `workflow_notify_owner` tool, and every coordinator attempt
    // needs its decision tool, so all attempts mount the Brook MCP server
    // regardless of `ask_user_level`.
    const toolBridge = host.toolBridge;
    if (!toolBridge) {
      return {
        status: 'failed',
        code: 'adapter_error',
        message: 'Codex workflow tools require the Worker Tool bridge',
      };
    }
    const mcpServers = request.task.mcp ?? [];
    if (mcpServers.length > 0) {
      try {
        await preflightMcpServers(
          mcpServers,
          request.mcpEnvironment ?? {},
          30_000,
          request.materials.workspaceDir,
          host.signal,
        );
      } catch (error) {
        if (host.signal.aborted) {
          return { status: 'aborted', message: 'attempt aborted during MCP preflight' };
        }
        const detail = error as { code?: unknown; message?: unknown };
        return {
          status: 'failed',
          code: typeof detail.code === 'string' ? detail.code : 'mcp_error',
          message: String(detail.message ?? error),
        };
      }
    }
    if (host.signal.aborted) {
      return { status: 'aborted', message: 'attempt aborted before runtime start' };
    }
    let codexBinary: string | undefined;
    try {
      codexBinary = this.resolveCodexPath();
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
        : this.options.defaultModel;
    const reasoningEffort =
      typeof request.profile.options.reasoningEffort === 'string' &&
      request.profile.options.reasoningEffort
        ? request.profile.options.reasoningEffort
        : undefined;

    const bridgeEnv: Record<string, string> = {
      BROOK_TOOL_API_BASE: toolBridge.baseUrl,
      BROOK_ATTEMPT_ID: toolBridge.attemptId,
      BROOK_ATTEMPT_TOKEN: toolBridge.token,
      BROOK_PROTOCOL_VERSION: String(toolBridge.protocolVersion),
      BROOK_ASK_USER_LEVEL: request.task.askUserLevel,
      ...(coordinator ? { BROOK_COORDINATOR: '1' } : {}),
    };
    const askServerPath = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'mcp',
      'ask-brook.js',
    );
    let userMcp: ReturnType<typeof withUserMcpServers>;
    try {
      userMcp = withUserMcpServers(
        this.options.config,
        mcpServers,
        request.mcpEnvironment ?? {},
        request.materials.workspaceDir,
      );
    } catch (error) {
      if (error instanceof CodexMcpConfigError) {
        return { status: 'failed', code: error.code, message: error.message };
      }
      throw error;
    }
    const enabledTools = coordinator
      ? askEnabled
        ? [ASK_TOOL_NAME, COORDINATOR_TOOL_NAME]
        : [COORDINATOR_TOOL_NAME]
      : askEnabled
        ? [ASK_TOOL_NAME, NOTIFY_TOOL_NAME]
        : [NOTIFY_TOOL_NAME];
    const config = withAskServer(userMcp.config, askServerPath, enabledTools);
    const additionalDirectories =
      coordinator
        ? []
        : (request.contextPaths ?? [])
            .filter((root) => root.access === 'write')
            .map((root) => root.path);

    const codex = new Codex({
      codexPathOverride: codexBinary,
      env: buildCodexEnv(this.options, {
        ...(request.mcpEnvironment ?? {}),
        ...userMcp.env,
        ...bridgeEnv,
      }) as Record<string, string>,
      ...(this.options.baseUrl ? { baseUrl: this.options.baseUrl } : {}),
      ...(this.options.apiKey ? { apiKey: this.options.apiKey } : {}),
      ...(config ? { config: config as never } : {}),
      ...(this.options.configOverrides ? { configOverrides: this.options.configOverrides } : {}),
    });
    const threadOptions: ThreadOptions = {
      workingDirectory: request.materials.workspaceDir,
      skipGitRepoCheck: this.options.skipGitRepoCheck ?? true,
      sandboxMode:
        coordinator ? 'read-only' : (this.options.sandboxMode ?? 'workspace-write'),
      approvalPolicy: this.options.approvalPolicy ?? 'never',
      networkAccessEnabled: this.options.networkAccessEnabled ?? false,
      webSearchMode: this.options.webSearchMode ?? 'disabled',
      ...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { modelReasoningEffort: reasoningEffort as never } : {}),
    };
    // A resumed attempt continues the interrupted runtime session of the same
    // round instead of starting a fresh thread.
    const thread = request.sessionRef
      ? codex.resumeThread(request.sessionRef, threadOptions)
      : codex.startThread(threadOptions);

    try {
      const turn = await thread.run(renderPrompt(request), { signal: host.signal });
      if (host.signal.aborted) {
        return { status: 'aborted', message: 'attempt aborted', sessionRef: thread.id ?? undefined };
      }
      const usage = turn.usage
        ? {
            inputTokens: turn.usage.input_tokens,
            outputTokens: turn.usage.output_tokens,
            totalTokens: turn.usage.input_tokens + turn.usage.output_tokens,
          }
        : undefined;
      return {
        status: 'succeeded',
        summary:
          turn.finalResponse.trim().slice(0, 2000) ||
          `Codex SDK worker completed agent ${request.agentId} round ${request.round}`,
        sessionRef: thread.id ?? undefined,
        ...(usage ? { usage } : {}),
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

  async startConversationTurn(
    request: ConversationTurnRequest,
    host: ConversationTurnHost,
  ): Promise<ConversationTurnResult> {
    if (host.signal.aborted) {
      return { status: 'aborted', message: 'turn aborted before start' };
    }
    let codexBinary: string | undefined;
    try {
      codexBinary = this.resolveCodexPath();
    } catch (error) {
      return { status: 'failed', code: 'agent_unavailable', message: (error as Error).message };
    }

    const model =
      typeof request.profile.options.model === 'string' && request.profile.options.model
        ? request.profile.options.model
        : this.options.defaultModel;
    const reasoningEffort =
      typeof request.profile.options.reasoningEffort === 'string' &&
      request.profile.options.reasoningEffort
        ? request.profile.options.reasoningEffort
        : undefined;
    const config = withConversationToolServer(this.options.config, request.tools);
    let codex: Codex;
    try {
      codex = new Codex({
        codexPathOverride: codexBinary,
        env: buildCodexEnv(this.options, request.tools.env) as Record<string, string>,
        ...(this.options.baseUrl ? { baseUrl: this.options.baseUrl } : {}),
        ...(this.options.apiKey ? { apiKey: this.options.apiKey } : {}),
        ...(config ? { config: config as never } : {}),
        ...(this.options.configOverrides ? { configOverrides: this.options.configOverrides } : {}),
      });
    } catch (error) {
      return { status: 'failed', code: 'agent_unavailable', message: (error as Error).message };
    }

    const additionalDirectories = (request.contextPaths ?? []).map((root) => root.path);
    const threadOptions = {
      workingDirectory: request.workspaceDir,
      skipGitRepoCheck: true,
      sandboxMode: 'read-only' as const,
      approvalPolicy: 'never' as const,
      networkAccessEnabled: false,
      webSearchMode: 'disabled' as const,
      ...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { modelReasoningEffort: reasoningEffort as never } : {}),
    };
    const thread = request.sessionRef
      ? codex.resumeThread(request.sessionRef, threadOptions)
      : codex.startThread(threadOptions);

    // Codex has no system-prompt option in the SDK. The operator guide is
    // added to the first prompt only; resumed thread history keeps it.
    const input = request.sessionRef
      ? request.prompt
      : `${request.systemPrompt}\n\n---\n\nUser message:\n${request.prompt}`;

    let sessionRef: string | undefined = request.sessionRef;
    let finalText = '';
    let fallbackText = '';
    let failure: string | undefined;
    try {
      const streamed = await thread.runStreamed(input, { signal: host.signal });
      for await (const event of streamed.events) {
        if (event.type === 'thread.started') {
          sessionRef = event.thread_id;
          host.setSessionRef(event.thread_id);
        } else if (event.type === 'item.completed' && event.item.type === 'agent_message') {
          fallbackText = event.item.text;
          if (event.item.phase === 'final_answer') finalText = event.item.text;
        } else if (event.type === 'turn.failed') {
          failure = event.error.message;
        } else if (event.type === 'error') {
          failure = event.message;
        }
      }
      if (host.signal.aborted) {
        return { status: 'aborted', message: 'turn aborted', ...(sessionRef ? { sessionRef } : {}) };
      }
      if (failure) {
        return {
          status: 'failed',
          code: 'agent_error',
          message: failure,
          ...(sessionRef ? { sessionRef } : {}),
        };
      }
      return {
        status: 'succeeded',
        text: finalText || fallbackText,
        ...(sessionRef ? { sessionRef } : {}),
      };
    } catch (error) {
      if (host.signal.aborted) {
        return { status: 'aborted', message: 'turn aborted', ...(sessionRef ? { sessionRef } : {}) };
      }
      const message = (error as Error).message || String(error);
      const resumeProblem = Boolean(
        request.sessionRef && /session|thread|resume|not found/i.test(message),
      );
      return {
        status: 'failed',
        code: resumeProblem ? 'session_missing' : 'agent_error',
        message,
        ...(sessionRef ? { sessionRef } : {}),
      };
    }
  }

  async dispose(): Promise<void> {
    // Each attempt spawns and reaps its own Codex CLI process.
  }
}
