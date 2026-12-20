import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AiSpec,
  AppConfig,
  Blueprint,
  BlueprintSummary,
  Comment,
  CreateProjectInput,
  InitialInputDocument,
  InboxItem,
  NodeState,
  ProjectEvent,
  ProjectMeta,
  ProjectSource,
  ProjectStatus,
  ReopenImpact,
  ReworkImpact,
  SseEvent,
  NodeSummary,
  NodeDefinition,
  Skill,
  SkillSummary,
  ValidationIssue,
  ValidationResult,
  ProjectWorkflow,
  WorkflowDefinition,
  WorkflowDetail,
  WorkflowLibraryEntry,
} from '@brook/contracts';
import {
  blueprintSchema,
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
import { NodeLibrary } from './node-library.js';
import { BlueprintLibrary } from './blueprint-library.js';
import { SkillLibrary } from './skill-library.js';
import {
  analyzeGraph,
  resolveWorkflowEntry,
} from './workflow.js';
import { saveAgentSettings } from './config.js';
import { projectWorkflowFromWorkflow } from './workflow.js';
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
import { ScriptRuntime, SCRIPT_RUNTIME_ID } from './script-runtime.js';
import { TransferRuntime, TRANSFER_RUNTIME_ID } from './transfer.js';

export interface ProductServiceOptions {
  appDataDir: string;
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
  log?: (message: string, details?: Record<string, unknown>) => void;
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
  owner: ProjectMeta['owner'];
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
  nodeCount: number;
  nodeIds: string[];
  initialInputCount: number;
  usedByBlueprints: number;
  validation: ValidationResult;
}

export interface ResolvedBlueprintSegmentView {
  key: string;
  name: string;
  workflow: WorkflowLibraryEntry;
  nodes: NodeDefinition[];
}

export interface BlueprintDetail {
  blueprint: Blueprint;
  segments: ResolvedBlueprintSegmentView[];
  validation: ValidationResult;
}

function initialState(nodeId: string, now: string): NodeState {
  return {
    schema: 'node-state/v1',
    node_id: nodeId,
    status: 'not_run',
    round: 0,
    phase: null,
    revision: 0,
    waiting_reason: null,
    round_pending: false,
    failure_reason: null,
    ai: { attempt: 0, completed_round: 0, active_attempt_id: null },
    last_decision: null,
    updated_at: now,
  };
}

function ownerDisplayName(): string {
  return process.env.USER || process.env.LOGNAME || 'owner';
}

export class ProductService {
  readonly skills: SkillLibrary;
  readonly workflows: WorkflowLibrary;
  readonly nodes: NodeLibrary;
  readonly blueprints: BlueprintLibrary;
  readonly workerPresets: WorkerPresetLibrary;
  readonly attempts = new AttemptRegistry();
  readonly workers: WorkerManager;
  readonly scheduler: AttemptScheduler;
  private readonly actors = new Map<string, ProjectActor>();
  private readonly projectErrors = new Map<string, string>();
  private registry: ProjectRegistryFile = { schema: 'projects-registry/v1', projects: [] };
  private readonly appDataDir: string;
  private readonly projectRoot: string;
  private readonly registryFile: string;
  private skillIdsCache = new Set<string>();

  constructor(private readonly options: ProductServiceOptions) {
    this.appDataDir = options.appDataDir;
    this.projectRoot = options.config.paths.projects ?? path.join(options.appDataDir, 'projects');
    this.registryFile = path.join(options.appDataDir, 'projects.json');
    this.skills = new SkillLibrary({
      dir: options.config.paths.skills ?? path.join(options.appDataDir, 'skills'),
    });
    this.nodes = new NodeLibrary({
      dir: options.config.paths.nodes ?? path.join(options.appDataDir, 'nodes'),
      runtimeIds: () => Object.keys(options.config.agentRuntimes),
      profileIds: () => Object.keys(options.config.agentProfiles),
      skillIds: () => [...this.skillIdsCache],
    });
    this.workflows = new WorkflowLibrary({
      dir: options.config.paths.workflows ?? path.join(options.appDataDir, 'workflows'),
    });
    this.blueprints = new BlueprintLibrary({
      dir: options.config.paths.blueprints ?? path.join(options.appDataDir, 'blueprints'),
    });
    this.workerPresets = new WorkerPresetLibrary(
      path.join(options.appDataDir, 'worker-presets.json'),
    );
    // Script workers use an internal runtime; they are configured on nodes and
    // nodes, not as an entry in agentRuntimes.
    if (!this.options.runtimes.get(SCRIPT_RUNTIME_ID)) {
      this.options.runtimes.register(SCRIPT_RUNTIME_ID, new ScriptRuntime());
    }
    if (!this.options.runtimes.get(TRANSFER_RUNTIME_ID)) {
      this.options.runtimes.register(TRANSFER_RUNTIME_ID, new TransferRuntime());
    }
    this.workers = new WorkerManager({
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
  }

  async initialize(options: { deferScheduling?: boolean } = {}): Promise<void> {
    await this.skills.init();
    await this.refreshSkillIds();
    await this.nodes.init();
    await this.workflows.init();
    await this.blueprints.init();
    await this.workerPresets.init();
    await ensureDir(this.projectRoot);
    await ensureDir(path.join(this.appDataDir, 'locks'));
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
    if (!options.deferScheduling) this.scheduler.resume();
  }

  startScheduling(): void {
    this.scheduler.resume();
  }

  async shutdown(): Promise<void> {
    await this.scheduler.stop();
    await this.workers.shutdown();
  }

  private async refreshSkillIds(): Promise<void> {
    const skills = await this.skills.list();
    this.skillIdsCache = new Set(skills.map((skill) => skill.id));
  }

  private workflowValidationOptions() {
    return {
      runtimeIds: Object.keys(this.options.config.agentRuntimes),
      profileIds: Object.keys(this.options.config.agentProfiles),
      skillIds: [...this.skillIdsCache],
    };
  }

  private async loadNodeMap(ids: string[]): Promise<Map<string, NodeDefinition>> {
    const map = new Map<string, NodeDefinition>();
    for (const id of new Set(ids)) {
      try {
        map.set(id, await this.nodes.get(id));
      } catch {
        // resolveWorkflowEntry reports the missing reference by id.
      }
    }
    return map;
  }

  private async resolveWorkflowModel(entry: WorkflowLibraryEntry): Promise<{
    workflow?: WorkflowDefinition;
    nodes: NodeDefinition[];
    result: ValidationResult;
  }> {
    const nodeMap = await this.loadNodeMap(entry.nodes);
    const outcome = resolveWorkflowEntry(entry, nodeMap, this.workflowValidationOptions());
    return {
      workflow: outcome.workflow,
      nodes: entry.nodes
        .map((id) => nodeMap.get(id))
        .filter((node): node is NodeDefinition => Boolean(node)),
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
            `segment "${segment.name}" references missing workflow "${segment.workflow_id}"`,
          ),
        );
        continue;
      }
      const resolution = await this.resolveWorkflowModel(entry);
      segments.push({
        key: segment.key,
        name: segment.name,
        workflow: entry,
        nodes: resolution.nodes,
      });
      if (!resolution.workflow || !resolution.result.valid) {
        errors.push(
          this.validationError(
            'workflow_invalid',
            `segment "${segment.name}" workflow "${segment.workflow_id}" is invalid`,
          ),
        );
        for (const issue of resolution.result.errors.slice(0, 20)) {
          errors.push({
            ...issue,
            message: `segment "${segment.name}": ${issue.message}`,
          });
        }
        continue;
      }
      resolvedSegments.push({
        key: segment.key,
        name: segment.name,
        workflow: resolution.workflow,
      });
    }
    if (errors.length > 0) {
      return {
        compilation: {
          result: { valid: false, errors, warnings: [] },
          initialInputs: [],
          source: {
            blueprint: { id: input.id, name: input.name },
            segments: input.segments.map((segment) => ({
              key: segment.key,
              name: segment.name,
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
    const nodes = await this.nodes.list();
    const users = nodes.filter((node) => node.ai?.skills?.includes(id));
    if (users.length > 0) {
      throw preconditionFailed(`skill "${id}" is used by nodes`, {
        nodes: users.map((node) => ({ id: node.id, name: node.name })),
      });
    }
  }

  private async assertNodeUnused(id: string): Promise<void> {
    const workflows = await this.workflows.list();
    const users = workflows.filter((workflow) => workflow.nodes.includes(id));
    if (users.length > 0) {
      throw preconditionFailed(`node "${id}" is used by workflows`, {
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
              name: workflowId,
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
    // on the node itself. A runtime id wins over a same-named legacy profile.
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
          this.options.log?.('failed to wake worker-waiting nodes', {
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
      resolveEnvironment: () => this.options.config.env,
      emitSse: this.options.emitSse,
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
        nodeCount: workflow.nodes.length,
        nodeIds: workflow.nodes,
        initialInputCount: workflow.initial_inputs.length,
        usedByBlueprints: blueprints.filter((blueprint) =>
          blueprint.segments.some((segment) => segment.workflow_id === workflow.id),
        ).length,
        validation: resolution.result,
      });
    }
    return out;
  }

  async getWorkflow(id: string): Promise<WorkflowDetail> {
    const workflow = await this.workflows.get(id);
    const resolution = await this.resolveWorkflowModel(workflow);
    if (!resolution.result.valid) {
      throw preconditionFailed(`workflow "${id}" is invalid`, {
        errors: resolution.result.errors,
      });
    }
    return { workflow, nodes: resolution.nodes };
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
        segmentCount: blueprint.segments.length,
        workflowCount: new Set(blueprint.segments.map((segment) => segment.workflow_id)).size,
        validation: compilation.result,
      });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Nodes
  // ---------------------------------------------------------------------------

  async listNodes(): Promise<NodeSummary[]> {
    const nodes = await this.nodes.list();
    const workflows = await this.workflows.list();
    return nodes.map((node) => {
      const usedByWorkflows = workflows.filter((workflow) => workflow.nodes.includes(node.id)).length;
      return { ...node, usedByWorkflows };
    });
  }

  async getNode(id: string): Promise<NodeDefinition> {
    return this.nodes.get(id);
  }

  validateNode(input: unknown): ValidationResult {
    return this.nodes.validate(input);
  }

  async createNode(input: unknown): Promise<NodeDefinition> {
    const node = await this.nodes.create(input);
    this.options.emitSse({ type: 'node.changed', at: new Date().toISOString() });
    return node;
  }

  async updateNode(
    id: string,
    input: unknown,
    expectedRevision?: number,
  ): Promise<NodeDefinition> {
    const node = await this.nodes.update(id, input, expectedRevision);
    this.options.emitSse({ type: 'node.changed', at: new Date().toISOString() });
    return node;
  }

  async duplicateNode(id: string, newId?: string, name?: string): Promise<NodeDefinition> {
    const node = await this.nodes.duplicate(id, newId, name);
    this.options.emitSse({ type: 'node.changed', at: new Date().toISOString() });
    return node;
  }

  async deleteNode(id: string, expectedRevision?: number): Promise<void> {
    await this.assertNodeUnused(id);
    await this.nodes.delete(id, expectedRevision);
    this.options.emitSse({ type: 'node.changed', at: new Date().toISOString() });
  }

  // ---------------------------------------------------------------------------
  // Skills
  // ---------------------------------------------------------------------------

  async listSkills(): Promise<SkillSummary[]> {
    const skills = await this.skills.list();
    const nodes = await this.nodes.list();
    return skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      revision: skill.revision,
      ...(skill.description ? { description: skill.description } : {}),
      instructionsBytes: Buffer.byteLength(skill.instructions, 'utf8'),
      usedByNodes: nodes.filter((node) => node.ai?.skills?.includes(skill.id)).length,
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

  // ---------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------

  async createProject(input: CreateProjectInput): Promise<ProjectSnapshot> {
    const name = input.name.trim();
    if (!name) throw new AppError('bad_request', 'project name must not be empty', undefined, 400);
    let workflow: ProjectWorkflow;
    let initialInputs: InitialInputDocument[];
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
      initialInputs = compiled.initialInputs;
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
      initialInputs = entry.initial_inputs;
      source = sourceFromWorkflow(resolution.workflow);
    }

    const skillIds = [
      ...new Set(
        workflow.nodes.flatMap((node) => node.ai?.skills ?? []),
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

    const now = new Date().toISOString();
    const projectId = randomId('prj');
    const dir = path.join(this.projectRoot, projectId);
    const stringInputs = initialInputs
      .filter((input) => input.type === 'string' && input.name && input.path)
      .map((input) => ({ name: input.name as string, path: input.path as string }));
    const initialInputMeta = initialInputs
      .filter((input) => input.path)
      .map((input) => ({
        type: input.type,
        path: input.path as string,
        ...(input.type === 'string' && input.name ? { name: input.name } : {}),
        ...(input.description ? { description: input.description } : {}),
      }));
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
      string_inputs: stringInputs,
      initial_inputs: initialInputMeta,
      skill_snapshots: skillSnapshots.map(({ raw: _raw, ...snapshot }) => snapshot),
    };
    const progressDir = path.join(dir, 'progress');
    const workspaceDir = path.join(dir, 'workspace');
    await ensureDir(path.join(workspaceDir, 'records'));
    for (const input of initialInputs) {
      const targetPath = input.path;
      if (!targetPath) continue;
      const content =
        input.type === 'string'
          ? `${JSON.stringify({ [input.name as string]: input.value ?? '' }, null, 2)}\n`
          : input.encoding === 'base64'
            ? Buffer.from(input.content, 'base64')
            : input.content;
      const target = await safeResolve(workspaceDir, targetPath);
      await atomicWrite(target, content);
    }
    await ensureDir(path.join(progressDir, 'nodes'));
    await ensureDir(path.join(progressDir, 'comments'));
    await ensureDir(path.join(progressDir, 'change-requests'));
    await ensureDir(path.join(progressDir, 'questions'));
    await ensureDir(path.join(progressDir, 'inbox'));
    await ensureDir(path.join(progressDir, 'runtime', 'journal'));
    await ensureDir(path.join(progressDir, 'runtime', 'attempts'));
    await ensureDir(path.join(progressDir, 'skills'));
    for (const snapshot of skillSnapshots) {
      await atomicWrite(path.join(dir, snapshot.path), snapshot.raw);
    }
    await atomicWrite(path.join(progressDir, 'workflow.yaml'), workflowRaw);
    await atomicWrite(path.join(progressDir, 'project.yaml'), toYaml(meta));
    const nodes = new Map<string, NodeState>();
    for (const def of workflow.nodes) {
      const state = initialState(def.id, now);
      nodes.set(def.id, state);
      await atomicWrite(
        path.join(progressDir, 'nodes', def.id, 'node.yaml'),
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
        initialInputs: initialInputs
          .filter((input) => input.path)
          .map((input) => input.path as string),
        initialStringInputs: initialInputs
          .filter((input) => input.type === 'string' && input.name)
          .map((input) => input.name as string),
      },
    };
    await appendLinesFsync(
      path.join(progressDir, 'events.jsonl'),
      [JSON.stringify(createdEvent)],
    );
    const inbox = buildInbox(meta, workflow, nodes, now);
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
      const nodes: ProjectNodeSummary[] = snapshot.workflow.nodes.map((def) => {
        const node = snapshot.nodes[def.id];
        return {
          id: def.id,
          title: def.title,
          status: node?.status ?? 'not_run',
          round: node?.round ?? 0,
          phase: node?.phase ?? null,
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
        revision: snapshot.project.revision,
        corrupt: snapshot.corrupt,
        nodes,
        runningNodes: nodes.filter((n) => n.status === 'running'),
        failedNodes: nodes.filter((n) => n.status === 'failed'),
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
    return new ProjectFiles(actor.getWorkspaceDir(), () => actor.getSnapshot());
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
        inboxKindOrder[a.kind] - inboxKindOrder[b.kind] || a.nodeTitle.localeCompare(b.nodeTitle),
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

  private async preflightProfilesForNodes(
    snapshot: ProjectSnapshot,
    nodeIds: string[],
  ): Promise<void> {
    const agents = new Map<string, AiSpec>();
    for (const nodeId of nodeIds) {
      const def = snapshot.workflow.nodes.find((n) => n.id === nodeId);
      if (!def?.ai) continue;
      agents.set(JSON.stringify(def.ai), def.ai);
    }
    for (const ai of agents.values()) {
      await this.checkAgentHealth(ai);
    }
  }

  private workflowGraph(snapshot: ProjectSnapshot) {
    return analyzeGraph(
      snapshot.workflow.nodes.map((n) => n.id),
      snapshot.workflow.edges,
    );
  }

  private async preflightAction(
    projectId: string,
    action: 'start' | 'retry' | 'request-changes' | 'reopen',
    nodeId?: string,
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
    } else if (action === 'retry' && nodeId) {
      ids.add(nodeId);
    } else if (action === 'request-changes' && nodeId) {
      ids.add(nodeId);
      const def = snapshot.workflow.nodes.find((n) => n.id === nodeId);
      const target = def ? snapshot.workflow.rework[nodeId] : undefined;
      if (target) {
        for (const id of graph.downstream.get(target) ?? [target]) {
          if (id === nodeId) continue;
          if (snapshot.nodes[id]?.status === 'passed') ids.add(id);
        }
      }
    } else if (action === 'reopen' && nodeId) {
      for (const id of graph.downstream.get(nodeId) ?? [nodeId]) {
        if (snapshot.nodes[id]?.status === 'passed') ids.add(id);
      }
    }
    await this.preflightProfilesForNodes(snapshot, [...ids]);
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

  async submitNode(
    projectId: string,
    nodeId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.submit(nodeId, expectedRevision);
    return actor.getSnapshot();
  }

  async approveNode(
    projectId: string,
    nodeId: string,
    expectedRevision: number,
    comment?: string,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.approve(nodeId, expectedRevision, comment);
    return actor.getSnapshot();
  }

  async requestChanges(
    projectId: string,
    nodeId: string,
    expectedRevision: number,
    comment: string,
  ): Promise<ProjectSnapshot> {
    await this.preflightAction(projectId, 'request-changes', nodeId);
    const actor = this.getActorOrThrow(projectId);
    await actor.requestChanges(nodeId, expectedRevision, comment);
    return actor.getSnapshot();
  }

  async rejectNode(
    projectId: string,
    nodeId: string,
    expectedRevision: number,
    comment?: string,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.reject(nodeId, expectedRevision, comment);
    return actor.getSnapshot();
  }

  async retryNode(
    projectId: string,
    nodeId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    await this.preflightAction(projectId, 'retry', nodeId);
    const actor = this.getActorOrThrow(projectId);
    await actor.retry(nodeId, expectedRevision);
    return actor.getSnapshot();
  }

  async reopenImpact(projectId: string, nodeId: string): Promise<ReopenImpact> {
    return this.getActorOrThrow(projectId).reopenImpact(nodeId);
  }

  async reworkImpact(projectId: string, nodeId: string): Promise<ReworkImpact> {
    return this.getActorOrThrow(projectId).reworkImpact(nodeId);
  }

  async reworkNode(
    projectId: string,
    originNodeId: string,
    expectedRevision: number,
    targetNodeId: string,
    impactToken: string,
    comment?: string,
  ): Promise<ProjectSnapshot> {
    const snapshot = this.getProjectSnapshot(projectId);
    if (!snapshot.corrupt) {
      const graph = this.workflowGraph(snapshot);
      if (graph) {
        const ids = new Set<string>();
        for (const id of graph.downstream.get(targetNodeId) ?? [targetNodeId]) {
          const node = snapshot.nodes[id];
          if (node && node.status !== 'not_run') ids.add(id);
        }
        await this.preflightProfilesForNodes(snapshot, [...ids]);
      }
    }
    const actor = this.getActorOrThrow(projectId);
    await actor.rework(originNodeId, targetNodeId, expectedRevision, impactToken, comment);
    return actor.getSnapshot();
  }

  async reopenNode(
    projectId: string,
    nodeId: string,
    expectedRevision: number,
    impactToken: string,
  ): Promise<ProjectSnapshot> {
    await this.preflightAction(projectId, 'reopen', nodeId);
    const actor = this.getActorOrThrow(projectId);
    await actor.reopen(nodeId, expectedRevision, impactToken);
    return actor.getSnapshot();
  }

  async addComment(projectId: string, nodeId: string, body: string): Promise<Comment> {
    return this.getActorOrThrow(projectId).addComment(nodeId, body);
  }

  async setCommentStatus(
    projectId: string,
    nodeId: string,
    commentId: string,
    status: 'open' | 'resolved',
  ): Promise<Comment> {
    return this.getActorOrThrow(projectId).setCommentStatus(nodeId, commentId, status);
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

  async answerQuestion(
    projectId: string,
    nodeId: string,
    questionId: string,
    expectedRevision: number,
    answer: string,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.answerQuestion(nodeId, questionId, expectedRevision, answer);
    return actor.getSnapshot();
  }

  async stopAgent(
    projectId: string,
    nodeId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.stopAgent(nodeId, expectedRevision);
    return actor.getSnapshot();
  }

  async cancelWaiting(
    projectId: string,
    nodeId: string,
    expectedRevision: number,
  ): Promise<ProjectSnapshot> {
    const actor = this.getActorOrThrow(projectId);
    await actor.cancelWaitingForWorker(nodeId, expectedRevision);
    return actor.getSnapshot();
  }

  async notifyWorkspaceChanged(projectId: string): Promise<void> {
    const actor = this.actors.get(projectId);
    if (!actor) return;
    await actor.onWorkspaceChanged();
  }

  getAttemptRegistry(): AttemptRegistry {
    return this.attempts;
  }

  /**
   * Save agent runtime/profile configuration and swap runtime instances for
   * future attempts. Already-running attempts keep the runtime object they
   * started with.
   */
  async applyAgentSettings(
    agentRuntimes: AppConfig['agentRuntimes'],
    agentProfiles: AppConfig['agentProfiles'],
    env?: AppConfig['env'],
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
    await saveAgentSettings(this.appDataDir, agentRuntimes, agentProfiles, env);
    this.options.config.agentRuntimes = agentRuntimes;
    this.options.config.agentProfiles = agentProfiles;
    if (env !== undefined) this.options.config.env = structuredClone(env);
    for (const [id, runtime] of replacements) {
      this.options.runtimes.set(id, runtime);
    }
    for (const id of this.options.runtimes.ids()) {
      if (id === SCRIPT_RUNTIME_ID) continue;
      if (!(id in agentRuntimes)) this.options.runtimes.remove(id);
    }
    this.workers.setLocalRuntimes([...this.options.runtimes.ids()]);
  }

  getConfig(): AppConfig {
    return this.options.config;
  }

  systemInfo(): {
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
  } {
    const config = this.options.config;
    return {
      version: '0.6.0',
      appDataDir: this.appDataDir,
      configFile: path.join(this.appDataDir, 'config.yaml'),
      workflowsDir: config.paths.workflows ?? path.join(this.appDataDir, 'workflows'),
      nodesDir: config.paths.nodes ?? path.join(this.appDataDir, 'nodes'),
      blueprintsDir: config.paths.blueprints ?? path.join(this.appDataDir, 'blueprints'),
      skillsDir: config.paths.skills ?? path.join(this.appDataDir, 'skills'),
      projectsDir: this.projectRoot,
      aiConcurrency: config.ai.concurrency,
      server: { host: config.server.host, port: config.server.port },
    };
  }
}
