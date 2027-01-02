import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AiSpec,
  AppConfig,
  DeploymentConfig,
  WorkspaceRuntimeOverride,
  Blueprint,
  BlueprintSummary,
  Comment,
  CreateProjectInput,
  InboxItem,
  AgentState,
  ProjectEvent,
  ProjectMeta,
  ProjectSource,
  ProjectStatus,
  SseEvent,
  AgentSummary,
  AgentDefinition,
  Skill,
  SkillSummary,
  McpProbeResult,
  McpServer,
  McpServerSummary,
  ValidationIssue,
  ValidationResult,
  ProjectWorkflow,
  WorkflowDefinition,
  WorkflowDetail,
  WorkflowLibraryEntry,
  WorkflowRef,
  WorkflowSettings,
  WorkflowVariantAgentOverride,
  WorkflowVariantDiff,
  ContextUpdate,
  ContextView,
  AiSettings,
  AiSettingsUpdate,
  AssistantSettings,
  AssistantSettingsUpdate,
  EnvironmentVariables,
  NotificationDeliveryView,
  NotificationSettingsUpdate,
  NotificationSettingsView,
  NotificationTestResult,
  NotificationsConfig,
  OwnerRequest,
  GithubTriggerConfig,
  ScheduleTriggerConfig,
  Trigger,
  TriggerActivity,
  TriggerActivityOutcome,
  TriggerActivityPage,
  TriggerActivityView,
  TriggerActivityViewFilter,
  TriggerActivityOrder,
  TriggerCreateInput,
  TriggerDetailView,
  TriggerKindConfig,
  TriggerListMeta,
  TriggerPreviewResponse,
  TriggerSummaryView,
  TriggerUpdateInput,
} from '@brook/contracts';
import {
  blueprintSchema,
  DEFAULT_MAX_LOOP_COUNT,
  MAX_AI_CONCURRENCY,
  nextVariantName,
  triggerActivityViewSchema,
  triggerActivityOrderSchema,
  triggerCreateSchema,
  triggerUpdateSchema,
  workflowLibraryEntrySchema,
} from '@brook/contracts';
import { WorkerToolError } from '@brook/agent-runtime';
import type {
  AgentRuntime,
  AgentRuntimeRegistry,
  ResolvedAgentProfile,
} from '@brook/agent-runtime';
import {
  AppError,
  badRequest,
  preconditionFailed,
  runtimeUnavailable,
} from './errors.js';
import {
  appendLinesFsync,
  atomicWrite,
  ensureDir,
  randomId,
  readJson,
  safeResolve,
  sha256,
  toJson,
  toYaml,
} from './fs.js';
import { WorkflowLibrary } from './workflow-library.js';
import { AgentLibrary } from './agent-library.js';
import { BlueprintLibrary } from './blueprint-library.js';
import { SkillLibrary } from './skill-library.js';
import { McpServerLibrary, mcpServerToSummary } from './mcp-server-library.js';
import {
  analyzeGraph,
  resolveWorkflowEntry,
} from './workflow.js';
import {
  diffRuntimeOverrides,
  saveAgentSettings,
  saveDeploymentAgentProfiles,
  saveWorkspaceAiConcurrency,
  saveWorkspaceAssistant,
  saveWorkspaceContext,
  saveWorkspaceEnvironment,
  saveWorkspaceNotifications,
  saveWorkspaceRuntimeOverrides,
} from './config.js';
import { projectWorkflowFromWorkflow } from './workflow.js';
import { validateAgent } from './agent-definition.js';
import { assertUniqueName, generateLibraryId } from './library-ids.js';
import {
  applyAgentOverride,
  buildVariantAgentMap,
  computeVariantDiff,
  validateVariantOverrides,
} from './workflow-variant.js';
import {
  compileBlueprint,
  sourceFromWorkflow,
  type ResolvedBlueprintSegment,
} from './blueprint.js';
import type { BlueprintCompilation } from './blueprint.js';
import { ProjectActor, type ProjectSnapshot } from './project-actor.js';
import { AttemptRegistry } from './attempt-registry.js';
import { AttemptScheduler } from './scheduler.js';
import { WorkerManager } from './worker-manager.js';
import { WorkerPresetLibrary } from './worker-preset-library.js';
import { ProjectFiles } from './workspace-files.js';
import { buildInbox, deriveProjectStatus, inboxKindOrder } from './projections.js';
import {
  entryInputsForBlueprint,
  entryInputsForWorkflow,
  summarizeValidation,
  type BlueprintSegmentRef,
  type CandidateValidation,
  type EntryAgentRef,
  type EntryInputRequirement,
} from './start-contract.js';
import { ScriptRuntime, SCRIPT_RUNTIME_ID } from './script-runtime.js';
import { TransferRuntime, TRANSFER_RUNTIME_ID } from './transfer.js';
import { ContextManager, buildContextView } from './context.js';
import { EnvironmentManager } from './environment.js';
import { removeGitWorktree } from './git-worktree.js';
import { TriggerLibrary } from './trigger-library.js';
import { TriggerActivityStore } from './trigger-activity.js';
import { TriggerKindRegistry, githubKind, scheduleKind } from './trigger-kinds.js';
import {
  TriggerRunner,
  type GithubEventSummary,
  type TriggerRunResult,
} from './trigger-runner.js';
import { TriggerScheduler } from './trigger-scheduler.js';
import {
  GitHubTriggerIngress,
  describeFilter,
  evaluateGitHubFilters,
  githubEventLabel,
  type GitHubDeliveryInput,
  type GitHubIngressResult,
} from './trigger-github.js';
import { compileSchedule, describeSchedule, nextFireAt } from './trigger-cron.js';
import type { WorkflowGraphInfo } from './workflow.js';
import type { AttentionProjectInput } from './attention.js';
import {
  NotificationChannelRegistry,
  NotificationService,
  parseNotificationsConfig,
  type NotificationChannelProvider,
} from './notifications/index.js';

export interface ProductServiceOptions {
  /** Deployment-level app-data root; diagnostics and deployment-level files only. */
  appDataDir: string;
  /** Workspace that owns this instance (defaults to `ws_default`). */
  workspaceId?: string;
  /** Data root of this instance: `<appDataDir>/workspaces/<workspaceId>`. */
  workspaceRoot?: string;
  /** Deployment-level config; when present this instance runs in workspace mode. */
  deployment?: DeploymentConfig;
  /** Workspace overrides currently applied (workspace mode only). */
  workspaceOverrides?: Record<string, WorkspaceRuntimeOverride>;
  /** Live deployment workspace metadata for `systemInfo()`. */
  workspaceInfo?: () => {
    workspace: { id: string; name: string; dir: string };
    workspaces: number;
    boundaryDenied: number;
  };
  config: AppConfig;
  runtimes: AgentRuntimeRegistry;
  emitSse: (event: SseEvent) => void;
  /** Base URL of the Worker Tool API, reachable by out-of-process adapters. */
  toolApiBase: string;
  /** Build a fresh runtime instance after agent settings change. */
  createRuntime?: (
    adapter: string,
    options: Record<string, unknown>,
  ) => Promise<AgentRuntime | undefined>;
  /**
   * Probe one MCP server on this host. Installed by the server layer because
   * it needs the adapter-kit MCP client and must not leak resolved secrets.
   */
  probeMcpServer?: (
    server: McpServer,
    environment: Record<string, string>,
  ) => Promise<McpProbeResult>;
  /**
   * Notification channel providers (server layer injects `qq-email`; tests
   * inject `fake`). Defaults to no providers when omitted.
   */
  notificationChannelProviders?: NotificationChannelProvider[];
  log?: (message: string, details?: Record<string, unknown>) => void;
  /** Trigger scheduler tick interval (default 15000 ms). */
  triggerTickIntervalMs?: number;
  /** How late a due point may be evaluated before it counts as missed (default 120000 ms). */
  triggerMissedGraceMs?: number;
  /** Deterministic clock (defaults to the system clock). */
  now?: () => string;
  /** Whether the GitHub ingress is wired up; drives `receives_events` (default false). */
  githubIngressEnabled?: boolean;
  /** Operational kill switch: keep the definitions but never start the scheduler. */
  triggersDisabled?: boolean;
  /** Shared secret for GitHub delivery verification; no transport is registered yet. */
  githubWebhookSecret?: string;
}

export interface ProjectRegistryEntry {
  id: string;
  name: string;
  path: string;
  source: ProjectSource;
  createdAt: string;
}

interface ProjectRegistryFile {
  schema: 'projects-registry/v1';
  projects: ProjectRegistryEntry[];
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
  owner: ProjectMeta['owner'];
  status: ProjectStatus;
  source: ProjectMeta['source'];
  createdAt: string;
  startedAt: string | null;
  /** Set while the project is paused (persisted in project.yaml). */
  pausedAt: string | null;
  revision: number;
  corrupt: boolean;
  agents: ProjectAgentSummary[];
  runningAgents: ProjectAgentSummary[];
  failedAgents: ProjectAgentSummary[];
}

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

export interface ProfileInfo {
  id: string;
  runtime: string;
  modelRoute: Record<string, unknown>;
}

export interface InboxAggregate {
  schema: 'inbox/v1';
  generated_at: string;
  items: InboxItem[];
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

/** Resolved temporary workflow variant: base + variant validation and diff. */
export interface VariantResolution {
  /** Resolved base workflow (base_definition + base_agents). */
  base_workflow?: WorkflowDefinition;
  /** Resolved variant workflow (definition + overrides). */
  workflow?: WorkflowDefinition;
  /** Variant-resolved agent definitions (with overrides), in definition.agents order. */
  agents: AgentDefinition[];
  /** Combined result: overrides issues + base errors + variant errors. */
  validation: ValidationResult;
  /** Base-side outcome as-is, so callers can tell "base invalid" from "variant invalid". */
  base_validation: ValidationResult;
  diff?: WorkflowVariantDiff;
}

/** Frozen snapshot input shared by variant resolution, project creation and save. */
export interface VariantSnapshotInput {
  base: WorkflowRef;
  base_definition: WorkflowLibraryEntry;
  /** Union snapshot of base_definition.agents and definition.agents. */
  base_agents: AgentDefinition[];
  definition: WorkflowLibraryEntry;
  agent_overrides: WorkflowVariantAgentOverride[];
}

export interface VariantProjectInput extends VariantSnapshotInput {
  conversation_id: string;
  variant_id: string;
  diff: WorkflowVariantDiff;
  validation: ValidationResult;
  owner_confirmed: boolean;
  created_at: string;
}

export interface SaveVariantInput extends VariantSnapshotInput {
  name?: string;
  description?: string;
  /**
   * Called once after every dry-run check passed and before the first library
   * write. Throwing aborts the save with no library side effects.
   */
  onBeforeWrite?: (plan: { workflow_name: string; agent_names: string[] }) => Promise<void>;
}

export interface SaveVariantResult {
  workflow: WorkflowLibraryEntry;
  new_agents: AgentDefinition[];
  /** Overridden old agent id -> newly created library agent id. */
  agent_id_map: Record<string, string>;
}

export interface StartCandidateQuery {
  query?: string;
  /** Default 10, maximum 20. */
  limit?: number;
  /** Restrict the result to these (kind, id) pairs. Empty means no restriction. */
  targets?: Array<{ kind: 'workflow' | 'blueprint'; id: string }>;
}

/**
 * Candidate search terms: whitespace-split, lowercased. The same terms back
 * `startCandidates` and the read-only Component projection so both match the
 * same way.
 */
export function startSearchTerms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
}

