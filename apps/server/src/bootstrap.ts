import { AgentRuntimeRegistry } from '@brook/agent-runtime';
import { FakeAgentRuntime } from '@brook/adapter-fake';
import type { AppConfig } from '@brook/contracts';
import {
  loadAppConfig,
  ProductService,
} from '@brook/core';
import { SseHub } from './sse.js';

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
}

export async function createService(options: CreateServiceOptions): Promise<CreatedService> {
  const log =
    options.log ??
    ((message: string, details?: Record<string, unknown>) => {
      console.log(`[brook] ${message}`, details ?? '');
    });
  const config = options.config ?? (await loadAppConfig(options.appDataDir));
  const runtimes = new AgentRuntimeRegistry();
  for (const [id, cfg] of Object.entries(config.agentRuntimes)) {
    try {
      if (cfg.adapter === 'builtin:fake') {
        runtimes.register(id, new FakeAgentRuntime());
      } else if (cfg.adapter === 'builtin:dsh') {
        const moduleName = '@brook/adapter-dsh';
        const mod = (await import(moduleName)) as {
          DshAgentRuntime?: new (options: Record<string, unknown>) => import('@brook/agent-runtime').AgentRuntime;
        };
        if (!mod.DshAgentRuntime) throw new Error('adapter module does not export DshAgentRuntime');
        runtimes.register(id, new mod.DshAgentRuntime(cfg.options));
      } else if (cfg.adapter === 'builtin:codex') {
        const moduleName = '@brook/adapter-codex';
        const mod = (await import(moduleName)) as {
          CodexAgentRuntime?: new (options: Record<string, unknown>) => import('@brook/agent-runtime').AgentRuntime;
        };
        if (!mod.CodexAgentRuntime) throw new Error('adapter module does not export CodexAgentRuntime');
        runtimes.register(id, new mod.CodexAgentRuntime(cfg.options));
      } else {
        log('unsupported agent adapter, skipping runtime', { runtime: id, adapter: cfg.adapter });
      }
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
    log,
  });
  await service.initialize({ deferScheduling: options.deferScheduling });
  return { service, hub, config, runtimes };
}
