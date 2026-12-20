import type { AskUserLevel } from '@brook/contracts';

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

/** A skill snapshot resolved from the project when the attempt starts. */
export interface TaskSkill {
  id: string;
  name: string;
  revision: number;
  sha256: string;
  instructions: string;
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
  /** String initial inputs from the workflow, keyed by input name. */
  variables: Record<string, string>;
  inputs: Array<{ path: string; required: boolean; description?: string }>;
  outputs: Array<{ path: string; required: boolean; description?: string }>;
  openChangeRequests: Array<{ id: string; sourceNode: string; comment: string }>;
  /** Read-only snapshots of outputs marked rework_carry by the requesting node. */
  reworkDocuments: Array<{
    requestId: string;
    sourceNode: string;
    sourceRound: number;
    path: string;
    description?: string;
    required: boolean;
    round: number;
    sha256: string;
    bytes: number;
    content: string;
  }>;
  openComments: Array<{ id: string; body: string }>;
  /** Node-level question policy; `off` means no interactive human. */
  askUserLevel: AskUserLevel;
  /** Maximum number of questions the agent may create in this node round. */
  questionLimit: number;
  /** Questions already created in this node round before this attempt. */
  questionsUsed: number;
  /** Answered Q&A records from this node, in chronological order. */
  answeredQuestions: Array<{
    round: number;
    attempt: number;
    question: string;
    answer: string;
  }>;
  /** Skills selected by the node, in the order declared by its definition. */
  skills: TaskSkill[];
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

export type AttemptResult =
  | { status: 'succeeded'; summary?: string; sessionRef?: string }
  | { status: 'failed'; code: string; message: string; sessionRef?: string }
  | { status: 'aborted'; message?: string; sessionRef?: string };
