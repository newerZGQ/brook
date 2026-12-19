import type {
  AttemptHost,
  AttemptRequest,
  AttemptResult,
  ResolvedAgentProfile,
} from './protocol.js';

export interface AgentRuntimeDescriptor {
  id: string;
  displayName: string;
  capabilities: {
    ioBindings: Array<'tool-bridge' | 'sandbox-fs'>;
    sessionTrace: 'project-jsonl' | 'project-files' | 'project-ref' | 'none';
    progressEvents: boolean;
    cancellation: 'native' | 'process' | 'container' | 'remote-api';
    userQuestions: boolean;
  };
}

export interface RuntimeHealth {
  ok: boolean;
  version?: string;
  details?: string;
  checkedAt?: string;
}

export interface AgentRuntime {
  readonly id: string;
  readonly adapterVersion: string;
  readonly protocolVersion: number;
  describe(): AgentRuntimeDescriptor;
  health(profile: ResolvedAgentProfile): Promise<RuntimeHealth>;
  start(request: AttemptRequest, host: AttemptHost): Promise<AttemptResult>;
  dispose?(): Promise<void>;
}

export interface RegisteredRuntime {
  configId: string;
  runtime: AgentRuntime;
}

export class AgentRuntimeRegistry {
  private readonly runtimes = new Map<string, AgentRuntime>();

  register(id: string, runtime: AgentRuntime): void {
    if (this.runtimes.has(id)) {
      throw new Error(`Agent runtime already registered: ${id}`);
    }
    this.runtimes.set(id, runtime);
  }

  /** Replace an existing runtime or add a new one (used by hot config reload). */
  set(id: string, runtime: AgentRuntime): void {
    this.runtimes.set(id, runtime);
  }

  remove(id: string): AgentRuntime | undefined {
    const runtime = this.runtimes.get(id);
    this.runtimes.delete(id);
    return runtime;
  }

  get(id: string): AgentRuntime | undefined {
    return this.runtimes.get(id);
  }

  ids(): string[] {
    return [...this.runtimes.keys()];
  }

  async disposeAll(): Promise<void> {
    for (const runtime of this.runtimes.values()) {
      await runtime.dispose?.();
    }
  }
}

export interface AgentRuntimeBinding {
  id: string;
  adapter: string;
  runtime: AgentRuntime;
}
