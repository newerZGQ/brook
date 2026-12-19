import type { AgentAdapter } from '@brook/agent-runtime';

type AdapterModule = { adapter?: AgentAdapter };
type AdapterLoader = () => Promise<AdapterModule>;

/**
 * Brook knows agent SDKs only through adapter ids in deployment config.
 * This catalog is the single composition point between those ids and the
 * adapter packages that own each SDK integration.
 */
export class AgentAdapterCatalog {
  private readonly loaders = new Map<string, AdapterLoader>();

  register(kind: string, loader: AdapterLoader): this {
    this.loaders.set(kind, loader);
    return this;
  }

  async load(kind: string): Promise<AgentAdapter | undefined> {
    const loader = this.loaders.get(kind);
    if (!loader) return undefined;
    const mod = await loader();
    if (!mod.adapter) {
      throw new Error(`adapter module for ${kind} does not export an adapter`);
    }
    if (mod.adapter.kind !== kind) {
      throw new Error(
        `adapter module for ${kind} declares kind ${mod.adapter.kind}`,
      );
    }
    return mod.adapter;
  }
}

export const agentAdapterCatalog = new AgentAdapterCatalog()
  .register('builtin:fake', () => import('@brook/adapter-fake'))
  .register('builtin:dsh', () => import('@brook/adapter-dsh'))
  .register('builtin:codex', () => import('@brook/adapter-codex'));
