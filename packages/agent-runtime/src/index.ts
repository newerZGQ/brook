export const AGENT_PROTOCOL_VERSION = 1;

export type WorkerToolName =
  | 'listInputs'
  | 'readInput'
  | 'readArtifact'
  | 'writeArtifact';

export interface WorkerIoStatus {
  path: string;
  kind: 'file' | 'directory';
  required: boolean;
  description?: string;
  exists: boolean;
  bytes?: number;
}

export interface WorkerToolset {
  listInputs(): Promise<WorkerIoStatus[]>;
  readInput(path: string): Promise<string>;
  readArtifact(path: string): Promise<string>;
  writeArtifact(path: string, content: string): Promise<void>;
}

export class WorkerToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'WorkerToolError';
  }
}

export interface TaskPackage {
  projectId: string;
  projectName: string;
  nodeId: string;
  nodeTitle: string;
  round: number;
  attempt: number;
  passMethod: string;
  prompt: string;
  inputs: Array<{ path: string; required: boolean; description?: string }>;
  outputs: Array<{ path: string; required: boolean; description?: string }>;
  openChangeRequests: Array<{ id: string; sourceNode: string; comment: string }>;
  openComments: Array<{ id: string; body: string }>;
  rules: string[];
}

export interface AttemptMaterials {
  attemptDir: string;
  inputsDir: string;
  currentDir: string;
  stagingDir: string;
  workspaceDir: string;
}

export interface ResolvedAgentProfile {
  id: string;
  runtimeId: string;
  options: Record<string, unknown>;
  /** Adapter implementation version resolved at attempt start (audit only). */
  adapterVersion?: string;
}

export interface AttemptRequest {
  attemptId: string;
  projectId: string;
  nodeId: string;
  round: number;
  attempt: number;
  profile: ResolvedAgentProfile;
  task: TaskPackage;
  materials: AttemptMaterials;
  timeoutMs: number;
}

export interface ToolBridgeInfo {
  /** Base URL of the local Worker Tool API, without the attempt path. */
  baseUrl: string;
  attemptId: string;
  token: string;
  protocolVersion: number;
}

export interface AttemptHost {
  signal: AbortSignal;
  tools: WorkerToolset;
  report?(event: AttemptEvent): void;
  runtimeDir: string;
  /** Present for out-of-process adapters that call the Worker Tool API over HTTP. */
  toolBridge?: ToolBridgeInfo;
}

export interface AttemptEvent {
  type: string;
  message?: string;
  data?: Record<string, unknown>;
}

export type AttemptResult =
  | { status: 'succeeded'; summary?: string; sessionRef?: string }
  | { status: 'failed'; code: string; message: string; sessionRef?: string }
  | { status: 'aborted'; message?: string; sessionRef?: string };

export interface AgentRuntimeDescriptor {
  id: string;
  displayName: string;
  capabilities: {
    ioBindings: Array<'tool-bridge' | 'sandbox-fs'>;
    sessionTrace: 'project-jsonl' | 'project-files' | 'project-ref' | 'none';
    progressEvents: boolean;
    cancellation: 'native' | 'process' | 'container' | 'remote-api';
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
