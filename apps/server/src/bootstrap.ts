import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentRuntimeRegistry } from '@brook/agent-runtime';
import type {
  AppConfig,
  DeploymentConfig,
  McpServer,
  RuntimeConfig,
  WorkspaceRuntimeOverride,
} from '@brook/contracts';
import {
  loadAppConfig,
  ProductService,
  type NotificationChannelProvider,
  type ProductServiceOptions,
} from '@brook/core';
import { SseHub } from './sse.js';
import { agentAdapterCatalog } from './agent-adapters.js';
import { ConversationManager } from './conversations.js';
import { probeMcpServer as probeMcpServerConnection } from '@brook/agent-adapter-kit';
import { qqEmailProvider } from './notification-channels/qq-email.js';
import { WorkspaceWatcher } from './watcher.js';

export type BrookLog = (message: string, details?: Record<string, unknown>) => void;

export interface CreateServiceOptions {
  appDataDir: string;
  config?: AppConfig;
  hub?: SseHub;
  toolApiBase: string;
  deferScheduling?: boolean;
  /** Notification channel providers; defaults to the production `qq-email` provider. */
  notificationChannelProviders?: NotificationChannelProvider[];
  /** Trigger scheduler overrides; tests inject a deterministic clock. */
  trigger?: {
    tickIntervalMs?: number;
    missedGraceMs?: number;
    now?: () => string;
    githubIngressEnabled?: boolean;
    webhookSecret?: string;
    disabled?: boolean;
  };
  log?: BrookLog;
}

export interface CreatedService {
  service: ProductService;
  hub: SseHub;
  config: AppConfig;
  runtimes: AgentRuntimeRegistry;
  conversations: ConversationManager;
}

/** One loaded workspace: its effective config and the instances that serve it. */
export interface WorkspaceRuntime {
  workspaceId: string;
  name: string;
  root: string;
  config: RuntimeConfig;
  service: ProductService;
  conversations: ConversationManager;
  runtimes: AgentRuntimeRegistry;
  watcher: WorkspaceWatcher;
}

export interface CreateWorkspaceRuntimeOptions {
  appDataDir: string;
  workspaceId: string;
  name: string;
  workspaceRoot: string;
  config: RuntimeConfig;
  deployment: DeploymentConfig;
  workspaceOverrides?: Record<string, WorkspaceRuntimeOverride>;
  hub: SseHub;
  toolApiBase: string;
  workspaceInfo?: ProductServiceOptions['workspaceInfo'];
  /** Notification channel providers; defaults to the production `qq-email` provider. */
  notificationChannelProviders?: NotificationChannelProvider[];
  log?: BrookLog;
}

function defaultLog(message: string, details?: Record<string, unknown>): void {
  console.log(`[brook] ${message}`, details ?? '');
}

type CreateRuntimeFn = NonNullable<ProductServiceOptions['createRuntime']>;

async function buildRuntimes(
  config: Pick<AppConfig, 'agentRuntimes'>,
  log: BrookLog,
): Promise<{ runtimes: AgentRuntimeRegistry; createRuntime: CreateRuntimeFn }> {
  const runtimes = new AgentRuntimeRegistry();
  const createRuntime = async (adapterId: string, runtimeOptions: Record<string, unknown>) => {
    const adapter = await agentAdapterCatalog.load(adapterId);
    if (!adapter) return undefined;
    return adapter.createRuntime(runtimeOptions);
  };
  for (const [id, cfg] of Object.entries(config.agentRuntimes)) {
    try {
      const runtime = await createRuntime(cfg.adapter, cfg.options);
      if (!runtime) {
        log('unsupported agent adapter, skipping runtime', { runtime: id, adapter: cfg.adapter });
        continue;
      }
      runtimes.register(id, runtime);
    } catch (err) {
      log('failed to register agent runtime', {
        runtime: id,
        adapter: cfg.adapter,
        error: String((err as Error).message ?? err),
      });
    }
  }
  return { runtimes, createRuntime: createRuntime as CreateRuntimeFn };
}

const mcpProbe: NonNullable<ProductServiceOptions['probeMcpServer']> = async (server: McpServer, environment) => {
  return probeMcpServerConnection(
    {
      id: server.id,
      name: server.name,
      revision: server.revision,
      sha256: '',
      transport: server.transport,
      ...(server.transport === 'stdio'
        ? {
            command: server.command,
            args: [...server.args],
            env: { ...server.env },
          }
        : {
            url: server.url,
            headers: { ...server.headers },
            credentials: Object.fromEntries(
              Object.entries(server.credentials).map(([header, credential]) => [
                header,
                { ...credential },
              ]),
            ),
          }),
      tools: 'all',
    },
    environment,
  );
};

const MCP_SERVER_PATH = fileURLToPath(new URL('../conversation-mcp.mjs', import.meta.url));

