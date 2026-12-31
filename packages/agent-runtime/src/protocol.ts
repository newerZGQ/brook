import type { AskUserLevel, CoordinatorDecision } from '@brook/contracts';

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
  /** Present only for coordinator attempts. */
  coordinatorDecide?(decision: CoordinatorDecision): Promise<void>;
}

/**
 * Project-internal file handoff carried by a transfer agent. `source` and
 * `target` are workspace-relative on their respective sides: a push reads the
 * worker workspace and writes the coordinator workspace, while a pull reads
 * the coordinator workspace and writes the worker workspace. A trailing slash
 * marks a directory.
 */
export interface TaskTransfer {
  kind: 'push' | 'pull';
  source: string;
  target: string;
}

/** A skill snapshot resolved from the project when the attempt starts. */
export interface TaskSkill {
  id: string;
  name: string;
  revision: number;
  sha256: string;
  instructions: string;
}

/**
 * A non-secret MCP server definition bound to one attempt. Environment values
 * are resolved by the executing worker and supplied separately on
 * AttemptRequest.mcpEnvironment; they never travel in the task package.
 */
export interface TaskMcpServer {
  id: string;
  name: string;
  revision: number;
  sha256: string;
  transport: 'stdio' | 'streamable-http';
  command?: string;
  args?: string[];
  /** Child environment variable -> shared environment variable name. */
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  credentials?: Record<string, { env: string; prefix?: string }>;
  tools: 'all' | string[];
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
  /**
   * Coordinator tasks run the same agent-runtime protocol but are not workflow
   * agents. They may only call the coordinator decision tool and must not write
   * workflow files.
   */
  role?: 'agent' | 'coordinator';
  projectId: string;
  projectName: string;
  agentId: string;
  agentTitle: string;
  round: number;
  attempt: number;
  /** Present when the agent runs inside a workflow-level loop. */
  loop?: { segment: string; iteration: number; count: number };
  passMethod: string;
  prompt: string;
  inputs: Array<{ path: string; required: boolean; description?: string }>;
  outputs: Array<{ path: string; description?: string }>;
  openComments: Array<{ id: string; body: string }>;
  /** Agent-level question policy; `off` means no interactive human. */
  askUserLevel: AskUserLevel;
  /** Maximum number of questions the agent may create in this agent round. */
  questionLimit: number;
  /** Questions already created in this agent round before this attempt. */
  questionsUsed: number;
  /** Answered Q&A records from this agent, in chronological order. */
  answeredQuestions: Array<{
    round: number;
    attempt: number;
    question: string;
    answer: string;
  }>;
  /** Skills selected by the agent, in the order declared by its definition. */
  skills: TaskSkill[];
  /** MCP servers selected by the agent, with the attempt's tool grants. */
  mcp?: TaskMcpServer[];
  rules: string[];
  /** Present only for a push/pull transfer agent. */
  transfer?: TaskTransfer;
}

export interface AttemptMaterials {
  attemptDir: string;
  inputsDir: string;
  currentDir: string;
  stagingDir: string;
  workspaceDir: string;
}

export interface AttemptContextPath {
  path: string;
  /** Owner-provided description shown to the model. */
  desc: string;
  /** Paths marked `read` are context references and are not added to sandboxes. */
  access: 'read' | 'write';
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
  agentId: string;
  round: number;
  attempt: number;
  profile: ResolvedAgentProfile;
  task: TaskPackage;
  materials: AttemptMaterials;
  /**
   * Existing runtime session to resume. Set when an attempt continues the same
   * round after a project pause instead of starting a fresh session.
   */
  sessionRef?: string;
  /**
   * Absolute directories outside the project workspace that this attempt may
   * also write to. The executing machine supplies its own list; coordinator
   * attempts only read.
   */
  contextPaths?: AttemptContextPath[];
  /** Owner-written prompt describing the executing Brook instance's core function. */
  contextPrompt?: string;
  /** Application data directory on the executing machine. */
  appDataDir?: string;
  /**
   * Only the environment values referenced by this attempt's MCP
   * servers. Resolved on the executing machine and never persisted.
   */
  mcpEnvironment?: Record<string, string>;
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
  /**
   * In-process question channel for adapters that can ask the owner directly.
   * Out-of-process tool plugins/MCP servers use the Worker Tool API instead.
   */
  askUser?(question: string, signal?: AbortSignal): Promise<string>;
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

export interface AttemptUsage {
  inputTokens?: number;
  outputTokens?: number;
  /** Provider-reported or derived total for the whole attempt. */
  totalTokens?: number;
}

export type AttemptResult =
  | { status: 'succeeded'; summary?: string; sessionRef?: string; usage?: AttemptUsage }
  | { status: 'failed'; code: string; message: string; sessionRef?: string; usage?: AttemptUsage }
  | { status: 'aborted'; message?: string; sessionRef?: string; usage?: AttemptUsage };
