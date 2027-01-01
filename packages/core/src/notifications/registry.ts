import type { NotificationChannelProvider } from './spi.js';

/**
 * Registry of notification channel providers keyed by `kind`. Core knows no
 * provider; the server layer registers `qq-email` and tests register `fake`.
 */
export class NotificationChannelRegistry {
  private readonly providers = new Map<string, NotificationChannelProvider>();

  register(provider: NotificationChannelProvider): void {
    if (this.providers.has(provider.kind)) {
      throw new Error(`notification channel provider already registered: ${provider.kind}`);
    }
    this.providers.set(provider.kind, provider);
  }

  get(kind: string): NotificationChannelProvider | undefined {
    return this.providers.get(kind);
  }

  kinds(): string[] {
    return [...this.providers.keys()];
  }

  list(): NotificationChannelProvider[] {
    return [...this.providers.values()];
  }
}
