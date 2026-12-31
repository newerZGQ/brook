import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  DeepSeekHarness,
  type DeepSeekHarnessOptions,
  type HarnessNotification,
  type NotificationSubscription,
  type SdkPromptContentBlock,
} from '@deepseek-ai/dsh-sdk-client';
import { HealthCache, preflightMcpServers } from '@brook/agent-adapter-kit';
import {
  AGENT_PROTOCOL_VERSION,
  type AgentRuntime,
  type AgentRuntimeDescriptor,
  type AttemptHost,
  type AttemptRequest,
  type AttemptResult,
  type AttemptUsage,
  type ConversationToolServer,
  type ConversationTurnHost,
  type ConversationTurnRequest,
  type ConversationTurnResult,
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
  ensureChatProfile,
  ensureWorkerProfile,
  resolveChatProfileName,
  resolveWorkerProfileName,
  workerProfileStatus,
} from './profile.js';
import { renderTaskPrompt } from './prompt.js';
import { dshMcpGuardPolicy, dshMcpPatchLines } from './mcp.js';

function conversationLaunchPatch(
  sessionsRoot: string,
  tools: ConversationToolServer,
): string {
  const envEntries = Object.keys(tools.env);
  const envBlock =
    envEntries.length === 0
      ? '        env: {}\n'
      : [
          '        env:',
          ...envEntries.map((key) => `          ${key}: !!js process.env.${key}`),
          '',
        ].join('\n');
  return [
    '# Generated per turn by the Brook DSH conversation adapter.',
    '- id: sessions',
    '  config:',
    `    root: ${JSON.stringify(sessionsRoot)}`,
    '    compression: none',
    '- insert:',
    '    - id: mcp-brook-conversation',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        serverName: brook',
    '        transport: stdio',
    `        command: ${JSON.stringify(tools.command)}`,
    '        args:',
    ...tools.args.map((arg) => `          - ${JSON.stringify(arg)}`),
    envBlock.trimEnd(),
    '        toolCallTimeoutMs: 900000',
    '        startupTimeoutMs: 30000',
    '        failOnStartupError: true',
    '',
  ].join('\n');
}

function turnEndFailure(notification: HarnessNotification): string | null {
  if (notification.method !== 'session.event') return null;
  const event = notification.params?.event as
    | { type?: string; data?: { reason?: { kind?: string; error?: { message?: string } } } }
    | undefined;
  if (event?.type !== 'turn/end' || event.data?.reason?.kind !== 'error') return null;
  return event.data.reason.error?.message || 'DSH turn ended with an error';
}

