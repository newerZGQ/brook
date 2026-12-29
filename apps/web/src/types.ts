import type {
  AgentQuestion,
  AppDataLocationInfo,
  AskUserLevel,
  Blueprint,
  BlueprintSummary,
  Comment,
  CoordinatorDecisionRecord,
  InboxItem,
  LoopBudget,
  LoopSegmentState,
  NodeState,
  NodeDefinition,
  Owner,
  ProjectMeta,
  NodeSummary,
  ProjectStatus,
  ValidationResult,
  ProjectWorkflow,
  WorkflowDefinition,
  WorkflowDetail,
  WorkflowLibraryEntry,
  Skill,
  SkillSummary,
  WorkerInfo,
  WorkerPreset,
} from '@brook/contracts';

export interface ProjectResponse {
  project: ProjectMeta;
  workflow: ProjectWorkflow;
  nodes: Record<string, NodeState>;
  loops: Array<LoopSegmentState & { count: number; budget?: LoopBudget }>;
  comments: Record<string, Comment[]>;
  questions: Record<string, AgentQuestion[]>;
  inbox: { generated_at: string; items: InboxItem[] };
  status: ProjectStatus;
  corrupt: boolean;
}

export interface ProjectNodeSummary {
  id: string;
  title: string;
  status: NodeState['status'];
  round: number;
  phase: NodeState['phase'] | null;
}

export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
  owner: Owner;
  status: ProjectStatus;
  source: ProjectMeta['source'];
  createdAt: string;
  startedAt: string | null;
  revision: number;
  corrupt: boolean;
  nodes: ProjectNodeSummary[];
  runningNodes: ProjectNodeSummary[];
  failedNodes: ProjectNodeSummary[];
}

export interface IoAvailability {
  path: string;
  required: boolean;
  kind: 'file' | 'directory';
  description?: string;
  exists: boolean;
  nonEmpty: boolean;
}

export interface AttemptSummary {
  attemptId: string;
  round?: number;
  attempt?: number;
  status?: string;
  startedAt?: string;
  finishedAt?: string;
  runtimeId?: string;
  profileId?: string;
  failureCode?: string;
  failureMessage?: string;
  sessionRef?: string;
  summary?: string;
  modelRoute?: Record<string, unknown>;
}

export interface NodeDetail {
  projectId: string;
  nodeId: string;
  definition: ProjectWorkflow['nodes'][number];
  state: NodeState;
  inputs: IoAvailability[];
  comments: Comment[];
  questions: AgentQuestion[];
  availableActions: string[];
  recordFile: { path: string; exists: boolean };
  ai: {
    configured: boolean;
    workerKind: 'none' | 'ai' | 'script' | 'push' | 'pull';
    profileId: string | null;
    agentId: string | null;
    model: string | null;
    askUserLevel: AskUserLevel;
    questionLimit: number;
    questionsUsedThisRound: number;
    attempt: number;
    completedRound: number;
    activeAttemptId: string | null;
  };
  attempts: AttemptSummary[];
  coordinatorAttempts: AttemptSummary[];
  coordinator: {
    available: boolean;
    calls: number;
    maxCalls: number;
    tokens: number;
    maxTokens: number | null;
    active: boolean;
    locked: boolean;
    lastDecision: CoordinatorDecisionRecord | null;
    lastError: { code: string; message: string; at: string; attempt_id?: string } | null;
  } | null;
  retryNote: string | null;
}

export interface WorkflowSummary {
  id: string;
  name: string;
  revision: number;
  description?: string;
  nodeCount: number;
  nodeIds: string[];
  loopCount: number;
  usedByBlueprints: number;
  validation: ValidationResult;
}

export interface ResolvedBlueprintSegmentView {
  key: string;
  workflow: WorkflowLibraryEntry;
  nodes: NodeDefinition[];
}

export interface BlueprintDetail {
  blueprint: Blueprint;
  segments: ResolvedBlueprintSegmentView[];
  validation: ValidationResult;
}

export type {
  Blueprint,
  BlueprintSummary,
  WorkflowDetail,
  WorkflowLibraryEntry,
  Skill,
  SkillSummary,
};

export interface RuntimeInfo {
  id: string;
  adapter: string;
  registered: boolean;
  displayName?: string;
  adapterVersion?: string;
  protocolVersion?: number;
  capabilities?: Record<string, unknown>;
  health?: { ok: boolean; version?: string; details?: string; checkedAt?: string };
}

export interface AgentModelOption {
  id: string;
  name?: string;
}

export interface AgentModelsResponse {
  runtime: string;
  adapter: string;
  baseUrl: string;
  models: AgentModelOption[];
}

export interface ProfileInfo {
  id: string;
  runtime: string;
  modelRoute: Record<string, unknown>;
}

export interface InboxAggregate {
  schema: string;
  generated_at: string;
  items: InboxItem[];
}

export interface FileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  mtime?: string;
}

export interface FileListResponse {
  path: string;
  entries: FileEntry[];
}

export interface SystemInfo {
  version: string;
  appDataDir: string;
  configFile: string;
  workflowsDir: string;
  nodesDir: string;
  blueprintsDir: string;
  skillsDir: string;
  projectsDir: string;
  aiConcurrency: number;
  server: { host: string; port: number };
  appDataLocation: AppDataLocationInfo;
}

export interface FileReadResult {
  path: string;
  binary: boolean;
  tooLarge?: boolean;
  content?: string;
  bytes: number;
  mtime?: string;
}

export type { NodeSummary, WorkerInfo, WorkerPreset };
