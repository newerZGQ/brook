import type { RuntimeHealth } from '@brook/agent-runtime';

interface CacheEntry {
  profileKey: string;
  at: number;
  result: RuntimeHealth;
}

/** Small per-adapter TTL cache for health probes. */
export class HealthCache {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(private readonly ttlMs = 5000) {}

  get(id: string, profileKey: string, now = Date.now()): RuntimeHealth | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    if (entry.profileKey !== profileKey) return undefined;
    if (now - entry.at >= this.ttlMs) return undefined;
    return entry.result;
  }

  set(id: string, profileKey: string, result: RuntimeHealth, now = Date.now()): void {
    this.entries.set(id, { profileKey, at: now, result });
  }
}