function assistantTextFromNotification(notification: HarnessNotification): string | null {
  if (notification.method !== 'session.event') return null;
  const event = notification.params?.event as
    | { type?: string; data?: { message?: { content?: unknown[] } } }
    | undefined;
  if (!event || event.type !== 'assistant/message') return null;
  const content = event.data?.message?.content;
  if (!Array.isArray(content)) return null;
  let text = '';
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as { type?: unknown }).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      text += (block as { text: string }).text;
    }
  }
  return text;
}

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
      displayName: 'DeepSeek Harness',
      capabilities: {
        ioBindings: ['tool-bridge'],
        sessionTrace: 'project-jsonl',
        progressEvents: false,
        cancellation: 'process',
        userQuestions: true,
        conversation: true,
        mcp: { stdio: true, streamableHttp: true, toolFilter: 'guard' },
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

    const provider =
      typeof request.profile.options.provider === 'string' && request.profile.options.provider
        ? request.profile.options.provider
        : this.options.defaultProvider;
    const model =
      typeof request.profile.options.model === 'string' && request.profile.options.model
        ? request.profile.options.model
        : this.options.defaultModel;

    const sessionsRoot = path.join(host.runtimeDir, 'sessions');
    await fs.mkdir(sessionsRoot, { recursive: true });
    const patchPath = path.join(request.materials.attemptDir, 'dsh-launch.patch.yml');
    const coordinatorPatch =
      request.task.role === 'coordinator'
        ? [
            '- id: tool-fs',
            '  config:',
            '    read: true',
            '    readImage: true',
            '    write: false',
            '    edit: false',
            '- id: sandbox-policy',
            '  config:',
            '    mode: read-only',
            '    workspaceRoot: !!js process.cwd()',
            '- id: system-prompt',
            '  config:',
            '    includeHarnessIdentity: false',
            '    includeRuntimeContext: false',
            '    personaPrefix: "You are the workflow coordinator for Brook. Diagnose a failed workflow agent using read-only workspace access, then submit exactly one decision with workflow_coordinator_decide. Do not create, modify, or delete workspace files, workflow definitions, prompts, or parameters."',
          ]
        : [];
    const contextPaths =
      request.task.role === 'coordinator'
        ? []
        : (request.contextPaths ?? []).filter((entry) => entry.access === 'write');
    const contextPathsPatch =
      contextPaths.length > 0
        ? [
            '- id: sandbox-policy',
            '  config:',
            '    mode: workspace-write',
            '    workspaceRoot: !!js process.cwd()',
            '    additionalWritableRoots:',
            ...contextPaths.map((root) => `      - ${JSON.stringify(root.path)}`),
          ]
        : [];
    const launchPatch = [
      '# Generated per attempt by the Brook DSH SDK adapter.',
      '- id: sessions',
      '  config:',
      `    root: ${JSON.stringify(sessionsRoot)}`,
      '    compression: none',
      ...coordinatorPatch,
      ...contextPathsPatch,
      ...dshMcpPatchLines(mcpServers),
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
      ...(request.mcpEnvironment ?? {}),
      BROOK_TOOL_API_BASE: host.toolBridge.baseUrl,
      BROOK_ATTEMPT_ID: host.toolBridge.attemptId,
      BROOK_ATTEMPT_TOKEN: host.toolBridge.token,
      BROOK_PROTOCOL_VERSION: String(host.toolBridge.protocolVersion),
      BROOK_ASK_USER_LEVEL: request.task.askUserLevel,
      ...(request.task.role === 'coordinator' ? { BROOK_COORDINATOR: '1' } : {}),
      ...(mcpServers.length > 0
        ? { BROOK_MCP_POLICY: JSON.stringify(dshMcpGuardPolicy(mcpServers)) }
        : {}),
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
      processCwd: request.materials.workspaceDir,
      cwd: request.materials.workspaceDir,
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
    // A resumed attempt continues the interrupted session of the same round.
    let sessionId = request.sessionRef ?? request.attemptId;
    let aborted = false;
    let usageSubscription: NotificationSubscription | null = null;
    const totals = { inputTokens: 0, outputTokens: 0, totalTokens: 0, seen: false };
    const collectUsage = (): AttemptUsage | undefined => {
      if (usageSubscription) {
        let notification: HarnessNotification | undefined;
        while ((notification = usageSubscription.tryNext())) {
          const event = notification.params.event as Record<string, unknown> | undefined;
          if (!event || event.type !== 'assistant/message') continue;
          const usage = event.usage as Record<string, unknown> | undefined;
          if (!usage) continue;
          const input = typeof usage.inputTokens === 'number' ? usage.inputTokens : 0;
          const output = typeof usage.outputTokens === 'number' ? usage.outputTokens : 0;
          const cacheRead = typeof usage.cacheReadTokens === 'number' ? usage.cacheReadTokens : 0;
          const cacheWrite =
            typeof usage.cacheWriteTokens === 'number' ? usage.cacheWriteTokens : 0;
          const total =
            typeof usage.totalTokens === 'number'
              ? usage.totalTokens
              : input + output + cacheRead + cacheWrite;
          totals.inputTokens += input;
          totals.outputTokens += output;
          totals.totalTokens += total;
          totals.seen = true;
        }
        usageSubscription.close();
        usageSubscription = null;
      }
      return totals.seen
        ? {
            inputTokens: totals.inputTokens,
            outputTokens: totals.outputTokens,
            totalTokens: totals.totalTokens,
          }
        : undefined;
    };
    const onAbort = () => {
      aborted = true;
      void harness.close().catch(() => undefined);
    };
    host.signal.addEventListener('abort', onAbort, { once: true });
    try {
      await harness.start();
      if (host.signal.aborted || aborted) throw new Error('aborted');
      if (request.sessionRef) {
        try {
          await harness.client.resumeSession(request.sessionRef);
        } catch {
          if (host.signal.aborted || aborted) throw new Error('aborted');
          // The interrupted session is gone: continue in a fresh session.
          sessionId = request.attemptId;
        }
      }
      usageSubscription = harness.client.subscribe(
        (notification) =>
          notification.method === 'session.event' &&
          (notification.params as Record<string, unknown>).sessionId === sessionId,
      );
      await harness.client.prompt(
        sessionId,
        [{ type: 'text', text: renderTaskPrompt(request) }],
        { timeZone: 'UTC' },
      );
      await harness.client.request('session/wait', { sessionId });
      if (host.signal.aborted || aborted) throw new Error('aborted');
      const usage = collectUsage();
      await harness.close();
      return {
        status: 'succeeded',
        summary: `DSH SDK worker completed agent ${request.agentId} round ${request.round}`,
        sessionRef: sessionId,
        ...(usage ? { usage } : {}),
      };
    } catch (error) {
      const usage = collectUsage();
      await harness.close().catch(() => undefined);
      if (host.signal.aborted || aborted || (error as Error).message === 'aborted') {
        return {
          status: 'aborted',
          message: 'attempt aborted',
          sessionRef: sessionId,
          ...(usage ? { usage } : {}),
        };
      }
      const message = (error as Error).message || String(error);
      return {
        status: 'failed',
        code: 'agent_error',
        message,
        sessionRef: sessionId,
        ...(usage ? { usage } : {}),
      };
    } finally {
      usageSubscription?.close();
      host.signal.removeEventListener('abort', onAbort);
    }
  }

  async startConversationTurn(
    request: ConversationTurnRequest,
    host: ConversationTurnHost,
  ): Promise<ConversationTurnResult> {
    if (host.signal.aborted) {
      return { status: 'aborted', message: 'turn aborted before start' };
    }
    if (this.options.autoProvisionProfile !== false) {
      try {
        const contextPaths = request.contextPaths ?? [];
        const writableRoots = contextPaths
          .filter((entry) => entry.access === 'write')
          .map((entry) => entry.path);
        ensureChatProfile(this.options, writableRoots, contextPaths.length > 0);
      } catch (error) {
        return {
          status: 'failed',
          code: 'agent_unavailable',
          message: `cannot prepare DSH conversation profile: ${(error as Error).message}`,
        };
      }
    }

    const provider =
      typeof request.profile.options.provider === 'string' && request.profile.options.provider
        ? request.profile.options.provider
        : this.options.defaultProvider;
    const model =
      typeof request.profile.options.model === 'string' && request.profile.options.model
        ? request.profile.options.model
        : this.options.defaultModel;

    let launch: { bin?: string; explicit: boolean };
    try {
      launch = resolveDshBin(this.options);
    } catch (error) {
      return { status: 'failed', code: 'agent_unavailable', message: (error as Error).message };
    }

    const patchDir = path.join(request.runtimeDir, 'patches');
    const sessionsRoot = path.join(request.runtimeDir, 'dsh', 'sessions');
    const patchPath = path.join(patchDir, `${request.turnId}.patch.yml`);
    await fs.mkdir(patchDir, { recursive: true });
    await fs.mkdir(sessionsRoot, { recursive: true });
    await fs.writeFile(patchPath, conversationLaunchPatch(sessionsRoot, request.tools), 'utf8');

    const env = buildDshEnv(this.options, this.profileHome(), {
      ...request.tools.env,
      DSH_SYSTEM_PROMPT: request.systemPrompt,
    });
    const disposeGraceMs = this.options.disposeGraceMs ?? this.options.terminationGraceMs ?? 3000;
    const disposeEofGraceMs =
      this.options.disposeEofGraceMs ?? this.options.shutdownGraceMs ?? 6000;
    const sdkOptions: DeepSeekHarnessOptions = {
      ...(launch.bin ? { dshBin: launch.bin } : {}),
      profile: resolveChatProfileName(this.options),
      patches: [patchPath],
      dshHome: this.profileHome(),
      processCwd: request.workspaceDir,
      cwd: request.workspaceDir,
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
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      void harness.close().catch(() => undefined);
    };
    host.signal.addEventListener('abort', onAbort, { once: true });

    let sessionId = request.sessionRef;
    // A generated session id is not a persisted session yet. Only hand it back
    // to the host after resume succeeds or the first prompt is accepted.
    let sessionReady = false;
    try {
      await harness.start();
      if (host.signal.aborted || aborted) throw new Error('aborted');

      if (request.sessionRef) {
        try {
          await harness.client.resumeSession(request.sessionRef);
          sessionReady = true;
        } catch (error) {
          if (host.signal.aborted || aborted) throw new Error('aborted');
          return {
            status: 'failed',
            code: 'session_missing',
            message: `cannot resume DSH session: ${(error as Error).message}`,
          };
        }
      } else {
        sessionId = harness.session().id;
      }
      if (!sessionId) throw new Error('DSH conversation session has no id');

      const subscription = harness.client.subscribeSessionTree(sessionId);
      let assistantText = '';
      let failure: string | null = null;
      try {
        await harness.client.prompt(
          sessionId,
          [{ type: 'text', text: request.prompt }] as SdkPromptContentBlock[],
          { timeZone: 'UTC' },
        );
        // A fresh session id is only real after the runtime accepts its first
        // prompt. Persisting it earlier can leave a dead session_ref behind
        // when the first turn is cancelled before the session is created.
        if (!request.sessionRef) {
          sessionReady = true;
          host.setSessionRef(sessionId);
        }
        await harness.client.request('session/wait', { sessionId });
        for (let note = subscription.tryNext(); note; note = subscription.tryNext()) {
          failure ??= turnEndFailure(note);
          const text = assistantTextFromNotification(note);
          if (text !== null) assistantText = text;
        }
      } finally {
        subscription.close();
      }

      if (host.signal.aborted || aborted) throw new Error('aborted');
      if (failure) {
        return {
          status: 'failed',
          code: 'agent_error',
          message: failure,
          ...(sessionReady && sessionId ? { sessionRef: sessionId } : {}),
        };
      }
      return {
        status: 'succeeded',
        text: assistantText,
        ...(sessionReady && sessionId ? { sessionRef: sessionId } : {}),
      };
    } catch (error) {
      if (host.signal.aborted || aborted || (error as Error).message === 'aborted') {
        return {
          status: 'aborted',
          message: 'turn aborted',
          ...(sessionReady && sessionId ? { sessionRef: sessionId } : {}),
        };
      }
      return {
        status: 'failed',
        code: 'agent_error',
        message: (error as Error).message || String(error),
        ...(sessionReady && sessionId ? { sessionRef: sessionId } : {}),
      };
    } finally {
      host.signal.removeEventListener('abort', onAbort);
      await harness.close().catch(() => undefined);
    }
  }

  async dispose(): Promise<void> {
    // Each attempt owns and closes its own SDK harness subprocess.
  }
}
