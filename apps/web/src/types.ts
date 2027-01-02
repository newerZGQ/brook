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
  AgentState,
  AgentDefinition,
  Owner,
  OwnerRequest,
  ProjectMeta,
  AgentSummary,
  ContextView,
  ProjectStatus,
  ValidationResult,
  ProjectWorkflow,
  WorkflowDefinition,
  WorkflowDetail,
  WorkflowLibraryEntry,
  Skill,
  SkillSummary,
  McpServer,
  McpServerSummary,
  WorkerInfo,
  WorkerPreset,
  TriggerSummaryView,
  TriggerDetailView,
  TriggerActivityView,
  TriggerActivityPage,
  TriggerPreviewResponse,
  TriggerListMeta,
  ScheduleTriggerConfig,
  GithubTriggerConfig,
  TriggerCreateBody,
  TriggerUpdateBody,
  WorkflowVariant,
  WorkflowVariantSummary,
  WorkflowVariantDiff,
  VariantBaseStatus,
  ProjectVariantBaseStatusMap,
} from '@brook/contracts';

export type {
  TriggerSummaryView,
  TriggerDetailView,
  TriggerActivityView,
  TriggerActivityPage,
  TriggerPreviewResponse,
  TriggerListMeta,
  ScheduleTriggerConfig,
  GithubTriggerConfig,
  TriggerCreateBody,
  TriggerUpdateBody,
  WorkflowVariant,
  WorkflowVariantSummary,
  WorkflowVariantDiff,
  VariantBaseStatus,
  ProjectVariantBaseStatusMap,
};

/** Base drift statuses for one project (first entry is the main segment). */
export const variantBaseStatusFor = (
  map: ProjectVariantBaseStatusMap | undefined,
  projectId: string,
): VariantBaseStatus[] | undefined => map?.[projectId];

export interface ProjectResponse {
  project: ProjectMeta;
  workflow: ProjectWorkflow;
  agents: Record<string, AgentState>;
  loops: Array<LoopSegmentState & { count: number; budget?: LoopBudget }>;
  comments: Record<string, Comment[]>;
  questions: Record<string, AgentQuestion[]>;
  ownerRequests: Record<string, OwnerRequest[]>;
  inbox: { generated_at: string; items: InboxItem[] };
  status: ProjectStatus;
  corrupt: boolean;
  variant_base_status?: ProjectVariantBaseStatusMap;
}

export interface ProjectAgentSummary {
  id: string;
  title: string;
  status: AgentState['status'];
  round: number;
  phase: AgentState['phase'] | null;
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
  pausedAt: string | null;
  revision: number;
  corrupt: boolean;
  agents: ProjectAgentSummary[];
  runningAgents: ProjectAgentSummary[];
  failedAgents: ProjectAgentSummary[];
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

export interface AgentDetail {
  projectId: string;
  agentId: string;
  definition: ProjectWorkflow['agents'][number];
  state: AgentState;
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
  gate: {
    enabled: boolean;
    /** Returns this agent already triggered as a requester in this iteration. */
    returns: number;
    /** Effective return limit for this agent as a requester (`max_returns` + its bonus). */
    maxReturns: number;
    /** Snapshot of the return that sent this agent back when `role === 'target'`. */
    snapshotReturns: number | null;
    /** Snapshot of that return's limit; matches ProjectPage's `GateBadge`. */
    snapshotMaxReturns: number | null;
    consultations: number;
    role: 'requester' | 'target' | null;
    peerAgentId: string | null;
    blockedReason: string | null;
  } | null;
  retryNote: string | null;
}

export interface WorkflowSummary {
  id: string;
  name: string;
  revision: number;
  description?: string;
  agentCount: number;
  agentIds: string[];
  loopCount: number;
  usedByBlueprints: number;
  validation: ValidationResult;
}

export interface ResolvedBlueprintSegmentView {
  key: string;
  workflow: WorkflowLibraryEntry;
  agents: AgentDefinition[];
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
  agentsDir: string;
  blueprintsDir: string;
  skillsDir: string;
  mcpServersDir: string;
  projectsDir: string;
  aiConcurrency: number;
  server: { host: string; port: number };
  appDataLocation: AppDataLocationInfo;
  currentWorkspace?: { id: string; name: string; dir: string };
  workspaces?: number;
  workspaceBoundary?: { denied: number };
}

export interface FileReadResult {
  path: string;
  binary: boolean;
  tooLarge?: boolean;
  content?: string;
  bytes: number;
  mtime?: string;
}

export type { AgentSummary, ContextView, WorkerInfo, WorkerPreset, McpServer, McpServerSummary };
export type {
  ComponentSummary,
  ComponentDetail,
  ComponentList,
  ComponentType,
  ConversationTarget,
  ConversationTargetKind,
  ConversationTargetSource,
  ConversationRecommendation,
} from '@brook/contracts';