/**
 * Build one workspace runtime: its own `ProductService` and
 * `ConversationManager` rooted at `workspaceRoot`, its own SSE emit closure
 * (always tagged with this workspace) and its own project watcher.
 */
export async function createWorkspaceRuntime(
  options: CreateWorkspaceRuntimeOptions,
): Promise<WorkspaceRuntime> {
  const log = options.log ?? defaultLog;
  const { runtimes, createRuntime } = await buildRuntimes(options.config, log);
  const emitSse = (event: Parameters<NonNullable<ProductServiceOptions['emitSse']>>[0]) =>
    options.hub.broadcast(event, options.workspaceId);
  const service = new ProductService({
    appDataDir: options.appDataDir,
    workspaceId: options.workspaceId,
    workspaceRoot: options.workspaceRoot,
    deployment: options.deployment,
    ...(options.workspaceOverrides ? { workspaceOverrides: options.workspaceOverrides } : {}),
    ...(options.workspaceInfo ? { workspaceInfo: options.workspaceInfo } : {}),
    config: options.config,
    runtimes,
    notificationChannelProviders: options.notificationChannelProviders ?? [qqEmailProvider],
    emitSse,
    toolApiBase: options.toolApiBase,
    createRuntime,
    probeMcpServer: mcpProbe,
    log,
  });
  await service.initialize({ deferScheduling: true });
  const conversations = new ConversationManager({
    service,
    runtimes,
    workspaceId: options.workspaceId,
    workspaceRoot: options.workspaceRoot,
    toolApiBase: options.toolApiBase,
    mcpServerPath: MCP_SERVER_PATH,
    emitSse,
    log,
  });
  await conversations.initialize();
  service.addProjectDeletionHook(async (projectId) => {
    await conversations.removeProjectReferences(projectId);
  });
  const watcher = new WorkspaceWatcher(
    path.join(options.workspaceRoot, 'projects'),
    emitSse,
    log,
  );
  await watcher.start();
  return {
    workspaceId: options.workspaceId,
    name: options.name,
    root: options.workspaceRoot,
    config: options.config,
    service,
    conversations,
    runtimes,
    watcher,
  };
}

/**
 * Legacy single-directory assembly: one `ProductService` + `ConversationManager`
 * rooted at `appDataDir`. Kept for embedding and existing tests; the deployment
 * coordinator uses `WorkspaceManager` instead.
 */
export async function createService(options: CreateServiceOptions): Promise<CreatedService> {
  const log = options.log ?? defaultLog;
  const config = options.config ?? (await loadAppConfig(options.appDataDir));
  const { runtimes, createRuntime } = await buildRuntimes(config, log);
  const hub = options.hub ?? new SseHub();
  const workspaceId = config.workspaceId ?? 'ws_default';
  const emitSse = (event: Parameters<NonNullable<ProductServiceOptions['emitSse']>>[0]) =>
    hub.broadcast(event, workspaceId);
  const service = new ProductService({
    appDataDir: options.appDataDir,
    workspaceId,
    // A `workspace-config` config (loaded from an `app-config/v2` directory)
    // already carries the workspace root; legacy single-directory configs use
    // the app-data directory itself.
    workspaceRoot: config.workspaceRoot ?? options.appDataDir,
    config,
    runtimes,
    notificationChannelProviders: options.notificationChannelProviders ?? [qqEmailProvider],
    emitSse,
    toolApiBase: options.toolApiBase,
    createRuntime,
    probeMcpServer: mcpProbe,
    ...(options.trigger?.tickIntervalMs !== undefined
      ? { triggerTickIntervalMs: options.trigger.tickIntervalMs }
      : {}),
    ...(options.trigger?.missedGraceMs !== undefined
      ? { triggerMissedGraceMs: options.trigger.missedGraceMs }
      : {}),
    ...(options.trigger?.now ? { now: options.trigger.now } : {}),
    ...(options.trigger?.githubIngressEnabled !== undefined
      ? { githubIngressEnabled: options.trigger.githubIngressEnabled }
      : {}),
    ...(options.trigger?.webhookSecret !== undefined
      ? { githubWebhookSecret: options.trigger.webhookSecret }
      : {}),
    ...(options.trigger?.disabled !== undefined
      ? { triggersDisabled: options.trigger.disabled }
      : {}),
    log,
  });
  await service.initialize({ deferScheduling: options.deferScheduling });
  const conversations = new ConversationManager({
    service,
    runtimes,
    workspaceId,
    workspaceRoot: options.appDataDir,
    toolApiBase: options.toolApiBase,
    mcpServerPath: MCP_SERVER_PATH,
    emitSse,
    log,
  });
  await conversations.initialize();
  service.addProjectDeletionHook(async (projectId) => {
    await conversations.removeProjectReferences(projectId);
  });
  return { service, hub, config, runtimes, conversations };
}