/** True when every term occurs in `id name description` (case-insensitive). */
export function matchesStartTerms(
  terms: string[],
  id: string,
  name: string,
  description?: string,
): boolean {
  if (terms.length === 0) return true;
  const haystack = `${id} ${name} ${description ?? ''}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export interface StartCandidate {
  kind: 'workflow' | 'blueprint';
  id: string;
  name: string;
  revision: number;
  description?: string;
  valid: boolean;
  validation: CandidateValidation;
  entry_agents: EntryAgentRef[];
  entry_inputs: EntryInputRequirement[];
  entry_inputs_status: 'ok' | 'unavailable_invalid';
  segments?: BlueprintSegmentRef[];
}

export interface StartCandidatesResult {
  candidates: StartCandidate[];
  total: number;
  truncated: boolean;
}

function startCandidateErrors(err: unknown): ValidationIssue[] {
  if (err instanceof AppError) {
    const raw = err.details?.errors;
    if (Array.isArray(raw)) {
      const issues = raw.filter(
        (item): item is ValidationIssue =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as ValidationIssue).code === 'string' &&
          typeof (item as ValidationIssue).message === 'string',
      );
      if (issues.length > 0) return issues;
    }
    return [{ code: err.code, message: err.message, severity: 'error' }];
  }
  return [
    {
      code: 'internal_error',
      message: String((err as Error)?.message ?? err),
      severity: 'error',
    },
  ];
}

function initialState(agentId: string, now: string): AgentState {
  return {
    schema: 'agent-state/v1',
    agent_id: agentId,
    status: 'not_run',
    round: 0,
    phase: null,
    revision: 0,
    waiting_reason: null,
    failure_reason: null,
    ai: { attempt: 0, completed_round: 0, active_attempt_id: null },
    coordinator: {
      calls: 0,
      tokens: 0,
      active_attempt_id: null,
      last_decision: null,
      last_error: null,
    },
    retry_note: null,
    paused: null,
    resume_session_ref: null,
    last_decision: null,
    updated_at: now,
  };
}

function ownerDisplayName(): string {
  return process.env.USER || process.env.LOGNAME || 'owner';
}

export class ProductService {
  readonly skills: SkillLibrary;
  readonly mcpServers: McpServerLibrary;
  readonly workflows: WorkflowLibrary;
  readonly agents: AgentLibrary;
  readonly context: ContextManager;
  readonly environment: EnvironmentManager;
  readonly blueprints: BlueprintLibrary;
  readonly workerPresets: WorkerPresetLibrary;
  readonly attempts = new AttemptRegistry();
  readonly workers: WorkerManager;
  readonly scheduler: AttemptScheduler;
  readonly notifications: NotificationService;
  readonly triggers: TriggerLibrary;
  readonly triggerActivity: TriggerActivityStore;
  readonly triggerKinds: TriggerKindRegistry;
  readonly triggerRunner: TriggerRunner;
  readonly triggerScheduler: TriggerScheduler;
  private readonly githubIngress: GitHubTriggerIngress;
  private readonly triggersDisabled: boolean;
  private readonly triggerNow: () => string;
  private readonly notificationRegistry = new NotificationChannelRegistry();
  private currentNotifications: NotificationsConfig;
  private currentNotificationProblems: string[];
  private readonly actors = new Map<string, ProjectActor>();
  private readonly projectErrors = new Map<string, string>();
  private readonly projectDeletionHooks: Array<(projectId: string) => Promise<void>> = [];
  private registry: ProjectRegistryFile = { schema: 'projects-registry/v1', projects: [] };
  private readonly appDataDir: string;
  private readonly workspaceId: string;
  private readonly workspaceRoot: string;
  private readonly projectRoot: string;
  private readonly registryFile: string;
  private skillIdsCache = new Set<string>();
  private mcpServerIdsCache = new Set<string>();

  constructor(private readonly options: ProductServiceOptions) {
    this.appDataDir = options.appDataDir;
    this.workspaceId = options.workspaceId ?? options.config.workspaceId ?? 'ws_default';
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? options.config.workspaceRoot ?? options.appDataDir);
    const root = this.workspaceRoot;
    this.projectRoot = options.config.paths.projects ?? path.join(root, 'projects');
    this.registryFile = path.join(root, 'projects.json');
    this.context = ContextManager.fromConfig(options.config);
    this.environment = EnvironmentManager.fromConfig(options.config);
    this.skills = new SkillLibrary({
      dir: options.config.paths.skills ?? path.join(root, 'skills'),
    });
    this.mcpServers = new McpServerLibrary({
      dir: options.config.paths.mcpServers ?? path.join(root, 'mcp-servers'),
    });
    this.agents = new AgentLibrary({
      dir: options.config.paths.agents ?? path.join(root, 'agents'),
      runtimeIds: () => Object.keys(options.config.agentRuntimes),
      profileIds: () => Object.keys(options.config.agentProfiles),
      skillIds: () => [...this.skillIdsCache],
      mcpServerIds: () => [...this.mcpServerIdsCache],
      mcpSupport: (id) => this.mcpSupport(id),
    });
    this.workflows = new WorkflowLibrary({
      dir: options.config.paths.workflows ?? path.join(root, 'workflows'),
    });
    this.blueprints = new BlueprintLibrary({
      dir: options.config.paths.blueprints ?? path.join(root, 'blueprints'),
    });
    this.workerPresets = new WorkerPresetLibrary(
      path.join(root, 'worker-presets.json'),
    );
    // Script workers use an internal runtime; they are configured on agents and
    // agents, not as an entry in agentRuntimes.
    if (!this.options.runtimes.get(SCRIPT_RUNTIME_ID)) {
      this.options.runtimes.register(SCRIPT_RUNTIME_ID, new ScriptRuntime());
    }
    if (!this.options.runtimes.get(TRANSFER_RUNTIME_ID)) {
      this.options.runtimes.register(TRANSFER_RUNTIME_ID, new TransferRuntime());
    }
    this.workers = new WorkerManager({
      // In a multi-workspace deployment this manager serves exactly one
      // workspace: registrations and dispatched jobs carry that workspace id so
      // a worker bound to another workspace is rejected (FR-14).
      ...(this.options.deployment ? { workspaceId: this.workspaceId } : {}),
      localRuntimes: [...this.options.runtimes.ids()],
      localConcurrency: options.config.ai.concurrency,
      log: options.log,
      onChange: () => this.workerAvailabilityChanged(),
    });
    this.scheduler = new AttemptScheduler({
      concurrency: options.config.ai.concurrency,
      getActor: (projectId) => this.actors.get(projectId),
      runtimes: options.runtimes,
      workers: this.workers,
      toolApiBase: options.toolApiBase,
      log: options.log,
    });
    this.scheduler.pause();
    for (const provider of options.notificationChannelProviders ?? []) {
      this.notificationRegistry.register(provider);
    }
    const parsedNotifications = parseNotificationsConfig(options.config.notifications);
    this.currentNotifications = parsedNotifications.config;
    this.currentNotificationProblems = parsedNotifications.problems;
    if (parsedNotifications.problems.length > 0) {
      this.options.log?.('notifications config is invalid; notifications disabled', {
        problems: parsedNotifications.problems,
      });
    }
    this.notifications = new NotificationService({
      appDataDir: this.workspaceRoot,
      registry: this.notificationRegistry,
      getConfig: () => ({
        config: this.currentNotifications,
        problems: this.currentNotificationProblems,
      }),
      listProjects: () => this.notificationProjects(),
      log: options.log,
    });

    // ---- Triggers ----------------------------------------------------------
    this.triggerNow = options.now ?? (() => new Date().toISOString());
    this.triggersDisabled =
      options.triggersDisabled ?? process.env.BROOK_TRIGGERS_DISABLED === '1';
    this.triggers = new TriggerLibrary({
      dir: options.config.paths.triggers ?? path.join(root, 'triggers'),
      now: this.triggerNow,
      log: options.log,
    });
    this.triggerActivity = new TriggerActivityStore({
      dir: path.join(root, 'triggers-activity'),
      lockDir: path.join(root, 'locks'),
      now: this.triggerNow,
      log: options.log,
    });
    this.triggerKinds = new TriggerKindRegistry();
    this.triggerKinds.register(scheduleKind);
    this.triggerKinds.register(githubKind);
    const projectStatus = (projectId: string): ProjectStatus | null => this.projectStatusOf(projectId);
    this.triggerRunner = new TriggerRunner({
      activity: this.triggerActivity,
      createProject: (input) => this.createProject(input),
      startProject: (projectId, revision) => this.startProject(projectId, revision),
      projectStatus,
      writeProjectFile: (projectId, relPath, content) =>
        this.getProjectFiles(projectId).writeSystemFile(relPath, content),
      targetName: (target) => this.triggerTargetName(target.type, target.id),
      now: this.triggerNow,
      log: options.log,
    });
    const tickFromEnv = Number(process.env.BROOK_TRIGGER_TICK_MS);
    const graceFromEnv = Number(process.env.BROOK_TRIGGER_MISSED_GRACE_MS);
    this.triggerScheduler = new TriggerScheduler({
      library: this.triggers,
      activity: this.triggerActivity,
      runner: this.triggerRunner,
      lockDir: path.join(root, 'locks'),
      projectStatus,
      ...(options.triggerTickIntervalMs !== undefined
        ? { tickIntervalMs: options.triggerTickIntervalMs }
        : Number.isFinite(tickFromEnv) && tickFromEnv > 0
          ? { tickIntervalMs: tickFromEnv }
          : {}),
      ...(options.triggerMissedGraceMs !== undefined
        ? { missedGraceMs: options.triggerMissedGraceMs }
        : Number.isFinite(graceFromEnv) && graceFromEnv > 0
          ? { missedGraceMs: graceFromEnv }
          : {}),
      now: this.triggerNow,
      onChanged: (triggerId) =>
        this.options.emitSse({ type: 'trigger.changed', triggerId, at: this.triggerNow() }),
      log: options.log,
    });
    this.githubIngress = new GitHubTriggerIngress({
      getSecret: async () =>
        options.githubIngressEnabled ? options.githubWebhookSecret ?? null : null,
      ingest: (input) => this.evaluateGithubDelivery(input),
      attributeRejected: ({ deliveryId, repository, reason }) =>
        this.attributeRejectedDelivery(deliveryId, repository, reason),
      log: options.log,
    });
  }

  async initialize(options: { deferScheduling?: boolean } = {}): Promise<void> {
    await this.skills.init();
    await this.refreshSkillIds();
    await this.mcpServers.init();
    await this.refreshMcpServerIds();
    await this.agents.init();
    await this.workflows.init();
    await this.blueprints.init();
    await this.workerPresets.init();
    await ensureDir(this.projectRoot);
    await ensureDir(path.join(this.workspaceRoot, 'locks'));
    await this.loadRegistry();
    for (const entry of this.registry.projects) {
      try {
        await this.loadProjectActor(entry.path, entry.id);
      } catch (err) {
        const message = String((err as Error).message ?? err);
        this.projectErrors.set(entry.id, message);
        this.options.log?.('failed to load project', { projectId: entry.id, error: message });
      }
    }
    // After all actors are loaded and restart recovery has run.
    await this.notifications.initialize();
    await this.triggers.init();
    await this.triggerActivity.init();
    await this.triggerScheduler.reconcile();
    if (!options.deferScheduling) this.startScheduling();
  }

  startScheduling(): void {
    this.scheduler.resume();
    if (!this.triggersDisabled) this.triggerScheduler.start();
  }

  async shutdown(): Promise<void> {
    await this.triggerScheduler.stop();
    await this.notifications.shutdown();
    await this.scheduler.stop();
    await this.workers.shutdown();
  }

  private async refreshSkillIds(): Promise<void> {
    const skills = await this.skills.list();
    this.skillIdsCache = new Set(skills.map((skill) => skill.id));
  }

  private async refreshMcpServerIds(): Promise<void> {
    const servers = await this.mcpServers.list();
    this.mcpServerIdsCache = new Set(servers.map((server) => server.id));
  }

  /** Resolve a runtime or legacy profile id to its MCP tool-grant capability. */
  private mcpSupport(runtimeOrProfileId: string): boolean | undefined {
    let runtime = this.options.runtimes.get(runtimeOrProfileId);
    if (!runtime) {
      const profile = this.options.config.agentProfiles[runtimeOrProfileId];
      if (profile) runtime = this.options.runtimes.get(profile.runtime);
    }
    if (!runtime) return undefined;
    const mcp = runtime.describe().capabilities.mcp;
    if (!mcp) return false;
    return (
      (mcp.stdio || mcp.streamableHttp) &&
      mcp.toolFilter !== 'none'
    );
  }

  private workflowValidationOptions() {
    return {
      runtimeIds: Object.keys(this.options.config.agentRuntimes),
      profileIds: Object.keys(this.options.config.agentProfiles),
      skillIds: [...this.skillIdsCache],
      mcpServerIds: [...this.mcpServerIdsCache],
      mcpSupport: (id: string) => this.mcpSupport(id),
      maxLoopCount:
        this.options.config.workflow?.maxLoopCount ?? DEFAULT_MAX_LOOP_COUNT,
    };
  }

  private async loadAgentMap(ids: string[]): Promise<Map<string, AgentDefinition>> {
    const map = new Map<string, AgentDefinition>();
    for (const id of new Set(ids)) {
      try {
        map.set(id, await this.agents.get(id));
      } catch {
        // resolveWorkflowEntry reports the missing reference by id.
      }
    }
    return map;
  }

  private async resolveWorkflowModel(entry: WorkflowLibraryEntry): Promise<{
    workflow?: WorkflowDefinition;
    agents: AgentDefinition[];
    result: ValidationResult;
  }> {
    const agentMap = await this.loadAgentMap(entry.agents);
    const outcome = resolveWorkflowEntry(entry, agentMap, this.workflowValidationOptions());
    return {
      workflow: outcome.workflow,
      agents: entry.agents
        .map((id) => agentMap.get(id))
        .filter((agent): agent is AgentDefinition => Boolean(agent)),
      result: outcome.result,
    };
  }

  private validationError(
    code: string,
    message: string,
    path?: string,
  ): ValidationIssue {
    return {
      code,
      message,
      ...(path ? { path } : {}),
      severity: 'error',
    };
  }

  private async compileBlueprintModel(input: Blueprint): Promise<{
    compilation: BlueprintCompilation;
    segments: ResolvedBlueprintSegmentView[];
  }> {
    const errors: ValidationIssue[] = [];
    const resolvedSegments: ResolvedBlueprintSegment[] = [];
    const segments: ResolvedBlueprintSegmentView[] = [];
    for (const segment of input.segments) {
      let entry: WorkflowLibraryEntry;
      try {
        entry = await this.workflows.get(segment.workflow_id);
      } catch {
        errors.push(
          this.validationError(
            'workflow_ref_missing',
            `workflow "${segment.workflow_id}" is missing from the Workflow Library`,
          ),
        );
        continue;
      }
      const resolution = await this.resolveWorkflowModel(entry);
      segments.push({
        key: segment.key,
        workflow: entry,
        agents: resolution.agents,
      });
      if (!resolution.workflow || !resolution.result.valid) {
        errors.push(
          this.validationError(
            'workflow_invalid',
            `workflow "${entry.name}" is invalid`,
          ),
        );
        for (const issue of resolution.result.errors.slice(0, 20)) {
          errors.push({
            ...issue,
            message: `workflow "${entry.name}": ${issue.message}`,
          });
        }
        continue;
      }
      resolvedSegments.push({
        key: segment.key,
        workflow: resolution.workflow,
      });
    }
    if (errors.length > 0) {
      return {
        compilation: {
          result: { valid: false, errors, warnings: [] },
          source: {
            blueprint: { id: input.id, name: input.name },
            segments: input.segments.map((segment) => ({
              key: segment.key,
              workflow: {
                id: segment.workflow_id,
                name: segment.workflow_id,
                revision: 1,
              },
            })),
          },
        },
        segments,
      };
    }
    return {
      compilation: compileBlueprint(input, resolvedSegments, this.workflowValidationOptions()),
      segments,
    };
  }

  private async assertSkillUnused(id: string): Promise<void> {
    const agents = await this.agents.list();
    const users = agents.filter((agent) => agent.ai?.skills?.includes(id));
    if (users.length > 0) {
      throw preconditionFailed(`skill "${id}" is used by agents`, {
        agents: users.map((agent) => ({ id: agent.id, name: agent.name })),
      });
    }
  }

  private async assertMcpServerUnused(id: string): Promise<void> {
    const agents = await this.agents.list();
    const users = agents.filter((agent) =>
      agent.ai?.mcp?.some((binding) => binding.server === id),
    );
    if (users.length > 0) {
      throw preconditionFailed(`MCP server "${id}" is used by agents`, {
        agents: users.map((agent) => ({ id: agent.id, name: agent.name })),
      });
    }
  }

  private async assertAgentUnused(id: string): Promise<void> {
    const workflows = await this.workflows.list();
    const users = workflows.filter((workflow) => workflow.agents.includes(id));
    if (users.length > 0) {
      throw preconditionFailed(`agent "${id}" is used by workflows`, {
        workflows: users.map((workflow) => ({ id: workflow.id, name: workflow.name })),
      });
    }
  }

  private async assertWorkflowUnused(id: string): Promise<void> {
    const blueprints = await this.blueprints.list();
    const users = blueprints.filter((blueprint) =>
      blueprint.segments.some((segment) => segment.workflow_id === id),
    );
    if (users.length > 0) {
      throw preconditionFailed(`workflow "${id}" is used by blueprints`, {
        blueprints: users.map((blueprint) => ({ id: blueprint.id, name: blueprint.name })),
      });
    }
  }

  private async assertWorkflowForWrite(input: unknown): Promise<void> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    const record = input as Record<string, unknown>;
    const parsed = workflowLibraryEntrySchema.safeParse({
      ...record,
      id: typeof record.id === 'string' && record.id ? record.id : 'draft',
      revision: typeof record.revision === 'number' && record.revision > 0 ? record.revision : 1,
    });
    if (!parsed.success) return;
    const resolution = await this.resolveWorkflowModel(parsed.data);
    if (!resolution.result.valid) {
      throw preconditionFailed('workflow validation failed', {
        errors: resolution.result.errors,
      });
    }
  }

  private async assertBlueprintForWrite(input: unknown): Promise<void> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    const record = input as Record<string, unknown>;
    const parsed = blueprintSchema.safeParse({
      ...record,
      id: typeof record.id === 'string' && record.id ? record.id : 'draft',
      revision: typeof record.revision === 'number' && record.revision > 0 ? record.revision : 1,
    });
    if (!parsed.success) return;
    const { compilation } = await this.compileBlueprintModel(parsed.data);
    if (!compilation.result.valid) {
      throw preconditionFailed('blueprint validation failed', {
        errors: compilation.result.errors,
      });
    }
  }

  private async loadRegistry(): Promise<void> {
    const data = await readJson<ProjectRegistryFile>(this.registryFile, {
      schema: 'projects-registry/v1',
      projects: [],
    });
    let migrated = false;
    const projects = (Array.isArray(data.projects) ? data.projects : []).map((project) => {
      const entry = project as ProjectRegistryEntry & {
        source?: ProjectSource;
        workflowId?: string;
        workflowRevision?: number;
        templateId?: string;
        templateRevision?: number;
      };
      if (
        entry.source === undefined &&
        (entry.workflowId !== undefined ||
          entry.workflowRevision !== undefined ||
          entry.templateId !== undefined ||
          entry.templateRevision !== undefined)
      ) {
        migrated = true;
        const workflowId = entry.workflowId ?? entry.templateId ?? '';
        const workflowRevision = entry.workflowRevision ?? entry.templateRevision ?? 1;
        const source: ProjectSource = {
          segments: [
            {
              key: 'main',
              workflow: { id: workflowId, name: workflowId, revision: workflowRevision },
            },
          ],
        };
        return { id: entry.id, name: entry.name, path: entry.path, source, createdAt: entry.createdAt };
      }
      if (entry.workflowId !== undefined) {
        migrated = true;
        delete (entry as { workflowId?: string }).workflowId;
        delete (entry as { workflowRevision?: number }).workflowRevision;
      }
      return entry;
    });
    this.registry = {
      schema: 'projects-registry/v1',
      projects,
    };
    if (migrated) await this.saveRegistry();
  }

  private async saveRegistry(): Promise<void> {
    await atomicWrite(this.registryFile, toJson(this.registry));
  }

  private resolveAgent(ai: AiSpec): ResolvedAgentProfile {
    // New definitions select an agent runtime directly and carry model options
    // on the agent itself. A runtime id wins over a same-named legacy profile.
    const directRuntime = this.options.runtimes.get(ai.agent);
    if (directRuntime) {
      const options: Record<string, unknown> = {};
      if (ai.model) options.model = ai.model;
      if (ai.provider) options.provider = ai.provider;
      if (ai.reasoningEffort) options.reasoningEffort = ai.reasoningEffort;
      if (ai.maxTokens !== undefined) options.maxTokens = ai.maxTokens;
      return {
        id: ai.model ? `${ai.agent}:${ai.model}` : ai.agent,
        runtimeId: ai.agent,
        options,
        adapterVersion: directRuntime.adapterVersion,
      };
    }
    // Backward compatibility for project workflow copies and old workflows that
    // still reference a logical agent profile id.
    const profile = this.options.config.agentProfiles[ai.agent];
    if (!profile) {
      throw runtimeUnavailable(`agent runtime or legacy profile not found: ${ai.agent}`, {
        agentId: ai.agent,
      });
    }
    const runtime = this.options.runtimes.get(profile.runtime);
    if (!runtime) {
      throw runtimeUnavailable(`agent runtime is not registered: ${profile.runtime}`, {
        agentId: ai.agent,
        runtimeId: profile.runtime,
      });
    }
    const options: Record<string, unknown> = { ...profile.options };
    if (ai.model) options.model = ai.model;
    if (ai.provider) options.provider = ai.provider;
    if (ai.reasoningEffort) options.reasoningEffort = ai.reasoningEffort;
    if (ai.maxTokens !== undefined) options.maxTokens = ai.maxTokens;
    return {
      id: `${profile.runtime}${ai.model ? `:${ai.model}` : ''}`,
      runtimeId: profile.runtime,
      options,
      adapterVersion: runtime.adapterVersion,
    };
  }

  /**
   * Build a worker-side profile without shipping provider credentials. The
   * worker resolves the runtime id against its own local configuration.
   */
  private resolveWorkerAgent(ai: AiSpec, targetWorker: string): ResolvedAgentProfile {
    if (targetWorker === 'local') return this.resolveAgent(ai);
    let runtimeId = ai.agent;
    if (!this.options.config.agentRuntimes[runtimeId]) {
      const legacy = this.options.config.agentProfiles[ai.agent];
      if (legacy) runtimeId = legacy.runtime;
    }
    const options: Record<string, unknown> = {};
    if (ai.model) options.model = ai.model;
    if (ai.provider) options.provider = ai.provider;
    if (ai.reasoningEffort) options.reasoningEffort = ai.reasoningEffort;
    if (ai.maxTokens !== undefined) options.maxTokens = ai.maxTokens;
    return {
      id: ai.model ? `${runtimeId}:${ai.model}` : runtimeId,
      runtimeId,
      options,
    };
  }

  private workerAvailabilityChanged(): void {
    this.options.emitSse({ type: 'worker.changed', at: new Date().toISOString() });
    queueMicrotask(() => {
      for (const actor of this.actors.values()) {
        void actor.wakeWaitingForWorkers().catch((err) => {
          this.options.log?.('failed to wake worker-waiting agents', {
            error: String((err as Error).message ?? err),
          });
        });
      }
      this.scheduler.wake();
    });
  }

  listWorkers() {
    return this.workers.list();
  }

  async listWorkerPresets() {
    return this.workerPresets.list();
  }

  async createWorkerPreset(input: unknown) {
    const preset = await this.workerPresets.create(input);
    this.options.emitSse({ type: 'worker.changed', at: new Date().toISOString() });
    return preset;
  }

  async deleteWorkerPreset(name: string): Promise<void> {
    await this.workerPresets.delete(name);
    this.options.emitSse({ type: 'worker.changed', at: new Date().toISOString() });
  }

  private async loadProjectActor(dir: string, expectedId: string): Promise<ProjectActor> {
    const existing = this.actors.get(expectedId);
    if (existing) return existing;
    const actor = new ProjectActor({
      dir,
      scheduler: this.scheduler,
      attempts: this.attempts,
      resolveAgent: (ai, targetWorker) =>
        targetWorker && targetWorker !== 'local'
          ? this.resolveWorkerAgent(ai, targetWorker)
          : this.resolveAgent(ai),
      workerAvailable: (worker) => this.workers.isAvailable(worker),
      resolveEnvironment: () => this.environment.values(),
      resolveContextPaths: () => this.context.writablePaths(),
      resolveContextPrompt: () => this.context.prompt(),
      appDataDir: this.workspaceRoot,
      workspaceId: this.workspaceId,
      emitSse: this.options.emitSse,
      onCommit: () => this.notifications.wake(),
      log: this.options.log,
    });
    this.actors.set(expectedId, actor);
    try {
      await actor.init();
      const snapshot = actor.getSnapshot();
      if (snapshot.project.id !== expectedId) {
        throw new Error(
          `project id mismatch: registry has ${expectedId}, project.yaml has ${snapshot.project.id}`,
        );
      }
      this.projectErrors.delete(expectedId);
      return actor;
    } catch (err) {
      this.actors.delete(expectedId);
      throw err;
    }
  }

  getActorOrThrow(projectId: string): ProjectActor {
    const actor = this.actors.get(projectId);
    if (!actor) {
      const loadError = this.projectErrors.get(projectId);
      if (loadError) {
        throw new AppError('internal_error', `project failed to load: ${loadError}`, undefined, 500);
      }
      throw new AppError('not_found', `project not found: ${projectId}`, undefined, 404);
    }
    return actor;
  }

  // ---------------------------------------------------------------------------
  // Workflows
  // ---------------------------------------------------------------------------

  async listWorkflows(): Promise<WorkflowSummary[]> {
    const workflows = await this.workflows.list();
    const blueprints = await this.blueprints.list();
    const out: WorkflowSummary[] = [];
    for (const workflow of workflows) {
      const resolution = await this.resolveWorkflowModel(workflow);
      out.push({
        id: workflow.id,
        name: workflow.name,
        revision: workflow.revision,
        ...(workflow.description ? { description: workflow.description } : {}),
        agentCount: workflow.agents.length,
        agentIds: workflow.agents,
        loopCount: workflow.loop?.count ?? 1,
        usedByBlueprints: blueprints.filter((blueprint) =>
          blueprint.segments.some((segment) => segment.workflow_id === workflow.id),
        ).length,
        validation: resolution.result,
      });
    }
    return out;
  }

  /** Lightweight list of library workflow references (id / name / revision). */
  async listWorkflowRefs(): Promise<Array<{ id: string; name: string; revision: number }>> {
    const workflows = await this.workflows.list();
    return workflows.map((workflow) => ({
      id: workflow.id,
      name: workflow.name,
      revision: workflow.revision,
    }));
  }

  /**
   * Snapshot a library workflow: its entry, the agents it references, and the
   * validation outcome. Invalid workflows return their validation instead of
   * throwing so variants can be diffed against them.
   */
  async snapshotWorkflowBase(id: string): Promise<{
    entry: WorkflowLibraryEntry;
    agents: AgentDefinition[];
    validation: ValidationResult;
  }> {
    const entry = await this.workflows.get(id);
    const agents: AgentDefinition[] = [];
    for (const agentId of new Set(entry.agents)) {
      try {
        agents.push(await this.agents.get(agentId));
      } catch {
        // Missing agents stay out of the map; resolveWorkflowEntry reports agent_ref_missing.
      }
    }
    const agentMap = new Map(agents.map((agent) => [agent.id, agent]));
    const outcome = resolveWorkflowEntry(entry, agentMap, this.workflowValidationOptions());
    return { entry, agents, validation: outcome.result };
  }

  /**
   * Read agent definitions from the library by id (deduplicated, in input
   * order). Ids that do not exist are omitted so the library validator reports
   * `agent_ref_missing`.
   */
  async snapshotAgents(ids: string[]): Promise<AgentDefinition[]> {
    const out: AgentDefinition[] = [];
    for (const id of new Set(ids)) {
      try {
        out.push(await this.agents.get(id));
      } catch {
        // Missing agents are reported by resolveWorkflowEntry as agent_ref_missing.
      }
    }
    return out;
  }

  /**
   * Resolve base and variant with the same `resolveWorkflowEntry` +
   * `workflowValidationOptions()` the library uses, and compute the diff.
   */
  async resolveWorkflowVariant(input: VariantSnapshotInput): Promise<VariantResolution> {
    const overridesIssues = validateVariantOverrides(
      input.definition,
      input.agent_overrides,
      input.base_agents,
    );
    const baseMap = new Map<string, AgentDefinition>();
    for (const agent of input.base_agents) baseMap.set(agent.id, agent);
    const variantMap = buildVariantAgentMap(input.base_agents, input.agent_overrides);
    const options = this.workflowValidationOptions();
    const baseOutcome = resolveWorkflowEntry(input.base_definition, baseMap, options);
    const variantOutcome = resolveWorkflowEntry(input.definition, variantMap, options);
    const errors = [
      ...overridesIssues,
      ...baseOutcome.result.errors,
      ...variantOutcome.result.errors,
    ];
    const validation: ValidationResult = {
      valid: errors.length === 0,
      errors,
      warnings: variantOutcome.result.warnings,
    };
    const diff =
      baseOutcome.result.valid && variantOutcome.result.valid
        ? computeVariantDiff({
            base: baseOutcome.workflow!,
            variant: variantOutcome.workflow!,
            baseAgents: input.base_agents,
            overrides: input.agent_overrides,
          })
        : undefined;
    const agents = input.definition.agents
      .map((id) => variantMap.get(id))
      .filter((agent): agent is AgentDefinition => Boolean(agent));
    return {
      ...(baseOutcome.workflow ? { base_workflow: baseOutcome.workflow } : {}),
      ...(variantOutcome.workflow ? { workflow: variantOutcome.workflow } : {}),
      agents,
      validation,
      base_validation: baseOutcome.result,
      ...(diff ? { diff } : {}),
    };
  }

  /**
   * Read-only candidate list for starting a project from a conversation:
   * workflows and blueprints with their server validation state and, for valid
   * targets only, the entry agents' declared required inputs.
   */
  async startCandidates(input: StartCandidateQuery = {}): Promise<StartCandidatesResult> {
    if (input.query !== undefined && typeof input.query !== 'string') {
      throw badRequest('query must be a string when provided');
    }
    const query = input.query ?? '';
    const limit = input.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      throw badRequest('limit must be an integer between 1 and 20');
    }
    const terms = query
      ? startSearchTerms(query)
      : [];
    const matches = (id: string, name: string, description?: string): boolean =>
      matchesStartTerms(terms, id, name, description);
    const targetFilter =
      input.targets && input.targets.length > 0
        ? new Set(input.targets.map((target) => `${target.kind}\u0000${target.id}`))
        : undefined;
    const [workflows, blueprints] = await Promise.all([
      this.listWorkflows(),
      this.listBlueprints(),
    ]);
    type CandidateBase = {
      kind: 'workflow' | 'blueprint';
      id: string;
      name: string;
      revision: number;
      description?: string;
      validation: ValidationResult;
    };
    const bases: CandidateBase[] = [];
    for (const workflow of workflows) {
      if (!matches(workflow.id, workflow.name, workflow.description)) continue;
      if (targetFilter && !targetFilter.has(`workflow\u0000${workflow.id}`)) continue;
      bases.push({
        kind: 'workflow',
        id: workflow.id,
        name: workflow.name,
        revision: workflow.revision,
        ...(workflow.description ? { description: workflow.description } : {}),
        validation: workflow.validation,
      });
    }
    for (const blueprint of blueprints) {
      if (!matches(blueprint.id, blueprint.name, blueprint.description)) continue;
      if (targetFilter && !targetFilter.has(`blueprint\u0000${blueprint.id}`)) continue;
      bases.push({
        kind: 'blueprint',
        id: blueprint.id,
        name: blueprint.name,
        revision: blueprint.revision,
        ...(blueprint.description ? { description: blueprint.description } : {}),
        validation: blueprint.validation,
      });
    }
    bases.sort(
      (a, b) =>
        Number(b.validation.valid) - Number(a.validation.valid) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id) ||
        a.kind.localeCompare(b.kind),
    );
    const total = bases.length;
    const page = bases.slice(0, limit);
    const candidates: StartCandidate[] = [];
    for (const base of page) {
      let validation = base.validation;
      let entryAgents: EntryAgentRef[] = [];
      let entryInputs: EntryInputRequirement[] = [];
      let entryInputsStatus: StartCandidate['entry_inputs_status'] = 'ok';
      let segments: BlueprintSegmentRef[] | undefined;
      if (!validation.valid) {
        entryInputsStatus = 'unavailable_invalid';
      } else {
        try {
          if (base.kind === 'workflow') {
            // Only valid workflows are read: getWorkflow throws preconditionFailed when invalid.
            const detail = await this.getWorkflow(base.id);
            const contract = entryInputsForWorkflow(detail);
            entryAgents = contract.entry_agents;
            entryInputs = contract.entry_inputs;
          } else {
            const detail = await this.getBlueprint(base.id);
            validation = detail.validation;
            if (detail.validation.valid) {
              const contract = entryInputsForBlueprint(detail);
              entryAgents = contract.entry_agents;
              entryInputs = contract.entry_inputs;
              segments = contract.segments;
            } else {
              entryInputsStatus = 'unavailable_invalid';
            }
          }
        } catch (err) {
          // The library changed between the list and the detail call. Downgrade
          // this single candidate instead of failing the whole list.
          entryAgents = [];
          entryInputs = [];
          entryInputsStatus = 'unavailable_invalid';
          validation = { valid: false, errors: startCandidateErrors(err), warnings: [] };
        }
      }
      candidates.push({
        kind: base.kind,
        id: base.id,
        name: base.name,
        revision: base.revision,
        ...(base.description ? { description: base.description } : {}),
        valid: validation.valid,
        validation: summarizeValidation(validation),
        entry_agents: entryAgents,
        entry_inputs: entryInputs,
        entry_inputs_status: entryInputsStatus,
        ...(segments ? { segments } : {}),
      });
    }
    return { candidates, total, truncated: total > page.length };
  }

  async getWorkflow(id: string): Promise<WorkflowDetail> {
    const workflow = await this.workflows.get(id);
    const resolution = await this.resolveWorkflowModel(workflow);
    if (!resolution.result.valid) {
      throw preconditionFailed(`workflow "${id}" is invalid`, {
        errors: resolution.result.errors,
      });
    }
    return { workflow, agents: resolution.agents };
  }

  async validateWorkflow(input: unknown): Promise<ValidationResult> {
    const parsed = workflowLibraryEntrySchema.safeParse(input);
    if (!parsed.success) {
      return {
        valid: false,
        errors: parsed.error.issues.map((issue) => ({
          code: 'schema',
          message: `${issue.path.join('.') || '(root)'}: ${issue.message}`,
          path: issue.path.join('.'),
          severity: 'error' as const,
        })),
        warnings: [],
      };
    }
    return (await this.resolveWorkflowModel(parsed.data)).result;
  }

  async createWorkflow(input: unknown): Promise<WorkflowLibraryEntry> {
    await this.assertWorkflowForWrite(input);
    const workflow = await this.workflows.create(input);
    this.options.emitSse({ type: 'workflow.changed', at: new Date().toISOString() });
    return workflow;
  }

  async updateWorkflow(
    id: string,
    input: unknown,
    expectedRevision?: number,
  ): Promise<WorkflowLibraryEntry> {
    await this.assertWorkflowForWrite(input);
    const workflow = await this.workflows.update(id, input, expectedRevision);
    this.options.emitSse({ type: 'workflow.changed', at: new Date().toISOString() });
    return workflow;
  }

  async duplicateWorkflow(
    id: string,
    newId?: string,
    name?: string,
  ): Promise<WorkflowLibraryEntry> {
    const workflow = await this.workflows.duplicate(id, newId, name);
    this.options.emitSse({ type: 'workflow.changed', at: new Date().toISOString() });
    return workflow;
  }

  async deleteWorkflow(id: string, expectedRevision?: number): Promise<void> {
    await this.assertWorkflowUnused(id);
    await this.workflows.delete(id, expectedRevision);
    this.options.emitSse({ type: 'workflow.changed', at: new Date().toISOString() });
  }

  // ---------------------------------------------------------------------------
  // Blueprints
  // ---------------------------------------------------------------------------

  async validateBlueprint(input: unknown): Promise<ValidationResult> {
    const parsed = blueprintSchema.safeParse(input);
    if (!parsed.success) {
      return {
        valid: false,
        errors: parsed.error.issues.map((issue) => ({
          code: 'schema',
          message: `${issue.path.join('.') || '(root)'}: ${issue.message}`,
          path: issue.path.join('.'),
          severity: 'error' as const,
        })),
        warnings: [],
      };
    }
    return (await this.compileBlueprintModel(parsed.data)).compilation.result;
  }

  async getBlueprint(id: string): Promise<BlueprintDetail> {
    const blueprint = await this.blueprints.get(id);
    const { compilation, segments } = await this.compileBlueprintModel(blueprint);
    return { blueprint, segments, validation: compilation.result };
  }

  async createBlueprint(input: unknown): Promise<Blueprint> {
    await this.assertBlueprintForWrite(input);
    const blueprint = await this.blueprints.create(input);
    this.options.emitSse({ type: 'blueprint.changed', at: new Date().toISOString() });
    return blueprint;
  }

  async updateBlueprint(
    id: string,
    input: unknown,
    expectedRevision?: number,
  ): Promise<Blueprint> {
    await this.assertBlueprintForWrite(input);
    const blueprint = await this.blueprints.update(id, input, expectedRevision);
    this.options.emitSse({ type: 'blueprint.changed', at: new Date().toISOString() });
    return blueprint;
  }

  async duplicateBlueprint(id: string, newId?: string, name?: string): Promise<Blueprint> {
    const blueprint = await this.blueprints.duplicate(id, newId, name);
    this.options.emitSse({ type: 'blueprint.changed', at: new Date().toISOString() });
    return blueprint;
  }

  async deleteBlueprint(id: string, expectedRevision?: number): Promise<void> {
    await this.blueprints.delete(id, expectedRevision);
    this.options.emitSse({ type: 'blueprint.changed', at: new Date().toISOString() });
  }

  async listBlueprints(): Promise<BlueprintSummary[]> {
    const blueprints = await this.blueprints.list();
    const out: BlueprintSummary[] = [];
    for (const blueprint of blueprints) {
      const { compilation } = await this.compileBlueprintModel(blueprint);
      out.push({
        id: blueprint.id,
        name: blueprint.name,
        revision: blueprint.revision,
        ...(blueprint.description ? { description: blueprint.description } : {}),
        workflowCount: blueprint.segments.length,
        validation: compilation.result,
      });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Agents
  // ---------------------------------------------------------------------------

  async listAgents(): Promise<AgentSummary[]> {
    const agents = await this.agents.list();
    const workflows = await this.workflows.list();
    return agents.map((agent) => {
      const usedByWorkflows = workflows.filter((workflow) => workflow.agents.includes(agent.id)).length;
      return { ...agent, usedByWorkflows };
    });
  }

  async getAgent(id: string): Promise<AgentDefinition> {
    return this.agents.get(id);
  }

  validateAgent(input: unknown): ValidationResult {
    return this.agents.validate(input);
  }

  async createAgent(input: unknown): Promise<AgentDefinition> {
    const agent = await this.agents.create(input);
    this.options.emitSse({ type: 'agent.changed', at: new Date().toISOString() });
    return agent;
  }

  async updateAgent(
    id: string,
    input: unknown,
    expectedRevision?: number,
  ): Promise<AgentDefinition> {
    const agent = await this.agents.update(id, input, expectedRevision);
    this.options.emitSse({ type: 'agent.changed', at: new Date().toISOString() });
    return agent;
  }

  async duplicateAgent(id: string, newId?: string, name?: string): Promise<AgentDefinition> {
    const agent = await this.agents.duplicate(id, newId, name);
    this.options.emitSse({ type: 'agent.changed', at: new Date().toISOString() });
    return agent;
  }

  async deleteAgent(id: string, expectedRevision?: number): Promise<void> {
    await this.assertAgentUnused(id);
    await this.agents.delete(id, expectedRevision);
    this.options.emitSse({ type: 'agent.changed', at: new Date().toISOString() });
  }

  // ---------------------------------------------------------------------------
  // Skills
  // ---------------------------------------------------------------------------

  async listSkills(): Promise<SkillSummary[]> {
    const skills = await this.skills.list();
    const agents = await this.agents.list();
    return skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      revision: skill.revision,
      ...(skill.description ? { description: skill.description } : {}),
      instructionsBytes: Buffer.byteLength(skill.instructions, 'utf8'),
      usedByAgents: agents.filter((agent) => agent.ai?.skills?.includes(skill.id)).length,
    }));
  }

  async getSkill(id: string): Promise<Skill> {
    return this.skills.get(id);
  }

  validateSkill(input: unknown): ValidationResult {
    return this.skills.validateEntry(input);
  }

  async createSkill(input: unknown): Promise<Skill> {
    const skill = await this.skills.create(input);
    await this.refreshSkillIds();
    this.options.emitSse({ type: 'skill.changed', at: new Date().toISOString() });
    return skill;
  }

  async updateSkill(
    id: string,
    input: unknown,
    expectedRevision?: number,
  ): Promise<Skill> {
    const skill = await this.skills.update(id, input, expectedRevision);
    await this.refreshSkillIds();
    this.options.emitSse({ type: 'skill.changed', at: new Date().toISOString() });
    return skill;
  }

  async duplicateSkill(id: string, newId?: string, name?: string): Promise<Skill> {
    const skill = await this.skills.duplicate(id, newId, name);
    await this.refreshSkillIds();
    this.options.emitSse({ type: 'skill.changed', at: new Date().toISOString() });
    return skill;
  }

  async deleteSkill(id: string, expectedRevision?: number): Promise<void> {
    await this.assertSkillUnused(id);
    await this.skills.delete(id, expectedRevision);
    await this.refreshSkillIds();
    this.options.emitSse({ type: 'skill.changed', at: new Date().toISOString() });
  }

  async listMcpServers(): Promise<McpServerSummary[]> {
    const servers = await this.mcpServers.list();
    const agents = await this.agents.list();
    return servers.map((server) =>
      mcpServerToSummary(
        server,
        agents.filter((agent) =>
          agent.ai?.mcp?.some((binding) => binding.server === server.id),
        ).length,
      ),
    );
  }

  async getMcpServer(id: string): Promise<McpServer> {
    return this.mcpServers.get(id);
  }

  validateMcpServer(input: unknown): ValidationResult {
    return this.mcpServers.validateEntry(input);
  }

  async createMcpServer(input: unknown): Promise<McpServer> {
    const server = await this.mcpServers.create(input);
    await this.refreshMcpServerIds();
    this.options.emitSse({ type: 'mcp.changed', at: new Date().toISOString() });
    return server;
  }

  async updateMcpServer(
    id: string,
    input: unknown,
    expectedRevision?: number,
  ): Promise<McpServer> {
    const server = await this.mcpServers.update(id, input, expectedRevision);
    await this.refreshMcpServerIds();
    this.options.emitSse({ type: 'mcp.changed', at: new Date().toISOString() });
    return server;
  }

  async duplicateMcpServer(
    id: string,
    newId?: string,
    name?: string,
  ): Promise<McpServer> {
    const server = await this.mcpServers.duplicate(id, newId, name);
    await this.refreshMcpServerIds();
    this.options.emitSse({ type: 'mcp.changed', at: new Date().toISOString() });
    return server;
  }

  async deleteMcpServer(id: string, expectedRevision?: number): Promise<void> {
    await this.assertMcpServerUnused(id);
    await this.mcpServers.delete(id, expectedRevision);
    await this.refreshMcpServerIds();
    this.options.emitSse({ type: 'mcp.changed', at: new Date().toISOString() });
  }

  /**
   * Validate and connect to an MCP server draft, list its tools, and close.
   * This never persists the definition or calls an MCP tool.
   */
  async probeMcpServer(input: unknown): Promise<McpProbeResult> {
    const server = this.mcpServers.validateForWrite(input);
    if (!this.options.probeMcpServer) {
      throw runtimeUnavailable('MCP probing is not available in this service');
    }
    const environment = this.environment.values();
    const referenced = new Set<string>();
    if (server.transport === 'stdio') {
      for (const key of Object.values(server.env)) referenced.add(key);
    } else {
      for (const credential of Object.values(server.credentials)) {
        referenced.add(credential.env);
      }
    }
    const values = Object.fromEntries(
      [...referenced]
        .filter((key) => Object.prototype.hasOwnProperty.call(environment, key))
        .map((key) => [key, environment[key]!]),
    );
    try {
      return await this.options.probeMcpServer(server, values);
    } catch (error) {
      const detail = error as { code?: unknown; message?: unknown; details?: unknown };
      throw new AppError(
        'business_precondition',
        String(detail.message ?? error),
        {
          ...(typeof detail.code === 'string' ? { mcp_code: detail.code } : {}),
          ...(detail.details && typeof detail.details === 'object'
            ? detail.details as Record<string, unknown>
            : {}),
        },
        422,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------

  async createProject(input: CreateProjectInput): Promise<ProjectSnapshot> {
    const name = input.name.trim();
    if (!name) throw new AppError('bad_request', 'project name must not be empty', undefined, 400);
    let workflow: ProjectWorkflow;
    let source: ProjectSource;

    if (input.blueprintId) {
      const blueprint = await this.blueprints.get(input.blueprintId);
      const compiled = (await this.compileBlueprintModel(blueprint)).compilation;
      if (!compiled.workflow || !compiled.result.valid) {
        throw new AppError('business_precondition', 'blueprint is invalid', {
          errors: compiled.result.errors,
        }, 422);
      }
      workflow = compiled.workflow;
      source = compiled.source;
    } else {
      const entry = await this.workflows.get(input.workflowId!);
      const resolution = await this.resolveWorkflowModel(entry);
      if (!resolution.workflow || !resolution.result.valid) {
        throw new AppError('business_precondition', 'workflow is invalid', {
          errors: resolution.result.errors,
        }, 422);
      }
      workflow = projectWorkflowFromWorkflow(resolution.workflow);
      source = sourceFromWorkflow(resolution.workflow);
    }

    return this.materializeProject({ name, workflow, source });
  }

  /**
   * Create and freeze a project from a temporary workflow variant. Never
   * writes to the library and never touches existing projects.
   */
  async createProjectFromVariant(input: {
    name: string;
    variant: VariantProjectInput;
  }): Promise<ProjectSnapshot> {
    const name = input.name.trim();
    if (!name) throw new AppError('bad_request', 'project name must not be empty', undefined, 400);
    const variant = input.variant;
    const resolution = await this.resolveWorkflowVariant({
      base: variant.base,
      base_definition: variant.base_definition,
      base_agents: variant.base_agents,
      definition: variant.definition,
      agent_overrides: variant.agent_overrides,
    });
    if (!resolution.workflow || !resolution.validation.valid || !resolution.diff) {
      throw new AppError('business_precondition', 'workflow variant is invalid', {
        reason: 'variant_invalid',
        errors: resolution.validation.errors,
        ...(resolution.base_validation.valid ? {} : { base_invalid: true }),
      }, 422);
    }
    const workflow = projectWorkflowFromWorkflow(resolution.workflow);
    const source: ProjectSource = {
      segments: [
        {
          key: 'main',
          workflow: { ...variant.base },
          variant: {
            id: variant.variant_id,
            conversation_id: variant.conversation_id,
            diff: variant.diff,
            validation: { ...variant.validation, warnings: resolution.validation.warnings },
            gate_affected: variant.diff.gate_affected,
            owner_confirmed: variant.owner_confirmed,
            created_at: variant.created_at,
          },
        },
      ],
    };
    return this.materializeProject({ name, workflow, source });
  }

  /**
   * Save a temporary variant as a new library workflow (revision 1). Every
   * overridden agent becomes a new library agent; the base workflow and its
   * agents are never modified. Everything is validated before the first write.
   */
  async saveVariantAsWorkflow(input: SaveVariantInput): Promise<SaveVariantResult> {
    const resolution = await this.resolveWorkflowVariant({
      base: input.base,
      base_definition: input.base_definition,
      base_agents: input.base_agents,
      definition: input.definition,
      agent_overrides: input.agent_overrides,
    });
    if (!resolution.validation.valid || !resolution.diff) {
      throw new AppError('business_precondition', 'workflow variant is invalid', {
        reason: 'variant_invalid',
        errors: resolution.validation.errors,
        ...(resolution.base_validation.valid ? {} : { base_invalid: true }),
      }, 422);
    }
    const existingWorkflows = await this.workflows.list();
    const existingAgents = await this.agents.list();
    const workflowName =
      input.name?.trim() ||
      nextVariantName(input.base.name, existingWorkflows.map((workflow) => workflow.name));
    assertUniqueName('workflow', workflowName, existingWorkflows);

    const overrideById = new Map(
      input.agent_overrides.map((override) => [override.agent_id, override]),
    );
    const baseAgentById = new Map(input.base_agents.map((agent) => [agent.id, agent]));
    const takenNames = existingAgents.map((agent) => agent.name);
    const takenIds = new Set(existingAgents.map((agent) => agent.id));
    const drafts: AgentDefinition[] = [];
    const mapped: Record<string, string> = {};
    for (const agentId of input.definition.agents) {
      const override = overrideById.get(agentId);
      if (!override) continue;
      const baseAgent = baseAgentById.get(agentId);
      if (!baseAgent) continue;
      const overridden = applyAgentOverride(baseAgent, override);
      const agentName = nextVariantName(baseAgent.name, takenNames);
      const agentIdNew = await generateLibraryId({
        prefix: 'agent',
        name: agentName,
        exists: async (candidate) => takenIds.has(candidate),
      });
      takenNames.push(agentName);
      takenIds.add(agentIdNew);
      drafts.push({ ...overridden, id: agentIdNew, name: agentName, revision: 1 });
      mapped[agentId] = agentIdNew;
    }

    const dryEntry: WorkflowLibraryEntry = {
      ...input.definition,
      id: 'draft',
      name: workflowName,
      revision: 1,
      ...(input.description ? { description: input.description } : {}),
      agents: input.definition.agents.map((id) => mapped[id] ?? id),
      edges: input.definition.edges.map((edge) => ({
        from: mapped[edge.from] ?? edge.from,
        to: mapped[edge.to] ?? edge.to,
      })),
    };
    const options = this.workflowValidationOptions();
    for (const draft of drafts) {
      const outcome = validateAgent(draft, options);
      if (!outcome.result.valid) {
        throw new AppError('business_precondition', 'workflow variant agent override is invalid', {
          reason: 'variant_invalid',
          errors: outcome.result.errors,
        }, 422);
      }
    }
    const virtualMap = new Map<string, AgentDefinition>([
      ...(await this.loadAgentMap(dryEntry.agents)),
      ...drafts.map((draft) => [draft.id, draft] as const),
    ]);
    const outcome = resolveWorkflowEntry(dryEntry, virtualMap, options);
    if (!outcome.result.valid) {
      throw new AppError('business_precondition', 'workflow variant validation failed', {
        reason: 'variant_invalid',
        errors: outcome.result.errors,
      }, 422);
    }
    assertUniqueName('workflow', dryEntry.name, existingWorkflows);

    await input.onBeforeWrite?.({
      workflow_name: dryEntry.name,
      agent_names: drafts.map((draft) => draft.name),
    });

    const createEntry = { ...dryEntry } as Partial<WorkflowLibraryEntry>;
    delete createEntry.id;
    const created: AgentDefinition[] = [];
    let workflow: WorkflowLibraryEntry;
    try {
      for (const draft of drafts) created.push(await this.createAgent(draft));
      workflow = await this.createWorkflow(createEntry);
    } catch (err) {
      for (const agent of created) {
        await this.deleteAgent(agent.id).catch(() => undefined);
      }
      throw err;
    }
    return { workflow, new_agents: created, agent_id_map: mapped };
  }

  private async materializeProject(input: {
    name: string;
    workflow: ProjectWorkflow;
    source: ProjectSource;
  }): Promise<ProjectSnapshot> {
    const { name, workflow, source } = input;
    const skillIds = [
      ...new Set(
        workflow.agents.flatMap((agent) => agent.ai?.skills ?? []),
      ),
    ];
    const skillSnapshots: Array<{
      id: string;
      name: string;
      revision: number;
      sha256: string;
      path: string;
      raw: string;
    }> = [];
    for (const skillId of skillIds) {
      let skill: Skill;
      try {
        skill = await this.skills.get(skillId);
      } catch {
        throw preconditionFailed(`project workflow references missing skill "${skillId}"`);
      }
      const raw = toYaml(skill);
      skillSnapshots.push({
        id: skill.id,
        name: skill.name,
        revision: skill.revision,
        sha256: sha256(raw),
        path: `progress/skills/${skill.id}.yaml`,
        raw,
      });
    }

    const mcpServerIds = [
      ...new Set(
        workflow.agents.flatMap(
          (agent) => agent.ai?.mcp?.map((binding) => binding.server) ?? [],
        ),
      ),
    ];
    const mcpSnapshots: Array<{
      id: string;
      name: string;
      revision: number;
      sha256: string;
      path: string;
      raw: string;
    }> = [];
    for (const serverId of mcpServerIds) {
      let server: McpServer;
      try {
        server = await this.mcpServers.get(serverId);
      } catch {
        throw preconditionFailed(`project workflow references missing MCP server "${serverId}"`);
      }
      const raw = toYaml(server);
      mcpSnapshots.push({
        id: server.id,
        name: server.name,
        revision: server.revision,
        sha256: sha256(raw),
        path: `progress/mcp-servers/${server.id}.yaml`,
        raw,
      });
    }

    const now = new Date().toISOString();
    const projectId = randomId('prj');
    const dir = path.join(this.projectRoot, projectId);
    const workflowRaw = toYaml(workflow);
    const meta: ProjectMeta = {
      schema: 'project/v1',
      id: projectId,
      name,
      owner: { id: 'local-owner', display_name: ownerDisplayName() },
      created_at: now,
      started_at: null,
      source,
      copied_at: now,
      workflow_sha256: sha256(workflowRaw),
      revision: 0,
      paused_at: null,
      skill_snapshots: skillSnapshots.map(({ raw: _raw, ...snapshot }) => snapshot),
      mcp_snapshots: mcpSnapshots.map(({ raw: _raw, ...snapshot }) => snapshot),
    };
    const progressDir = path.join(dir, 'progress');
    const workspaceDir = path.join(dir, 'workspace');
    await ensureDir(path.join(workspaceDir, 'records'));
    const parameterFiles = new Map<string, string>();
    for (const agent of workflow.agents) {
      if (!agent.string_params) continue;
      const values = Object.fromEntries(
        agent.string_params.entries.map((entry) => [entry.name, entry.value]),
      );
      parameterFiles.set(
        agent.string_params.path,
        `${JSON.stringify(values, null, 2)}\n`,
      );
    }
    for (const [relPath, content] of parameterFiles) {
      await atomicWrite(await safeResolve(workspaceDir, relPath), content);
    }
    await ensureDir(path.join(progressDir, 'agents'));
    await ensureDir(path.join(progressDir, 'comments'));
    await ensureDir(path.join(progressDir, 'questions'));
    await ensureDir(path.join(progressDir, 'inbox'));
    await ensureDir(path.join(progressDir, 'runtime', 'journal'));
    await ensureDir(path.join(progressDir, 'runtime', 'attempts'));
    await ensureDir(path.join(progressDir, 'skills'));
    await ensureDir(path.join(progressDir, 'mcp-servers'));
    for (const snapshot of skillSnapshots) {
      await atomicWrite(path.join(dir, snapshot.path), snapshot.raw);
    }
    for (const snapshot of mcpSnapshots) {
      await atomicWrite(path.join(dir, snapshot.path), snapshot.raw);
    }
    await atomicWrite(path.join(progressDir, 'workflow.yaml'), workflowRaw);
    await atomicWrite(path.join(progressDir, 'project.yaml'), toYaml(meta));
    const agents = new Map<string, AgentState>();
    for (const def of workflow.agents) {
      const state = initialState(def.id, now);
      agents.set(def.id, state);
      await atomicWrite(
        path.join(progressDir, 'agents', def.id, 'agent.yaml'),
        toYaml(state),
      );
    }
    const commandId = randomId('cmd');
    const createdEvent: ProjectEvent = {
      seq: 1,
      commandId,
      at: now,
      actor: { kind: 'owner', id: meta.owner.id },
      type: 'project.created',
      data: {
        name,
        source,
      },
    };
    await appendLinesFsync(
      path.join(progressDir, 'events.jsonl'),
      [JSON.stringify(createdEvent)],
    );
    const inbox = buildInbox(meta, workflow, agents, now);
    await atomicWrite(path.join(progressDir, 'inbox', 'inbox.json'), toJson(inbox));

    this.registry.projects.push({
      id: projectId,
      name,
      path: dir,
      source,
      createdAt: now,
    });
    await this.saveRegistry();
    const actor = await this.loadProjectActor(dir, projectId);
    return actor.getSnapshot();
  }

  async listProjects(): Promise<ProjectSummary[]> {
    const out: ProjectSummary[] = [];
    for (const entry of this.registry.projects) {
      const actor = this.actors.get(entry.id);
      if (!actor) continue;
      const snapshot = actor.getSnapshot();
      const agents: ProjectAgentSummary[] = snapshot.workflow.agents.map((def) => {
        const agent = snapshot.agents[def.id];
        return {
          id: def.id,
          title: def.title,
          status: agent?.status ?? 'not_run',
          round: agent?.round ?? 0,
          phase: agent?.phase ?? null,
        };
      });
      out.push({
        id: entry.id,
        name: entry.name,
        path: entry.path,
        owner: snapshot.project.owner,
        status: snapshot.status,
        source: snapshot.project.source,
        createdAt: snapshot.project.created_at,
        startedAt: snapshot.project.started_at,
        pausedAt: snapshot.project.paused_at,
        revision: snapshot.project.revision,
        corrupt: snapshot.corrupt,
        agents,
        runningAgents: agents.filter((n) => n.status === 'running'),
        failedAgents: agents.filter((n) => n.status === 'failed'),
      });
    }
    out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return out;
  }

  getProjectSnapshot(projectId: string): ProjectSnapshot {
    return this.getActorOrThrow(projectId).getSnapshot();
  }

  getProjectFiles(projectId: string): ProjectFiles {
    const actor = this.getActorOrThrow(projectId);
    return new ProjectFiles(actor.getWorkspaceDir());
  }

  async getEvents(
    projectId: string,
    after = 0,
    limit = 200,
  ): Promise<ProjectEvent[]> {
    return this.getActorOrThrow(projectId).getEvents(after, limit);
  }

  async aggregateInbox(projectId?: string): Promise<InboxAggregate> {
    const items: InboxItem[] = [];
    if (projectId) {
      items.push(...this.getActorOrThrow(projectId).getSnapshot().inbox.items);
    } else {
      for (const actor of this.actors.values()) {
        items.push(...actor.getSnapshot().inbox.items);
      }
    }
    items.sort(
      (a, b) =>
        inboxKindOrder[a.kind] - inboxKindOrder[b.kind] || a.agentTitle.localeCompare(b.agentTitle),
    );
    return { schema: 'inbox/v1', generated_at: new Date().toISOString(), items };
  }

  // ---------------------------------------------------------------------------
  // Runtime/profile introspection and preflight
  // ---------------------------------------------------------------------------

  profileInfos(): ProfileInfo[] {
    return Object.entries(this.options.config.agentProfiles).map(([id, profile]) => {
      const modelRoute: Record<string, unknown> = {};
      for (const key of ['provider', 'model', 'reasoningEffort', 'maxTokens']) {
        if (profile.options[key] !== undefined) modelRoute[key] = profile.options[key];
      }
      return { id, runtime: profile.runtime, modelRoute };
    });
  }

  async runtimeInfos(): Promise<RuntimeInfo[]> {
    const out: RuntimeInfo[] = [];
    for (const [id, cfg] of Object.entries(this.options.config.agentRuntimes)) {
      const runtime = this.options.runtimes.get(id);
      if (!runtime) {
        out.push({
          id,
          adapter: cfg.adapter,
          registered: false,
          health: { ok: false, details: 'adapter is not registered' },
        });
        continue;
      }
      const profileEntry = Object.entries(this.options.config.agentProfiles).find(
        ([, p]) => p.runtime === id,
      );
      const profile: ResolvedAgentProfile = {
        id: profileEntry?.[0] ?? '__health__',
        runtimeId: id,
        options: profileEntry?.[1].options ?? {},
      };
      const descriptor = runtime.describe();
      const health = await runtime.health(profile).catch((err) => ({
        ok: false,
        details: String((err as Error).message ?? err),
      }));
      out.push({
        id,
        adapter: cfg.adapter,
        registered: true,
        displayName: descriptor.displayName,
        adapterVersion: runtime.adapterVersion,
        protocolVersion: runtime.protocolVersion,
        capabilities: descriptor.capabilities as unknown as Record<string, unknown>,
        health,
      });
    }
    return out;
  }

  async checkAgentHealth(ai: AiSpec): Promise<void> {
    const agent = this.resolveAgent(ai);
    const runtime = this.options.runtimes.get(agent.runtimeId);
    if (!runtime) {
      throw runtimeUnavailable(`agent runtime is not registered: ${agent.runtimeId}`);
    }
    const health = await runtime.health(agent).catch((err) => ({
      ok: false,
      details: String((err as Error).message ?? err),
    }));
    if (!health.ok) {
      throw runtimeUnavailable(`agent "${agent.runtimeId}" is not healthy`, {
        agentId: ai.agent,
        runtimeId: agent.runtimeId,
        details: health.details,
      });
    }
  }

  private async preflightProfilesForAgents(
    snapshot: ProjectSnapshot,
    agentIds: string[],
  ): Promise<void> {
    const agents = new Map<string, AiSpec>();
    for (const agentId of agentIds) {
      const def = snapshot.workflow.agents.find((n) => n.id === agentId);
      if (!def?.ai) continue;
      agents.set(JSON.stringify(def.ai), def.ai);
    }
    for (const ai of agents.values()) {
      await this.checkAgentHealth(ai);
    }
  }

  private workflowGraph(snapshot: ProjectSnapshot) {
    return analyzeGraph(
      snapshot.workflow.agents.map((n) => n.id),
      snapshot.workflow.edges,
    );
  }

  private async preflightAction(
    projectId: string,
    action: 'start' | 'retry',
    agentId?: string,
  ): Promise<void> {
    const snapshot = this.getProjectSnapshot(projectId);
    if (snapshot.corrupt) return;
    const graph = this.workflowGraph(snapshot);
    if (!graph) return;
    const ids = new Set<string>();
    if (action === 'start') {
      if (!snapshot.project.started_at) {
        for (const entryId of graph.entryIds) ids.add(entryId);
      }
    } else if (action === 'retry' && agentId) {
      for (const id of graph.downstream.get(agentId) ?? [agentId]) {
        ids.add(id);
      }
    }
    await this.preflightProfilesForAgents(snapshot, [...ids]);
  }

  // ---------------------------------------------------------------------------
  // Project actions (preflight + actor delegation)
  // ---------------------------------------------------------------------------

  async startProject(projectId: string, expectedRevision: number): Promise<ProjectSnapshot> {
    await this.preflightAction(projectId, 'start');
    const actor = this.getActorOrThrow(projectId);
    await actor.startProject(expectedRevision);
    return actor.getSnapshot();
  }

  /** Pause the project and interrupt every running agent (Esc-like). */
  async pauseProject(projectId: string, expectedRevision: number): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.pauseProject(expectedRevision);
    return actor.getSnapshot();
  }

  /** Resume a paused project and continue the interrupted agents. */
  async resumeProject(projectId: string, expectedRevision: number): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.resumeProject(expectedRevision);
    // Agents waiting for a worker were paused as well. A worker may have come
    // online while the project was paused, so wake them now that it is resumed.
    await actor.wakeWaitingForWorkers().catch((err) => {
      this.options.log?.('failed to wake worker-waiting agents after resume', {
        projectId,
        error: String((err as Error).message ?? err),
      });
    });
    return actor.getSnapshot();
  }

  /**
   * Permanently delete a project and all of its data.
   *
   * The caller must pass explicit confirmation (`true` or the project id); the
   * check lives here so no API caller can delete a project by accident. Running
   * agents are interrupted first, conversation references are purged, the Git
   * worktree (if any) is removed and the project directory is deleted.
   */
  async deleteProject(
    projectId: string,
    confirm: boolean | string,
  ): Promise<{ deleted: true; projectId: string }> {
    if (confirm !== true && confirm !== projectId) {
      throw badRequest(
        'deleting a project requires explicit confirmation: pass confirm: true or the project id',
        { reason: 'confirm_required' },
      );
    }
    const entry = this.registry.projects.find((project) => project.id === projectId);
    const actor = this.actors.get(projectId);
    if (!entry && !actor) {
      throw new AppError('not_found', `project not found: ${projectId}`, undefined, 404);
    }
    const projectDir = entry?.path ?? actor!.getProjectDir();
    // Stop every running agent and in-flight attempt of this project first.
    await this.scheduler.stopProject(projectId);
    this.attempts.removeProject(projectId);
    // Drop app-level references (conversations) while the project still exists.
    for (const hook of this.projectDeletionHooks) {
      await hook(projectId).catch((err) => {
        this.options.log?.('project deletion hook failed', {
          projectId,
          error: String((err as Error).message ?? err),
        });
      });
    }
    this.registry.projects = this.registry.projects.filter(
      (project) => project.id !== projectId,
    );
    await this.saveRegistry();
    this.actors.delete(projectId);
    this.projectErrors.delete(projectId);
    await this.notifications.onProjectDeleted(projectId);
    // A project directory may be a Git worktree: unregister it first (the
    // branch and committed content stay in the repository), then delete the
    // directory with progress/, records/, artifacts/ and inputs/.
    await removeGitWorktree(projectDir, this.options.log);
    await fs.rm(projectDir, { recursive: true, force: true });
    this.options.emitSse({
      type: 'project.changed',
      projectId,
      at: new Date().toISOString(),
    });
    return { deleted: true, projectId };
  }

  /**
   * Register a hook that drops app-level references to a deleted project.
   * The conversation manager uses it to forget the project id in every
   * conversation file.
   */
  addProjectDeletionHook(hook: (projectId: string) => Promise<void>): void {
    this.projectDeletionHooks.push(hook);
  }

  async submitAgent(
    projectId: string,
    agentId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.submit(agentId, expectedRevision);
    return actor.getSnapshot();
  }

  async approveAgent(
    projectId: string,
    agentId: string,
    expectedRevision: number,
    comment?: string,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.approve(agentId, expectedRevision, comment);
    return actor.getSnapshot();
  }

  async rejectAgent(
    projectId: string,
    agentId: string,
    expectedRevision: number,
    comment?: string,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.reject(agentId, expectedRevision, comment);
    return actor.getSnapshot();
  }

  async retryAgent(
    projectId: string,
    agentId: string,
    expectedRevision: number,
    note?: string,
  ): Promise<ProjectSnapshot> {
    await this.preflightAction(projectId, 'retry', agentId);
    const actor = this.getActorOrThrow(projectId);
    await actor.retry(agentId, expectedRevision, note);
    return actor.getSnapshot();
  }

  async triggerCoordinator(
    projectId: string,
    agentId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.triggerCoordinator(agentId, expectedRevision);
    return actor.getSnapshot();
  }

  async addComment(projectId: string, agentId: string, body: string): Promise<Comment> {
    return this.getActorOrThrow(projectId).addComment(agentId, body);
  }

  async setCommentStatus(
    projectId: string,
    agentId: string,
    commentId: string,
    status: 'open' | 'resolved',
  ): Promise<Comment> {
    return this.getActorOrThrow(projectId).setCommentStatus(agentId, commentId, status);
  }

  async askQuestion(
    attemptId: string,
    question: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const record = this.attempts.get(attemptId);
    if (!record || !record.active) {
      throw new WorkerToolError('attempt_inactive', 'attempt is not active');
    }
    return this.getActorOrThrow(record.projectId).askQuestionAndWait(
      attemptId,
      question,
      signal,
    );
  }

  /**
   * Record a non-blocking owner action request for the active attempt (script
   * `ctx.requestOwnerAction` / MCP `workflow_notify_owner`). Only writes the
   * persisted request; the agent state machine and the caller are unaffected.
   */
  async requestOwnerAction(
    attemptId: string,
    input: { id?: unknown; title?: unknown; message?: unknown; url?: unknown },
  ): Promise<OwnerRequest> {
    const record = this.attempts.get(attemptId);
    if (!record || !record.active) {
      throw new WorkerToolError('attempt_inactive', 'attempt is not active');
    }
    return this.getActorOrThrow(record.projectId).requestOwnerAction(attemptId, input);
  }

  /** Resolve an open owner action request from the active attempt. */
  async resolveOwnerAction(
    attemptId: string,
    requestId: string,
  ): Promise<OwnerRequest | null> {
    const record = this.attempts.get(attemptId);
    if (!record || !record.active) {
      throw new WorkerToolError('attempt_inactive', 'attempt is not active');
    }
    return this.getActorOrThrow(record.projectId).resolveOwnerAction(attemptId, requestId);
  }

  async answerQuestion(
    projectId: string,
    agentId: string,
    questionId: string,
    expectedRevision: number,
    answer: string,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.answerQuestion(agentId, questionId, expectedRevision, answer);
    return actor.getSnapshot();
  }

  async stopAgent(
    projectId: string,
    agentId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.stopAgent(agentId, expectedRevision);
    return actor.getSnapshot();
  }

  async acceptGate(
    projectId: string,
    agentId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.acceptGate(agentId, expectedRevision);
    return actor.getSnapshot();
  }

  async reopenGate(
    projectId: string,
    agentId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.reopenGate(agentId, expectedRevision);
    return actor.getSnapshot();
  }

  async stopGate(
    projectId: string,
    agentId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.stopGate(agentId, expectedRevision);
    return actor.getSnapshot();
  }

  async cancelWaiting(
    projectId: string,
    agentId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.cancelWaitingForWorker(agentId, expectedRevision);
    return actor.getSnapshot();
  }

  async stopLoop(
    projectId: string,
    segment: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.stopLoop(segment, expectedRevision);
    return actor.getSnapshot();
  }

  getAttemptRegistry(): AttemptRegistry {
    return this.attempts;
  }

  // ---------------------------------------------------------------------------
  // Context: instance prompt and accessible paths shared by AI interactions
  // ---------------------------------------------------------------------------

  async getContext(): Promise<ContextView> {
    return buildContextView(this.options.config.context, this.workspaceRoot);
  }

  async updateContext(input: ContextUpdate): Promise<ContextView> {
    this.context.applyUpdate(input);
    await saveWorkspaceContext(this.workspaceRoot, this.options.config.context);
    this.options.emitSse({ type: 'context.changed', at: new Date().toISOString() });
    return this.getContext();
  }

  // ---------------------------------------------------------------------------
  // Assistant defaults: the route new Assistant conversations start with
  // ---------------------------------------------------------------------------

  getAssistantSettings(): AssistantSettings {
    const assistant = this.options.config.assistant;
    return {
      runtime: assistant.runtime,
      model: assistant.model,
      provider: assistant.provider,
      reasoningEffort: assistant.reasoningEffort,
    };
  }

  async updateAssistantSettings(
    input: AssistantSettingsUpdate,
  ): Promise<AssistantSettings> {
    const assistant = this.options.config.assistant;
    const next = {
      runtime: (input.runtime ?? assistant.runtime).trim(),
      model: (input.model ?? assistant.model).trim(),
      provider: (input.provider ?? assistant.provider).trim(),
      reasoningEffort: (input.reasoningEffort ?? assistant.reasoningEffort).trim(),
    };
    if (next.runtime) {
      const runtime = this.options.runtimes.get(next.runtime);
      if (!runtime) {
        throw badRequest(`agent runtime not found: ${next.runtime}`);
      }
      if (runtime.describe().capabilities.conversation !== true) {
        throw badRequest(
          `agent runtime "${next.runtime}" does not support conversations`,
        );
      }
    }
    Object.assign(assistant, next);
    await saveWorkspaceAssistant(this.workspaceRoot, assistant);
    this.options.emitSse({ type: 'assistant.changed', at: new Date().toISOString() });
    return this.getAssistantSettings();
  }

  // ---------------------------------------------------------------------------
  // AI concurrency: the global limit on attempts running at the same time
  // ---------------------------------------------------------------------------

  getAiSettings(): AiSettings {
    return { concurrency: this.options.config.ai.concurrency };
  }

  /**
   * Change the global AI attempt limit. Unlike other config edits this applies
   * to the running coordinator without a restart: raising the limit starts
   * queued attempts immediately, and lowering it lets attempts that already
   * started finish while keeping new ones queued.
   */
  async updateAiSettings(input: AiSettingsUpdate): Promise<AiSettings> {
    const concurrency = input.concurrency;
    if (
      !Number.isInteger(concurrency) ||
      concurrency < 1 ||
      concurrency > MAX_AI_CONCURRENCY
    ) {
      throw badRequest(
        `AI concurrency must be an integer between 1 and ${MAX_AI_CONCURRENCY}`,
      );
    }
    // Persist first so a failed write leaves the running limit untouched.
    await saveWorkspaceAiConcurrency(this.workspaceRoot, concurrency);
    this.options.config.ai.concurrency = concurrency;
    this.scheduler.setConcurrency(concurrency);
    // Updates the local worker listing and wakes work waiting for capacity.
    this.workers.setLocalConcurrency(concurrency);
    return this.getAiSettings();
  }

  /**
   * Read-only workspace workflow limits. `workflow.maxLoopCount` is edited in
   * the workspace `config.yaml` and takes effect after a restart.
   */
  workflowSettings(): WorkflowSettings {
    return {
      maxLoopCount:
        this.options.config.workflow?.maxLoopCount ?? DEFAULT_MAX_LOOP_COUNT,
    };
  }

  async getEnvironment(): Promise<EnvironmentVariables> {
    return { ...this.environment.values() };
  }

  // ---------------------------------------------------------------------------
  // Notifications: workspace-level settings, recent deliveries and test sends
  // ---------------------------------------------------------------------------

  private notificationProjects(): AttentionProjectInput[] {
    const projects: AttentionProjectInput[] = [];
    for (const [projectId, actor] of this.actors) {
      const snapshot = actor.getSnapshot();
      const graph = this.notificationGraph(snapshot);
      projects.push({
        snapshot,
        graph,
        isCoordinatorPending: (agentId) =>
          this.scheduler.hasPendingCoordinator(projectId, agentId),
      });
    }
    return projects;
  }

  private notificationGraph(snapshot: ProjectSnapshot): WorkflowGraphInfo {
    const existing = this.workflowGraph(snapshot);
    if (existing) return existing;
    const agentIds = snapshot.workflow.agents.map((agent) => agent.id);
    return {
      agentIds,
      entryIds: [],
      terminalIds: [],
      preds: new Map(agentIds.map((id) => [id, []])),
      succs: new Map(agentIds.map((id) => [id, []])),
      // Without a usable graph only the agent itself is considered.
      downstream: new Map(agentIds.map((id) => [id, [id]])),
      ancestors: new Map(agentIds.map((id) => [id, [id]])),
      topo: [...agentIds],
    };
  }

  getNotificationSettings(): NotificationSettingsView {
    return this.notifications.getSettingsView();
  }

  async updateNotificationSettings(
    input: NotificationSettingsUpdate,
  ): Promise<NotificationSettingsView> {
    const next = this.notifications.validate(input);
    await saveWorkspaceNotifications(this.workspaceRoot, next);
    this.currentNotifications = next;
    this.currentNotificationProblems = [];
    this.options.config.notifications = next;
    this.notifications.applyConfig();
    this.options.emitSse({ type: 'notifications.changed', at: new Date().toISOString() });
    this.notifications.wake();
    return this.notifications.getSettingsView();
  }

  listNotificationDeliveries(limit = 50): NotificationDeliveryView[] {
    return this.notifications.listDeliveries(limit);
  }

  async sendNotificationTest(channelId: string): Promise<NotificationTestResult> {
    return this.notifications.sendTest(channelId);
  }

  /** Deterministic evaluation entry for tests (not exposed over HTTP). */
  async runNotificationEvaluationNow(): Promise<void> {
    await this.notifications.evaluateNow();
  }

  async updateEnvironment(input: EnvironmentVariables): Promise<EnvironmentVariables> {
    this.environment.replace(input);
    await saveWorkspaceEnvironment(this.workspaceRoot, this.environment.values());
    this.options.emitSse({ type: 'environment.changed', at: new Date().toISOString() });
    return { ...this.environment.values() };
  }

  /**
   * Save agent runtime/profile configuration and swap runtime instances for
   * future attempts. Already-running attempts keep the runtime object they
   * started with.
   */
  async applyAgentSettings(
    agentRuntimes: AppConfig['agentRuntimes'],
    agentProfiles: AppConfig['agentProfiles'],
  ): Promise<void> {
    const replacements: Array<[string, AgentRuntime]> = [];
    if (this.options.createRuntime) {
      for (const [id, cfg] of Object.entries(agentRuntimes)) {
        const runtime = await this.options.createRuntime(cfg.adapter, cfg.options);
        if (!runtime) {
          this.options.log?.('unsupported agent adapter during settings reload', {
            runtime: id,
            adapter: cfg.adapter,
          });
          continue;
        }
        replacements.push([id, runtime]);
      }
    }
    if (this.options.deployment) {
      // Workspace mode: runtime options are a workspace override, profiles are
      // deployment-level data.
      const overrides = diffRuntimeOverrides(
        this.options.deployment.agentRuntimes,
        agentRuntimes,
        this.workspaceRoot,
      );
      await saveWorkspaceRuntimeOverrides(this.workspaceRoot, overrides);
      await saveDeploymentAgentProfiles(this.appDataDir, agentProfiles);
      this.options.deployment.agentProfiles = agentProfiles;
      this.options.workspaceOverrides = overrides;
    } else {
      await saveAgentSettings(
        this.appDataDir,
        agentRuntimes,
        agentProfiles,
      );
    }
    this.options.config.agentRuntimes = agentRuntimes;
    this.options.config.agentProfiles = agentProfiles;
    for (const [id, runtime] of replacements) {
      this.options.runtimes.set(id, runtime);
    }
    for (const id of this.options.runtimes.ids()) {
      if (id === SCRIPT_RUNTIME_ID) continue;
      if (!(id in agentRuntimes)) this.options.runtimes.remove(id);
    }
    this.workers.setLocalRuntimes([...this.options.runtimes.ids()]);
  }

  // ---------------------------------------------------------------------------
  // Triggers
  // ---------------------------------------------------------------------------

  triggerListMeta(): TriggerListMeta {
    return { receives_events: this.receivesEvents() };
  }

  private receivesEvents(): boolean {
    return Boolean(this.options.githubIngressEnabled && this.options.githubWebhookSecret);
  }

  private projectStatusOf(projectId: string): ProjectStatus | null {
    try {
      return this.getProjectSnapshot(projectId).status;
    } catch {
      return null;
    }
  }

  private triggerTargetName(type: 'workflow' | 'blueprint', id: string): Promise<string | null> {
    const read =
      type === 'workflow'
        ? this.workflows.get(id).then((entry) => entry.name)
        : this.blueprints.get(id).then((entry) => entry.name);
    return read.catch(() => null);
  }

  private triggerScheduleSummary(trigger: Trigger): string | null {
    const config = trigger.kind_config.schedule;
    if (!config) return null;
    const compiled = compileSchedule(config);
    if (!compiled.ok) return null;
    return describeSchedule(config, compiled.cron);
  }

  private activityView(row: TriggerActivity): TriggerActivityView {
    return {
      ...row,
      project_status: row.project_id ? this.projectStatusOf(row.project_id) : null,
    };
  }

  private async triggerSummary(trigger: Trigger): Promise<TriggerSummaryView> {
    const last = await this.triggerActivity.last(trigger.id);
    return {
      id: trigger.id,
      name: trigger.name,
      description: trigger.description,
      kind: trigger.kind,
      target: {
        type: trigger.target.type,
        id: trigger.target.id,
        name: await this.triggerTargetName(trigger.target.type, trigger.target.id),
      },
      enabled: trigger.enabled,
      revision: trigger.revision,
      next_fire_at: trigger.next_fire_at,
      timezone: trigger.kind_config.schedule?.timezone ?? null,
      schedule_summary: this.triggerScheduleSummary(trigger),
      receives_events: this.receivesEvents(),
      last_activity: last
        ? {
            id: last.id,
            at: last.at,
            outcome: last.outcome,
            reason: last.reason,
            project_id: last.project_id,
            project_status: last.project_id ? this.projectStatusOf(last.project_id) : null,
            source: last.source,
          }
        : null,
      created_at: trigger.created_at,
      updated_at: trigger.updated_at,
    };
  }

  private async triggerDetail(trigger: Trigger): Promise<TriggerDetailView> {
    return {
      ...(await this.triggerSummary(trigger)),
      kind_config: trigger.kind_config,
      pending_scheduled_at: trigger.pending_scheduled_at,
    };
  }

  private emitTriggerChanged(triggerId: string): void {
    this.options.emitSse({ type: 'trigger.changed', triggerId, at: this.triggerNow() });
  }

  private validateTriggerKindConfig(
    kind: Trigger['kind'],
    kindConfig: TriggerKindConfig,
  ): { next_fire_at?: string | null; cron?: string } {
    const definition = this.triggerKinds.get(kind);
    if (!definition) throw preconditionFailed(`unknown trigger kind: ${kind}`);
    const rawConfig = kind === 'schedule' ? kindConfig.schedule : kindConfig.github;
    const parsed = definition.configSchema.safeParse(rawConfig);
    if (!parsed.success) {
      throw badRequest('trigger validation failed', { errors: parsed.error.issues });
    }
    const validation = definition.validate(parsed.data as never, { now: this.triggerNow() });
    if (!validation.ok) {
      const first = validation.errors?.[0];
      throw preconditionFailed(first?.message ?? 'trigger configuration is invalid', {
        field: `kind_config.${first?.field ?? kind}`,
        reason: first?.reason ?? 'invalid_config',
      });
    }
    return {
      ...(validation.next_fire_at !== undefined ? { next_fire_at: validation.next_fire_at } : {}),
      ...(validation.cron !== undefined ? { cron: validation.cron } : {}),
    };
  }

  private async assertTriggerTarget(target: Trigger['target']): Promise<void> {
    const exists =
      (await this.triggerTargetName(target.type, target.id)) !== null;
    if (!exists) {
      throw preconditionFailed('The saved target no longer exists. Pick another.', {
        field: 'target.id',
        reason: 'target_missing',
      });
    }
  }

  private assertKindConfigMatchesKind(kind: Trigger['kind'], kindConfig: TriggerKindConfig): void {
    const hasSchedule = kindConfig.schedule !== undefined;
    const hasGithub = kindConfig.github !== undefined;
    const matches = kind === 'schedule' ? hasSchedule && !hasGithub : hasGithub && !hasSchedule;
    if (!matches) {
      throw preconditionFailed('kind_config must contain exactly the selected trigger kind', {
        field: 'kind_config',
        reason: 'kind_mismatch',
      });
    }
  }

  async listTriggers(): Promise<TriggerSummaryView[]> {
    const triggers = await this.triggers.list();
    const out: TriggerSummaryView[] = [];
    for (const trigger of triggers) out.push(await this.triggerSummary(trigger));
    return out;
  }

  async getTrigger(id: string): Promise<TriggerDetailView> {
    return this.triggerDetail(await this.triggers.get(id));
  }

  async createTrigger(input: unknown): Promise<TriggerDetailView> {
    const parsed = triggerCreateSchema.parse(input) as TriggerCreateInput;
    this.assertKindConfigMatchesKind(parsed.kind, parsed.kind_config);
    const validation = this.validateTriggerKindConfig(parsed.kind, parsed.kind_config);
    await this.assertTriggerTarget(parsed.target);
    let trigger = await this.triggers.create({
      name: parsed.name,
      description: parsed.description,
      kind: parsed.kind,
      kind_config: parsed.kind_config,
      target: parsed.target,
      enabled: parsed.enabled,
    });
    if (trigger.kind === 'schedule' && trigger.enabled) {
      trigger = await this.triggers.setRuntimeState(trigger.id, {
        next_fire_at: validation.next_fire_at ?? null,
      });
    }
    this.emitTriggerChanged(trigger.id);
    this.triggerScheduler.wake();
    return this.triggerDetail(trigger);
  }

  async updateTrigger(
    id: string,
    input: unknown,
    expectedRevision: number,
  ): Promise<TriggerDetailView> {
    const parsed = triggerUpdateSchema.parse(input) as TriggerUpdateInput;
    this.assertKindConfigMatchesKind(parsed.kind, parsed.kind_config);
    const validation = this.validateTriggerKindConfig(parsed.kind, parsed.kind_config);
    await this.assertTriggerTarget(parsed.target);
    const updated = await this.triggers.update(
      id,
      {
        name: parsed.name,
        description: parsed.description,
        kind: parsed.kind,
        kind_config: parsed.kind_config,
        target: parsed.target,
      },
      expectedRevision,
    );
    const nextFireAt =
      updated.kind === 'schedule' && updated.enabled
        ? validation.next_fire_at ?? null
        : null;
    const trigger = await this.triggers.setRuntimeState(id, {
      next_fire_at: nextFireAt,
      pending_scheduled_at: null,
    });
    this.emitTriggerChanged(id);
    this.triggerScheduler.wake();
    return this.triggerDetail(trigger);
  }

  async deleteTrigger(id: string, expectedRevision: number): Promise<void> {
    await this.triggers.remove(id, expectedRevision);
    await this.triggerActivity.deleteTrigger(id);
    this.emitTriggerChanged(id);
  }

  async setTriggerEnabled(
    id: string,
    enabled: boolean,
    expectedRevision: number,
  ): Promise<TriggerDetailView> {
    const current = await this.triggers.get(id);
    if (current.revision !== expectedRevision) {
      throw new AppError(
        'revision_conflict',
        'trigger revision mismatch',
        { expected: expectedRevision, actual: current.revision },
        412,
      );
    }
    // Validate (and compute the next run) *before* writing, so a rejected
    // resume leaves `enabled` and `revision` untouched.
    let next: string | null = null;
    if (enabled && current.kind === 'schedule') {
      const config = current.kind_config.schedule;
      if (config) {
        const compiled = compileSchedule(config);
        if (!compiled.ok) {
          throw preconditionFailed(compiled.message, {
            field: `kind_config.${compiled.field}`,
            reason: compiled.reason,
          });
        }
        next = nextFireAt(compiled.cron, config.timezone, this.triggerNow());
        if (next === null) {
          throw preconditionFailed('This expression never runs.', {
            field: 'kind_config.schedule.cron',
            reason: 'never_runs',
          });
        }
      }
    }
    // `setEnabled(false)` already clears `next_fire_at` / `pending_scheduled_at`.
    let trigger = await this.triggers.setEnabled(id, enabled, expectedRevision);
    if (enabled && next !== null) {
      trigger = await this.triggers.setRuntimeState(id, { next_fire_at: next });
    }
    this.emitTriggerChanged(id);
    this.triggerScheduler.wake();
    return this.triggerDetail(trigger);
  }

  async runTriggerNow(
    id: string,
    expectedRevision: number,
  ): Promise<{ project_id: string; activity: TriggerActivityView }> {
    const trigger = await this.triggers.get(id);
    if (trigger.revision !== expectedRevision) {
      throw new AppError('revision_conflict', 'trigger revision mismatch', {
        expected: expectedRevision,
        actual: trigger.revision,
      }, 412);
    }
    const at = this.triggerNow();
    const dedupeKey = `manual:${at}:${Math.random().toString(36).slice(2, 8)}`;
    const result = await this.triggerRunner.run({
      trigger,
      source: 'manual',
      dedupeKey,
      at,
      reasonPrefix: 'Manual run · ',
      skipOverlap: true,
      skipRateLimit: true,
    });
    if (result.outcome === 'failed' || !result.projectId || !result.activity) {
      throw preconditionFailed(result.reason ?? 'Could not start a run.', {
        activity_id: result.activity?.id ?? null,
      });
    }
    this.emitTriggerChanged(id);
    this.options.emitSse({ type: 'project.changed', projectId: result.projectId, at });
    return { project_id: result.projectId, activity: this.activityView(result.activity) };
  }

  async listTriggerActivity(
    id: string,
    options: {
      limit?: number;
      offset?: number;
      view?: TriggerActivityViewFilter;
      order?: TriggerActivityOrder;
    } = {},
  ): Promise<TriggerActivityPage> {
    await this.triggers.get(id);
    const view = triggerActivityViewSchema.parse(options.view ?? 'all');
    const order = triggerActivityOrderSchema.parse(options.order ?? 'desc');
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50), 1), 500);
    const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
    const rows = (await this.triggerActivity.list(id)).filter((row) => {
      if (view === 'created') return row.outcome === 'created';
      if (view === 'not_run') return row.project_id === null;
      return true;
    });
    const ordered = order === 'desc' ? [...rows].reverse() : rows;
    const total = ordered.length;
    const slice = ordered.slice(offset, offset + limit);
    return {
      activity: slice.map((row) => this.activityView(row)),
      total,
      limit,
      offset,
      has_more: offset + slice.length < total,
    };
  }

  async previewSchedule(input: { schedule: ScheduleTriggerConfig }): Promise<TriggerPreviewResponse> {
    const schedule = input.schedule;
    const compiled = compileSchedule(schedule);
    if (!compiled.ok) {
      throw preconditionFailed(compiled.message, {
        field: `kind_config.${compiled.field}`,
        reason: compiled.reason,
      });
    }
    const summary = describeSchedule(schedule, compiled.cron);
    const next = nextFireAt(compiled.cron, schedule.timezone, this.triggerNow());
    return {
      next_fire_at: next,
      never_runs: next === null,
      schedule_cron: compiled.cron,
      summary,
    };
  }

  async ingestGithubDelivery(input: GitHubDeliveryInput): Promise<GitHubIngressResult> {
    return this.githubIngress.handle(input);
  }

  /** Deterministic GitHub evaluation: dedupe → paused → event/action → filters → runner. */
  private async evaluateGithubDelivery(input: {
    deliveryId: string;
    event: string;
    action: string | null;
    repository: string;
    summary: GithubEventSummary;
    receivedAt: string;
  }): Promise<{ evaluated: number; results: TriggerRunResult[] }> {
    const triggers = (await this.triggers.list()).filter(
      (trigger) =>
        trigger.kind === 'github' && trigger.kind_config.github?.repository === input.repository,
    );
    if (triggers.length === 0) return { evaluated: 0, results: [] };
    const results: TriggerRunResult[] = [];
    for (const trigger of triggers) {
      const config = trigger.kind_config.github!;
      const record = async (
        outcome: TriggerActivityOutcome,
        reason: string,
      ): Promise<void> => {
        await this.triggerActivity.append({
          trigger_id: trigger.id,
          outcome,
          reason,
          source: 'github',
          dedupe_key: input.deliveryId,
          delivery_id: input.deliveryId,
          at: input.receivedAt,
        });
        results.push({ outcome, reason, projectId: null, activity: null });
      };
      // a. dedupe (the ingress owns the claim for GitHub deliveries)
      const claimed = await this.triggerActivity.claim(trigger.id, input.deliveryId);
      if (!claimed) {
        await record('duplicate', `Delivery ${input.deliveryId} was already processed.`);
        this.emitTriggerChanged(trigger.id);
        continue;
      }
      // b. disabled
      if (!trigger.enabled) {
        await record('paused', 'Trigger is paused.');
        this.emitTriggerChanged(trigger.id);
        continue;
      }
      // c. event / action
      if (config.event !== input.event) {
        await record(
          'filtered',
          `Event "${input.event}" did not match "${githubEventLabel(config.event)}".`,
        );
        this.emitTriggerChanged(trigger.id);
        continue;
      }
      if (config.action !== null && input.action !== config.action) {
        await record(
          'filtered',
          `Action "${input.action ?? ''}" did not match "${config.action}".`,
        );
        this.emitTriggerChanged(trigger.id);
        continue;
      }
      // d. filters (AND)
      const filterResult = evaluateGitHubFilters(config.filters, input.summary);
      if (!filterResult.matched && filterResult.failed) {
        const filter = config.filters[filterResult.failed.index];
        await record(
          'filtered',
          `Filter "${filter ? describeFilter(filter) : filterResult.failed.field}" did not match.`,
        );
        this.emitTriggerChanged(trigger.id);
        continue;
      }
      // e. shared runner path
      const result = await this.triggerRunner.run({
        trigger,
        source: 'github',
        dedupeKey: input.deliveryId,
        at: input.receivedAt,
        github: input.summary,
        skipClaim: true,
      });
      results.push(result);
      this.emitTriggerChanged(trigger.id);
      if (result.projectId) {
        this.options.emitSse({
          type: 'project.changed',
          projectId: result.projectId,
          at: this.triggerNow(),
        });
      }
    }
    return { evaluated: triggers.length, results };
  }

  /** Attribute an unverified delivery to matching triggers without storing its content. */
  private async attributeRejectedDelivery(
    deliveryId: string,
    repository: string,
    reason: string,
  ): Promise<void> {
    const triggers = (await this.triggers.list()).filter(
      (trigger) =>
        trigger.kind === 'github' && trigger.kind_config.github?.repository === repository,
    );
    for (const trigger of triggers) {
      await this.triggerActivity.append({
        trigger_id: trigger.id,
        outcome: 'failed',
        reason,
        source: 'github',
        dedupe_key: null,
        delivery_id: deliveryId,
        at: this.triggerNow(),
      });
      this.emitTriggerChanged(trigger.id);
    }
  }

  getConfig(): AppConfig {
    return this.options.config;
  }

  /** Deployment-level base config, when this instance runs in workspace mode. */
  getDeploymentConfig(): DeploymentConfig | undefined {
    return this.options.deployment;
  }

  /** Workspace overrides applied on top of the deployment runtime registry. */
  getWorkspaceRuntimeOverrides(): Record<string, WorkspaceRuntimeOverride> | undefined {
    return this.options.workspaceOverrides;
  }

  workspaceIdentity(): { id: string; root: string } {
    return { id: this.workspaceId, root: this.workspaceRoot };
  }

  systemInfo(): {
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
    currentWorkspace?: { id: string; name: string; dir: string };
    workspaces?: number;
    workspaceBoundary?: { denied: number };
  } {
    const config = this.options.config;
    const info = this.options.workspaceInfo?.();
    return {
      version: '0.6.0',
      appDataDir: this.appDataDir,
      configFile: path.join(this.workspaceRoot, 'config.yaml'),
      workflowsDir: config.paths.workflows ?? path.join(this.workspaceRoot, 'workflows'),
      agentsDir: config.paths.agents ?? path.join(this.workspaceRoot, 'agents'),
      blueprintsDir: config.paths.blueprints ?? path.join(this.workspaceRoot, 'blueprints'),
      skillsDir: config.paths.skills ?? path.join(this.workspaceRoot, 'skills'),
      mcpServersDir:
        config.paths.mcpServers ?? path.join(this.workspaceRoot, 'mcp-servers'),
      projectsDir: this.projectRoot,
      aiConcurrency: config.ai.concurrency,
      server: { host: config.server.host, port: config.server.port },
      ...(info
        ? {
            currentWorkspace: info.workspace,
            workspaces: info.workspaces,
            workspaceBoundary: { denied: info.boundaryDenied },
          }
        : {}),
    };
  }
}
