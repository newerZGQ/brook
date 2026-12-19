import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AiSpec,
  AppConfig,
  Comment,
  CreateProjectInput,
  InboxItem,
  NodeState,
  ProjectEvent,
  ProjectMeta,
  ProjectStatus,
  ReopenImpact,
  ReworkImpact,
  SseEvent,
  NodeCardSummary,
  NodeCardTemplate,
  TemplateValidationResult,
  WorkflowDefinition,
  WorkflowTemplate,
} from '@brook/contracts';
import { WorkerToolError } from '@brook/agent-runtime';
import type {
  AgentRuntime,
  AgentRuntimeRegistry,
  ResolvedAgentProfile,
} from '@brook/agent-runtime';
import {
  AppError,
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
import { TemplateLibrary } from './template-library.js';
import { NodeCardLibrary } from './node-card-library.js';
import { analyzeGraph, validateTemplate } from './template.js';
import { saveAgentSettings } from './config.js';
import { workflowFromTemplate } from './template.js';
import { ProjectActor, type ProjectSnapshot } from './project-actor.js';
import { AttemptRegistry } from './attempt-registry.js';
import { AttemptScheduler } from './scheduler.js';
import { ProjectFiles } from './workspace-files.js';
import { buildInbox, deriveProjectStatus, inboxKindOrder } from './projections.js';
import { ScriptRuntime, SCRIPT_RUNTIME_ID } from './script-runtime.js';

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
  templateId: string;
  templateRevision: number;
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
  template: ProjectMeta['template'];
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
  readonly templates: TemplateLibrary;
  readonly nodeCards: NodeCardLibrary;
  readonly attempts = new AttemptRegistry();
  readonly scheduler: AttemptScheduler;
  private readonly actors = new Map<string, ProjectActor>();
  private readonly projectErrors = new Map<string, string>();
  private registry: ProjectRegistryFile = { schema: 'projects-registry/v1', projects: [] };
  private readonly appDataDir: string;
  private readonly projectRoot: string;
  private readonly registryFile: string;

  constructor(private readonly options: ProductServiceOptions) {
    this.appDataDir = options.appDataDir;
    this.projectRoot = options.config.paths.projects ?? path.join(options.appDataDir, 'projects');
    this.registryFile = path.join(options.appDataDir, 'projects.json');
    this.templates = new TemplateLibrary({
      dir: options.config.paths.templates ?? path.join(options.appDataDir, 'templates'),
      runtimeIds: () => Object.keys(options.config.agentRuntimes),
      profileIds: () => Object.keys(options.config.agentProfiles),
    });
    this.nodeCards = new NodeCardLibrary({
      dir: options.config.paths.nodeCards ?? path.join(options.appDataDir, 'node-cards'),
      runtimeIds: () => Object.keys(options.config.agentRuntimes),
      profileIds: () => Object.keys(options.config.agentProfiles),
    });
    // Script workers use an internal runtime; they are configured on cards and
    // nodes, not as an entry in agentRuntimes.
    if (!this.options.runtimes.get(SCRIPT_RUNTIME_ID)) {
      this.options.runtimes.register(SCRIPT_RUNTIME_ID, new ScriptRuntime());
    }
    this.scheduler = new AttemptScheduler({
      concurrency: options.config.ai.concurrency,
      getActor: (projectId) => this.actors.get(projectId),
      runtimes: options.runtimes,
      toolApiBase: options.toolApiBase,
      log: options.log,
    });
    this.scheduler.pause();
  }

  async initialize(options: { deferScheduling?: boolean } = {}): Promise<void> {
    await this.templates.init();
    await this.nodeCards.init();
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
  }

  private async loadRegistry(): Promise<void> {
    const data = await readJson<ProjectRegistryFile>(this.registryFile, {
      schema: 'projects-registry/v1',
      projects: [],
    });
    this.registry = {
      schema: 'projects-registry/v1',
      projects: Array.isArray(data.projects) ? data.projects : [],
    };
  }

  private async saveRegistry(): Promise<void> {
    await atomicWrite(this.registryFile, toJson(this.registry));
  }

  private resolveAgent(ai: AiSpec): ResolvedAgentProfile {
    // New definitions select an agent runtime directly and carry model options
    // on the node/card itself. A runtime id wins over a same-named legacy profile.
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
    // Backward compatibility for project workflow copies and old templates that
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

  private async loadProjectActor(dir: string, expectedId: string): Promise<ProjectActor> {
    const existing = this.actors.get(expectedId);
    if (existing) return existing;
    const actor = new ProjectActor({
      dir,
      scheduler: this.scheduler,
      attempts: this.attempts,
      resolveAgent: (ai) => this.resolveAgent(ai),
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
  // Templates
  // ---------------------------------------------------------------------------

  async listTemplates() {
    return this.templates.list();
  }

  async getTemplate(id: string): Promise<WorkflowTemplate> {
    return this.templates.get(id);
  }

  validateTemplate(input: unknown): TemplateValidationResult {
    return validateTemplate(input, {
      runtimeIds: Object.keys(this.options.config.agentRuntimes),
      profileIds: Object.keys(this.options.config.agentProfiles),
    }).result;
  }

  async createTemplate(input: unknown): Promise<WorkflowTemplate> {
    const template = await this.templates.create(input);
    this.options.emitSse({ type: 'template.changed', at: new Date().toISOString() });
    return template;
  }

  async updateTemplate(
    id: string,
    input: unknown,
    expectedRevision?: number,
  ): Promise<WorkflowTemplate> {
    const template = await this.templates.update(id, input, expectedRevision);
    this.options.emitSse({ type: 'template.changed', at: new Date().toISOString() });
    return template;
  }

  async duplicateTemplate(id: string, newId?: string): Promise<WorkflowTemplate> {
    const template = await this.templates.duplicate(id, newId);
    this.options.emitSse({ type: 'template.changed', at: new Date().toISOString() });
    return template;
  }

  async deleteTemplate(id: string, expectedRevision?: number): Promise<void> {
    await this.templates.delete(id, expectedRevision);
    this.options.emitSse({ type: 'template.changed', at: new Date().toISOString() });
  }

  // ---------------------------------------------------------------------------
  // Node card templates
  // ---------------------------------------------------------------------------

  async listNodeCards(): Promise<NodeCardSummary[]> {
    return this.nodeCards.list();
  }

  async getNodeCard(id: string): Promise<NodeCardTemplate> {
    return this.nodeCards.get(id);
  }

  validateNodeCard(input: unknown): TemplateValidationResult {
    return this.nodeCards.validate(input);
  }

  async createNodeCard(input: unknown): Promise<NodeCardTemplate> {
    const card = await this.nodeCards.create(input);
    this.options.emitSse({ type: 'node-card.changed', at: new Date().toISOString() });
    return card;
  }

  async updateNodeCard(
    id: string,
    input: unknown,
    expectedRevision?: number,
  ): Promise<NodeCardTemplate> {
    const card = await this.nodeCards.update(id, input, expectedRevision);
    this.options.emitSse({ type: 'node-card.changed', at: new Date().toISOString() });
    return card;
  }

  async duplicateNodeCard(id: string, newId?: string): Promise<NodeCardTemplate> {
    const card = await this.nodeCards.duplicate(id, newId);
    this.options.emitSse({ type: 'node-card.changed', at: new Date().toISOString() });
    return card;
  }

  async deleteNodeCard(id: string, expectedRevision?: number): Promise<void> {
    await this.nodeCards.delete(id, expectedRevision);
    this.options.emitSse({ type: 'node-card.changed', at: new Date().toISOString() });
  }

  // ---------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------

  async createProject(input: CreateProjectInput): Promise<ProjectSnapshot> {
    const name = input.name.trim();
    if (!name) throw new AppError('bad_request', 'project name must not be empty', undefined, 400);
    const template = await this.templates.get(input.templateId);
    const validation = validateTemplate(template, {
      runtimeIds: Object.keys(this.options.config.agentRuntimes),
      profileIds: Object.keys(this.options.config.agentProfiles),
    });
    if (!validation.result.valid) {
      throw new AppError('business_precondition', 'template is invalid', {
        errors: validation.result.errors,
      }, 422);
    }
    const workflow = workflowFromTemplate(template);
    const now = new Date().toISOString();
    const projectId = randomId('prj');
    const dir = path.join(this.projectRoot, projectId);
    const stringInputs = template.initial_inputs
      .filter((input) => input.type === 'string' && input.name && input.path)
      .map((input) => ({ name: input.name as string, path: input.path as string }));
    const initialInputs = template.initial_inputs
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
      template: {
        id: template.id,
        name: template.name,
        revision: template.revision,
      },
      copied_at: now,
      workflow_sha256: sha256(workflowRaw),
      revision: 0,
      string_inputs: stringInputs,
      initial_inputs: initialInputs,
    };
    const progressDir = path.join(dir, 'progress');
    const workspaceDir = path.join(dir, 'workspace');
    await ensureDir(path.join(workspaceDir, 'records'));
    for (const input of template.initial_inputs) {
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
        templateId: template.id,
        templateRevision: template.revision,
        initialInputs: template.initial_inputs
          .filter((input) => input.path)
          .map((input) => input.path as string),
        initialStringInputs: template.initial_inputs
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
      templateId: template.id,
      templateRevision: template.revision,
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
        template: snapshot.project.template,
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
  }

  getConfig(): AppConfig {
    return this.options.config;
  }

  systemInfo(): {
    version: string;
    appDataDir: string;
    configFile: string;
    templatesDir: string;
    nodeCardsDir: string;
    projectsDir: string;
    aiConcurrency: number;
    server: { host: string; port: number };
  } {
    const config = this.options.config;
    return {
      version: '0.4.0',
      appDataDir: this.appDataDir,
      configFile: path.join(this.appDataDir, 'config.yaml'),
      templatesDir: config.paths.templates ?? path.join(this.appDataDir, 'templates'),
      nodeCardsDir: config.paths.nodeCards ?? path.join(this.appDataDir, 'node-cards'),
      projectsDir: this.projectRoot,
      aiConcurrency: config.ai.concurrency,
      server: { host: config.server.host, port: config.server.port },
    };
  }
}
