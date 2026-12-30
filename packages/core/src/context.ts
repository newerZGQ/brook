import type { ContextConfig, ContextPath, ContextUpdate, ContextView } from '@brook/contracts';

export function buildContextView(
  config: ContextConfig,
  appDataDir: string,
): ContextView {
  return {
    schema: 'context/v2',
    prompt: config.prompt,
    paths: config.paths.map((entry) => ({ ...entry })),
    appDataDir,
  };
}

/**
 * Owns the shared Context configuration. The instance prompt and accessible
 * paths are read dynamically so new attempts and Assistant turns use the
 * latest values without restarting.
 */
export class ContextManager {
  constructor(private readonly config: ContextConfig) {}

  static fromConfig(config: { context: ContextConfig }): ContextManager {
    return new ContextManager(config.context);
  }

  prompt(): string {
    return this.config.prompt;
  }

  paths(): ContextPath[] {
    return this.config.paths;
  }

  /** Paths that the runtime sandbox is allowed to write to. */
  writablePaths(): ContextPath[] {
    return this.config.paths.filter((entry) => entry.access === 'write');
  }

  applyUpdate(input: ContextUpdate): void {
    if (input.prompt !== undefined) this.config.prompt = input.prompt;
    if (input.paths !== undefined) {
      this.config.paths.splice(0, this.config.paths.length, ...input.paths);
    }
  }
}
