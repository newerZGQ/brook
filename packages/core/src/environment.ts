import type { EnvironmentVariables } from '@brook/contracts';

/**
 * Owns the shared non-secret environment variables. Secrets stay in this
 * process/API layer and are masked before leaving the server.
 */
export class EnvironmentManager {
  constructor(private readonly env: EnvironmentVariables) {}

  static fromConfig(config: { environment: EnvironmentVariables }): EnvironmentManager {
    return new EnvironmentManager(config.environment);
  }

  values(): EnvironmentVariables {
    return this.env;
  }

  replace(next: EnvironmentVariables): void {
    for (const key of Object.keys(this.env)) delete this.env[key];
    Object.assign(this.env, next);
  }
}
