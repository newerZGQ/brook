import { fileURLToPath } from 'node:url';
import { AgentRuntimeRegistry } from '@brook/agent-runtime';
import type { AppConfig } from '@brook/contracts';
import {
  loadAppConfig,
  ProductService,
} from '@brook/core';
import { SseHub } from './sse.js';
import { agentAdapterCatalog } from './agent-adapters.js';
import { ConversationManager } from './conversations.js';

export interface CreateServiceOptions {
  appDataDir: string;
  config?: AppConfig;
  hub?: SseHub;
  toolApiBase: string;
  deferScheduling?: boolean;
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
    emitSse: (event) => hub.broadcast(event),
    toolApiBase: options.toolApiBase,
    createRuntime,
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
  return { service, hub, config, runtimes, conversations };
}
