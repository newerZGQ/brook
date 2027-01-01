import { fileURLToPath } from 'node:url';
import { AgentRuntimeRegistry } from '@brook/agent-runtime';
import type { AppConfig } from '@brook/contracts';
import {
  loadAppConfig,
  ProductService,
  type NotificationChannelProvider,
} from '@brook/core';
import { SseHub } from './sse.js';
import { agentAdapterCatalog } from './agent-adapters.js';
import { ConversationManager } from './conversations.js';
import { probeMcpServer as probeMcpServerConnection } from '@brook/agent-adapter-kit';
import type { McpServer } from '@brook/contracts';
import { qqEmailProvider } from './notification-channels/qq-email.js';

export interface CreateServiceOptions {
  appDataDir: string;
  config?: AppConfig;
  hub?: SseHub;
  toolApiBase: string;
  deferScheduling?: boolean;
  /** Notification channel providers; defaults to the production `qq-email` provider. */
  notificationChannelProviders?: NotificationChannelProvider[];
  log?: (message: string, details?: Record<string, unknown>) => void;
}

export interface CreatedService {
  service: ProductService;
  hub: SseHub;
  config: AppConfig;
  runtimes: AgentRuntimeRegistry;
  conversations: ConversationManager;
}

export async function createService(options: CreateServiceOptions): Promise<CreatedService> {
  const log =
    options.log ??
    ((message: string, details?: Record<string, unknown>) => {
      console.log(`[brook] ${message}`, details ?? '');
    });
  const config = options.config ?? (await loadAppConfig(options.appDataDir));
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
  const hub = options.hub ?? new SseHub();
  const service = new ProductService({
    appDataDir: options.appDataDir,
    config,
    runtimes,
    notificationChannelProviders: options.notificationChannelProviders ?? [qqEmailProvider],
    emitSse: (event) => hub.broadcast(event),
    toolApiBase: options.toolApiBase,
    createRuntime,
    probeMcpServer: async (server: McpServer, environment: Record<string, string>) => {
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
    },
    log,
  });
  await service.initialize({ deferScheduling: options.deferScheduling });
  const conversations = new ConversationManager({
    service,
    runtimes,
    appDataDir: options.appDataDir,
    toolApiBase: options.toolApiBase,
    mcpServerPath: fileURLToPath(new URL('../conversation-mcp.mjs', import.meta.url)),
    emitSse: (event) => hub.broadcast(event),
    log,
  });
  await conversations.initialize();
  service.addProjectDeletionHook(async (projectId) => {
    await conversations.removeProjectReferences(projectId);
  });
  return { service, hub, config, runtimes, conversations };
}
