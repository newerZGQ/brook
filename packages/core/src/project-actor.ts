import {
  lstatSync,
  promises as fs,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import {
  ANSWER_TEXT_MAX,
  QUESTION_TEXT_MAX,
  agentQuestionSchema,
  askUserLevelLimit,
  changeRequestSchema,
  commentSchema,
  nodeStateSchema,
  projectSchema,
  projectWorkflowSchema,
  skillSchema,
  type AgentQuestion,
  type AgentQuestionCloseReason,
  type AiSpec,
  type ChangeRequest,
  type Comment,
  type ContentDigest,
  type EventActor,
  type EventType,
  type InboxFile,
  type WorkflowNode,
  type NodeState,
  type ProjectEvent,
  type ProjectMeta,
  type ProjectStatus,
  type ReopenImpact,
  type ReopenedNodePlan,
  type ReworkDocument,
  type ReworkDocumentPreview,
  type ReworkImpact,
  type ReworkNodePlan,
  type SseEvent,
  type ProjectWorkflow,
  type Skill,
} from '@brook/contracts';
import type {
  AttemptRequest,
  AttemptResult,
  ResolvedAgentProfile,
  TaskPackage,
  WorkerToolset,
} from '@brook/agent-runtime';
import { WorkerToolError } from '@brook/agent-runtime';
import {
  AppError,
  notFound,
  preconditionFailed,
  revisionConflict,
  stateConflict,
} from './errors.js';
import {
  appendLinesFsync,
  atomicWrite,
  ensureDir,
  randomId,
  randomToken,
  readJson,
  sha256,
  toJson,
  toYaml,
} from './fs.js';
import {
  analyzeGraph,
  isReturnPathSelected,
  type WorkflowGraphInfo,
} from './workflow.js';
import {
  activateNode,
  allPredsPassed,
  applyReopen,
  applyRequestChanges,
  applyRework,
  beginNewRound,
  computeReopenImpact,
  computeReworkImpact,
  failNode,
  nodeDef,
  passNode,
  recheckWaitingInputs,
  setNodePhase,
  startProjectNodes,
  type EngineContext,
} from './state-machine.js';
import { FsWorkspaceProbe } from './workspace-probe.js';
import { buildInbox, buildRecord, deriveProjectStatus } from './projections.js';
import {
  cleanupAttemptMaterials,
  createAttemptMaterials,
  writeManifest,
} from './attempt-materials.js';
import { createAttemptTools } from './attempt-tools.js';
import type { AttemptEnqueuer, AttemptJob } from './scheduler.js';
import type { AttemptRegistry } from './attempt-registry.js';
import { QuestionBroker } from './question-broker.js';
import { SCRIPT_ADAPTER_VERSION, SCRIPT_RUNTIME_ID } from './script-runtime.js';
import {
  automatedWorker,
  renderEnvironmentValues,
  renderInitialInputValues,
  workerRetries,
  workerTimeoutSeconds,
} from './worker.js';

export interface ProjectActorOptions {
  dir: string;
  scheduler: AttemptEnqueuer;
  attempts: AttemptRegistry;
  resolveAgent: (ai: AiSpec, targetWorker?: string) => ResolvedAgentProfile;
  /** Owner-configured environment for script workers and AI prompts. */
  resolveEnvironment?: () => Record<string, string>;
  /** Runtime check used to park automated nodes whose target worker is absent. */
  workerAvailable?: (worker: string) => boolean;
  emitSse: (event: SseEvent) => void;
  workspaceProbe?: (workspaceDir: string) => import('./state-machine.js').WorkspaceProbe;
  now?: () => string;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

export interface ProjectSnapshot {
  project: ProjectMeta;
  workflow: ProjectWorkflow;
  nodes: Record<string, NodeState>;
  comments: Record<string, Comment[]>;
  changeRequests: ChangeRequest[];
  questions: Record<string, AgentQuestion[]>;
  inbox: InboxFile;
  status: ProjectStatus;
  corrupt: boolean;
}

interface LoadedProject {
  meta: ProjectMeta;
  workflow: ProjectWorkflow;
  graph: WorkflowGraphInfo;
  nodes: Map<string, NodeState>;
  comments: Map<string, Comment[]>;
  changeRequests: Map<string, ChangeRequest>;
  questions: Map<string, AgentQuestion[]>;
  skills: Map<string, Skill>;
  lastSeq: number;
  inbox: InboxFile;
  corrupt: boolean;
}

interface DraftState {
  meta: ProjectMeta;
  nodes: Map<string, NodeState>;
  comments: Map<string, Comment[]>;
  changeRequests: Map<string, ChangeRequest>;
  questions: Map<string, AgentQuestion[]>;
}

interface CommandContext {
  commandId: string;
  actor: EventActor;
  now: string;
  draft: DraftState;
  engine: EngineContext;
  records: Map<string, string>;
  emit: (type: EventType, nodeId?: string, data?: Record<string, unknown>, round?: number) => void;
}

interface JournalFile {
  path: string;
  content: string;
}

interface JournalEntry {
  schema: string;
  commandId: string;
  at: string;
  projectId: string;
  events: ProjectEvent[];
  files: JournalFile[];
}

function defaultNodeState(nodeId: string, now: string): NodeState {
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

export class ProjectActor {
  private readonly dir: string;
  private readonly progressDir: string;
  private readonly workspaceDir: string;
  private state: LoadedProject | null = null;
  private serial: Promise<void> = Promise.resolve();
  private readonly questionBroker = new QuestionBroker();

  constructor(private readonly options: ProjectActorOptions) {
    this.dir = options.dir;
    this.progressDir = path.join(this.dir, 'progress');
    this.workspaceDir = path.join(this.dir, 'workspace');
  }

  private now(): string {
    return this.options.now ? this.options.now() : new Date().toISOString();
  }

  private enqueueSerial<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.serial.then(fn, fn);
    this.serial = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private nodeFile(nodeId: string): string {
    return path.join(this.progressDir, 'nodes', nodeId, 'node.yaml');
  }

  private eventsFile(): string {
    return path.join(this.progressDir, 'events.jsonl');
  }

  private resolveWorkspace(rel: string): string {
    const abs = path.resolve(this.workspaceDir, rel);
    const root = path.resolve(this.workspaceDir);
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      throw new Error(`path escapes workspace: ${rel}`);
    }
    return abs;
  }

  // ---------------------------------------------------------------------------
  // Initialization, recovery and loading
  // ---------------------------------------------------------------------------

  async init(): Promise<void> {
    await ensureDir(path.join(this.workspaceDir, 'records'));
    await ensureDir(path.join(this.progressDir, 'nodes'));
    await ensureDir(path.join(this.progressDir, 'questions'));
    await ensureDir(path.join(this.progressDir, 'runtime', 'journal'));
    await ensureDir(path.join(this.progressDir, 'runtime', 'attempts'));
    await this.recoverJournals();
    await this.load();
    await this.rebuildDerived();
    await this.cleanupAttemptDirectories();

    const state = this.state!;
    if (!state.corrupt) {
      const activeNodes = [...state.nodes.values()].filter((n) => n.ai.active_attempt_id);
      if (activeNodes.length > 0) {
        await this.runCommand(
          (c) => {
            for (const def of state.workflow.nodes) {
              const node = c.draft.nodes.get(def.id);
              if (!node || !node.ai.active_attempt_id) continue;
              const attemptId = node.ai.active_attempt_id;
              const attemptNumber = node.ai.attempt;
              const maxAttempts = workerRetries(def) + 1;
              this.closeOpenQuestions(
                c,
                node.node_id,
                'service_restart',
                (question) => question.attempt_id === attemptId,
              );
              if (node.phase === 'awaiting_answer') {
                setNodePhase(c.engine, node, 'ai_drafting', null);
              }
              node.ai.active_attempt_id = null;
              c.emit(
                'node.ai.attempt_finished',
                node.node_id,
                {
                  attempt: attemptNumber,
                  status: 'failed',
                  code: 'agent_lost_on_restart',
                  attempt_id: attemptId,
                },
                node.round,
              );
              if (attemptNumber >= maxAttempts) {
                failNode(c.engine, node, 'ai_retries_exhausted');
              }
            }
          },
          { actor: { kind: 'system', id: 'recovery' } },
        );
      }
      this.enqueuePendingAi();
    }
  }

  private async recoverJournals(): Promise<void> {
    const dir = path.join(this.progressDir, 'runtime', 'journal');
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      return;
    }
    const parsed: Array<{ abs: string; journal: JournalEntry }> = [];
    for (const name of names.filter((n) => n.endsWith('.json'))) {
      const abs = path.join(dir, name);
      try {
        const raw = await fs.readFile(abs, 'utf8');
        parsed.push({ abs, journal: JSON.parse(raw) as JournalEntry });
      } catch (err) {
        this.options.log?.('unreadable journal entry', { file: name, error: String((err as Error).message) });
      }
    }
    parsed.sort((a, b) => {
      const seqA = a.journal.events?.[0]?.seq ?? Number.MAX_SAFE_INTEGER;
      const seqB = b.journal.events?.[0]?.seq ?? Number.MAX_SAFE_INTEGER;
      return seqA - seqB || String(a.journal.at).localeCompare(String(b.journal.at));
    });
    for (const item of parsed) {
      const journal = item.journal;
      const events = Array.isArray(journal.events) ? journal.events : [];
      if (events.length > 0) {
        const lastSeq = await this.readLastSeq();
        const missing = events
          .filter((e) => typeof e.seq === 'number' && e.seq > lastSeq)
          .sort((a, b) => a.seq - b.seq);
        if (missing.length > 0) {
          await appendLinesFsync(
            this.eventsFile(),
            missing.map((e) => JSON.stringify(e)),
          );
        }
      }
      for (const file of journal.files ?? []) {
        if (typeof file?.path !== 'string' || typeof file?.content !== 'string') continue;
        const abs = path.resolve(this.dir, file.path);
        if (!abs.startsWith(path.resolve(this.dir) + path.sep)) continue;
        await atomicWrite(abs, file.content);
      }
      await fs.rm(item.abs).catch(() => undefined);
    }
  }

  /** Re-check nodes parked because no worker was available. */
  async wakeWaitingForWorkers(): Promise<void> {
    await this.runCommand(
      (c) => {
        for (const node of c.draft.nodes.values()) {
          if (
            node.status !== 'running' ||
            node.phase !== 'waiting_for_worker' ||
            node.waiting_reason !== 'worker_unavailable'
          ) {
            continue;
          }
          const def = nodeDef(c.engine, node.node_id);
          const target = def.worker ?? 'local';
          if (
            target === 'local' ||
            !this.options.workerAvailable ||
            this.options.workerAvailable(target)
          ) {
            setNodePhase(c.engine, node, 'ai_drafting', null);
          }
        }
      },
      { actor: { kind: 'system', id: 'scheduler' } },
    );
  }

  /** The execution worker configured for a workflow node. */
  workerTarget(nodeId: string): string {
    const state = this.requireLoaded();
    const def = state.workflow.nodes.find((node) => node.id === nodeId);
    return def?.worker ?? 'local';
  }

  /** Park a queued node when its target worker is no longer able to run it. */
  async parkForWorker(nodeId: string, round: number): Promise<void> {
    await this.runCommand(
      (c) => {
        const node = c.draft.nodes.get(nodeId);
        if (
          !node ||
          node.status !== 'running' ||
          node.phase !== 'ai_drafting' ||
          node.round !== round ||
          node.ai.active_attempt_id
        ) {
          return;
        }
        setNodePhase(c.engine, node, 'waiting_for_worker', 'worker_unavailable');
      },
      { actor: { kind: 'system', id: 'scheduler' } },
    );
  }

  async cancelWaitingForWorker(nodeId: string, expectedRevision: number): Promise<void> {
    await this.runCommand(
      (c) => {
        const node = this.requireNode(c, nodeId);
        this.assertNodeRevision(node, expectedRevision);
        if (node.status !== 'running' || node.phase !== 'waiting_for_worker') {
          throw stateConflict('only a node waiting for a worker can be cancelled', {
            phase: node.phase,
          });
        }
        failNode(c.engine, node, 'dispatch_cancelled');
      },
      { actor: { kind: 'owner', id: this.requireLoaded().meta.owner.id } },
    );
  }

  private async readLastSeq(): Promise<number> {
    let raw: string;
    try {
      raw = await fs.readFile(this.eventsFile(), 'utf8');
    } catch {
      return 0;
    }
    let max = 0;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line) as { seq?: number };
        if (typeof event.seq === 'number' && event.seq > max) max = event.seq;
      } catch {
        // Ignore a partial/truncated trailing line; later writes are still safe.
      }
    }
    return max;
  }

  private async load(): Promise<void> {
    const metaRaw = await fs.readFile(path.join(this.progressDir, 'project.yaml'), 'utf8');
    const metaData = (YAML.parse(metaRaw) ?? {}) as Record<string, unknown>;
    let migrated = false;
    if (metaData.source === undefined) {
      const legacySource =
        metaData.source_workflow !== undefined ? metaData.source_workflow : metaData.template;
      if (legacySource && typeof legacySource === 'object' && !Array.isArray(legacySource)) {
        const workflow = legacySource as Record<string, unknown>;
        metaData.source = {
          segments: [
            {
              key: 'main',
              name: typeof workflow.name === 'string' ? workflow.name : 'Workflow',
              workflow: legacySource,
            },
          ],
        };
      }
    }
    if (metaData.source_workflow !== undefined || metaData.template !== undefined) {
      delete metaData.source_workflow;
      delete metaData.template;
      migrated = true;
    }

    let workflowRaw = await fs.readFile(path.join(this.progressDir, 'workflow.yaml'), 'utf8');
    const workflowData = (YAML.parse(workflowRaw) ?? {}) as Record<string, unknown>;
    let workflowMigrated = false;
    if (workflowData.source_template !== undefined || workflowData.source_workflow !== undefined) {
      delete workflowData.source_template;
      delete workflowData.source_workflow;
      workflowMigrated = true;
    }
    if (Array.isArray(workflowData.nodes)) {
      for (const item of workflowData.nodes) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const node = item as Record<string, unknown>;
        if (node.card !== undefined && node.node_ref === undefined) {
          node.node_ref = node.card;
          delete node.card;
          workflowMigrated = true;
        }
      }
    }
    if (workflowMigrated) {
      workflowRaw = toYaml(workflowData);
    }

    if (migrated || workflowMigrated) {
      metaData.workflow_sha256 = sha256(workflowRaw);
      await atomicWrite(path.join(this.progressDir, 'workflow.yaml'), workflowRaw);
      await atomicWrite(path.join(this.progressDir, 'project.yaml'), toYaml(metaData));
    }

    const meta = projectSchema.parse(metaData);
    let workflow: ProjectWorkflow;
    try {
      workflow = projectWorkflowSchema.parse(YAML.parse(workflowRaw));
    } catch (err) {
      throw new AppError(
        'internal_error',
        `project workflow is invalid: ${(err as Error).message}`,
        undefined,
        500,
      );
    }
    const corrupt = sha256(workflowRaw) !== meta.workflow_sha256;
    const graph = analyzeGraph(
      workflow.nodes.map((n) => n.id),
      workflow.edges,
    );
    if (!graph) {
      throw new AppError('internal_error', 'project workflow graph is invalid', undefined, 500);
    }

    const now = this.now();
    const nodes = new Map<string, NodeState>();
    for (const def of workflow.nodes) {
      let node: NodeState;
      try {
        const raw = await fs.readFile(this.nodeFile(def.id), 'utf8');
        node = nodeStateSchema.parse(YAML.parse(raw));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          node = defaultNodeState(def.id, now);
        } else {
          throw new AppError(
            'internal_error',
            `node state is invalid for ${def.id}: ${(err as Error).message}`,
            undefined,
            500,
          );
        }
      }
      if (node.node_id !== def.id) {
        throw new AppError('internal_error', `node state file id mismatch for ${def.id}`, undefined, 500);
      }
      nodes.set(def.id, node);
    }

    const comments = new Map<string, Comment[]>();
    for (const def of workflow.nodes) {
      let list: Comment[] = [];
      try {
        const raw = await fs.readFile(path.join(this.progressDir, 'comments', `${def.id}.json`), 'utf8');
        list = z.array(commentSchema).parse(JSON.parse(raw));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new AppError(
            'internal_error',
            `comments file is invalid for ${def.id}: ${(err as Error).message}`,
            undefined,
            500,
          );
        }
      }
      comments.set(def.id, list);
    }

    const questions = new Map<string, AgentQuestion[]>();
    for (const def of workflow.nodes) {
      let list: AgentQuestion[] = [];
      try {
        const raw = await fs.readFile(
          path.join(this.progressDir, 'questions', `${def.id}.json`),
          'utf8',
        );
        list = z.array(agentQuestionSchema).parse(JSON.parse(raw));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new AppError(
            'internal_error',
            `questions file is invalid for ${def.id}: ${(err as Error).message}`,
            undefined,
            500,
          );
        }
      }
      for (const question of list) {
        if (question.node_id !== def.id) {
          throw new AppError(
            'internal_error',
            `question ${question.id} belongs to ${question.node_id}, not ${def.id}`,
            undefined,
            500,
          );
        }
      }
      list.sort((a, b) => a.seq - b.seq);
      questions.set(def.id, list);
    }

    const changeRequests = new Map<string, ChangeRequest>();
    const crDir = path.join(this.progressDir, 'change-requests');
    let crFiles: string[] = [];
    try {
      crFiles = (await fs.readdir(crDir)).filter((f) => f.endsWith('.json'));
    } catch {
      crFiles = [];
    }
    for (const file of crFiles) {
      try {
        const raw = await fs.readFile(path.join(crDir, file), 'utf8');
        const cr = changeRequestSchema.parse(JSON.parse(raw));
        changeRequests.set(cr.id, cr);
      } catch (err) {
        throw new AppError(
          'internal_error',
          `change request file is invalid: ${file}: ${(err as Error).message}`,
          undefined,
          500,
        );
      }
    }

    const skills = new Map<string, Skill>();
    const skillsDir = path.join(this.progressDir, 'skills');
    let skillFiles: string[] = [];
    try {
      skillFiles = (await fs.readdir(skillsDir)).filter((file) => /\.(ya?ml|json)$/i.test(file));
    } catch {
      skillFiles = [];
    }
    for (const file of skillFiles) {
      try {
        const raw = await fs.readFile(path.join(skillsDir, file), 'utf8');
        const skill = skillSchema.parse(YAML.parse(raw));
        skills.set(skill.id, skill);
      } catch (err) {
        throw new AppError(
          'internal_error',
          `skill snapshot is invalid: ${file}: ${(err as Error).message}`,
          undefined,
          500,
        );
      }
    }
    for (const def of workflow.nodes) {
      for (const skillId of def.ai?.skills ?? []) {
        if (!skills.has(skillId)) {
          throw new AppError(
            'internal_error',
            `project skill snapshot is missing: ${skillId}`,
            undefined,
            500,
          );
        }
      }
    }

    const lastSeq = await this.readLastSeq();
    const inbox = buildInbox(meta, workflow, nodes, now, questions);
    this.state = {
      meta,
      workflow,
      graph,
      nodes,
      comments,
      changeRequests,
      questions,
      skills,
      lastSeq,
      inbox,
      corrupt,
    };
  }

  private async rebuildDerived(): Promise<void> {
    const state = this.state;
    if (!state) return;
    const inbox = buildInbox(
      state.meta,
      state.workflow,
      state.nodes,
      this.now(),
      state.questions,
    );
    state.inbox = inbox;
    if (state.corrupt) return;
    await atomicWrite(path.join(this.progressDir, 'inbox', 'inbox.json'), toJson(inbox));
    for (const def of state.workflow.nodes) {
      const node = state.nodes.get(def.id);
      if (!node?.last_decision) continue;
      await atomicWrite(
        path.join(this.workspaceDir, 'records', `${def.id}.md`),
        buildRecord(state.meta, def, node),
      );
    }
  }

  private async cleanupAttemptDirectories(): Promise<void> {
    const dir = path.join(this.progressDir, 'runtime', 'attempts');
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      await cleanupAttemptMaterials(path.join(dir, entry.name)).catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------------------
  // Serial command execution and durable commit
  // ---------------------------------------------------------------------------

  private requireLoaded(): LoadedProject {
    if (!this.state) throw new AppError('internal_error', 'project is not loaded', undefined, 500);
    return this.state;
  }

  private cloneDraft(state: LoadedProject): DraftState {
    return {
      meta: structuredClone(state.meta),
      nodes: new Map([...state.nodes].map(([id, node]) => [id, structuredClone(node)])),
      comments: new Map([...state.comments].map(([id, list]) => [id, structuredClone(list)])),
      changeRequests: new Map(
        [...state.changeRequests].map(([id, cr]) => [id, structuredClone(cr)]),
      ),
      questions: new Map(
        [...state.questions].map(([id, list]) => [id, structuredClone(list)]),
      ),
    };
  }

  private makeEngine(
    draftNodes: Map<string, NodeState>,
    emit: EngineContext['emit'],
    now: string,
  ): EngineContext {
    const state = this.requireLoaded();
    const probe = this.options.workspaceProbe
      ? this.options.workspaceProbe(this.workspaceDir)
      : new FsWorkspaceProbe(this.workspaceDir);
    return {
      workflow: state.workflow,
      graph: state.graph,
      nodes: draftNodes,
      probe,
      now: () => now,
      workerAvailable: this.options.workerAvailable,
      emit,
    };
  }

  private async runCommand<T>(
    fn: (ctx: CommandContext) => Promise<T> | T,
    options: { actor?: EventActor } = {},
  ): Promise<T> {
    return this.enqueueSerial(async () => {
      const state = this.requireLoaded();
      if (state.corrupt) {
        throw stateConflict(
          'project configuration is corrupt (workflow digest mismatch); the project is read-only',
        );
      }
      const commandId = randomId('cmd');
      const now = this.now();
      const actor: EventActor = options.actor ?? { kind: 'owner', id: state.meta.owner.id };
      const draft = this.cloneDraft(state);
      const events: ProjectEvent[] = [];
      let seq = state.lastSeq;
      const emit: CommandContext['emit'] = (type, nodeId, data, round) => {
        seq += 1;
        events.push({ seq, commandId, at: now, actor, type, nodeId, round, data });
      };
      const records = new Map<string, string>();
      const engine = this.makeEngine(draft.nodes, emit, now);
      const ctx: CommandContext = { commandId, actor, now, draft, engine, records, emit };
      const result = await fn(ctx);
      await this.commit(draft, events, records, { at: now, commandId });
      return result;
    });
  }

  private async commit(
    draft: DraftState,
    events: ProjectEvent[],
    records: Map<string, string>,
    info: { at: string; commandId: string },
  ): Promise<void> {
    const state = this.requireLoaded();
    const files: JournalFile[] = [];
    const changedNodeIds: string[] = [];
    let changed = false;

    for (const [id, node] of draft.nodes) {
      const old = state.nodes.get(id);
      if (!old) {
        changed = true;
        node.revision = node.revision + 1;
        node.updated_at = info.at;
        changedNodeIds.push(id);
        files.push({ path: `progress/nodes/${id}/node.yaml`, content: toYaml(node) });
        continue;
      }
      if (JSON.stringify(old) !== JSON.stringify(node)) {
        node.revision = old.revision + 1;
        node.updated_at = info.at;
        changed = true;
        changedNodeIds.push(id);
        files.push({ path: `progress/nodes/${id}/node.yaml`, content: toYaml(node) });
      }
    }

    for (const [id, list] of draft.comments) {
      const old = state.comments.get(id) ?? [];
      if (JSON.stringify(old) !== JSON.stringify(list)) {
        changed = true;
        files.push({ path: `progress/comments/${id}.json`, content: toJson(list) });
      }
    }

    for (const [id, cr] of draft.changeRequests) {
      const old = state.changeRequests.get(id);
      if (!old || JSON.stringify(old) !== JSON.stringify(cr)) {
        changed = true;
        files.push({ path: `progress/change-requests/${id}.json`, content: toJson(cr) });
      }
    }

    for (const [id, list] of draft.questions) {
      const old = state.questions.get(id) ?? [];
      if (JSON.stringify(old) !== JSON.stringify(list)) {
        changed = true;
        files.push({ path: `progress/questions/${id}.json`, content: toJson(list) });
      }
    }

    let workspaceChanged = false;
    for (const [nodeId, content] of records) {
      files.push({ path: `workspace/records/${nodeId}.md`, content });
      changed = true;
      workspaceChanged = true;
    }

    if (!changed && events.length === 0) return;

    draft.meta.revision = state.meta.revision + 1;
    files.push({ path: 'progress/project.yaml', content: toYaml(draft.meta) });
    const inbox = buildInbox(
      draft.meta,
      state.workflow,
      draft.nodes,
      info.at,
      draft.questions,
    );
    files.push({ path: 'progress/inbox/inbox.json', content: toJson(inbox) });

    const journal: JournalEntry = {
      schema: 'command-journal/v1',
      commandId: info.commandId,
      at: info.at,
      projectId: draft.meta.id,
      events,
      files,
    };
    const journalPath = path.join(
      this.progressDir,
      'runtime',
      'journal',
      `${info.commandId}.json`,
    );
    await atomicWrite(journalPath, toJson(journal));
    try {
      if (events.length > 0) {
        await appendLinesFsync(
          this.eventsFile(),
          events.map((e) => JSON.stringify(e)),
        );
      }
      const projectRoot = path.resolve(this.dir) + path.sep;
      for (const file of files) {
        const abs = path.resolve(this.dir, file.path);
        if (!abs.startsWith(projectRoot)) {
          throw new Error(`journal file escapes project: ${file.path}`);
        }
        await atomicWrite(abs, file.content);
      }
    } catch (err) {
      this.options.log?.('commit failed; journal retained for recovery', {
        error: String((err as Error).message),
        commandId: info.commandId,
      });
      throw new AppError(
        'internal_error',
        `failed to persist command: ${(err as Error).message}`,
        undefined,
        500,
      );
    }
    await fs.rm(journalPath).catch(() => undefined);

    state.meta = draft.meta;
    state.nodes = draft.nodes;
    state.comments = draft.comments;
    state.changeRequests = draft.changeRequests;
    state.questions = draft.questions;
    if (events.length > 0) state.lastSeq = events[events.length - 1]!.seq;
    state.inbox = inbox;

    this.afterCommit({
      changedNodeIds,
      workspaceChanged,
      events,
      at: info.at,
    });
  }

  private afterCommit(info: {
    changedNodeIds: string[];
    workspaceChanged: boolean;
    events: ProjectEvent[];
    at: string;
  }): void {
    const state = this.state;
    if (!state) return;
    const projectId = state.meta.id;
    const sse = (event: Omit<SseEvent, 'at'>) => {
      try {
        this.options.emitSse({ ...event, at: info.at } as SseEvent);
      } catch (err) {
        this.options.log?.('SSE emit failed', { error: String((err as Error).message) });
      }
    };
    sse({ type: 'project.changed', projectId });
    for (const nodeId of info.changedNodeIds) {
      sse({ type: 'project.node.changed', projectId, nodeId });
    }
    if (
      info.workspaceChanged ||
      info.events.some((e) => e.type === 'node.outputs_committed')
    ) {
      sse({ type: 'workspace.changed', projectId });
    }
    sse({ type: 'inbox.changed', projectId });
    if (info.events.some((e) => e.type.startsWith('node.ai.'))) {
      sse({ type: 'attempt.changed', projectId });
    }
    this.enqueuePendingAi();
  }

  private enqueuePendingAi(): void {
    const state = this.state;
    if (!state || state.corrupt) return;
    for (const node of state.nodes.values()) {
      if (
        node.status === 'running' &&
        node.phase === 'ai_drafting' &&
        !node.ai.active_attempt_id
      ) {
        this.options.scheduler.enqueue(state.meta.id, node.node_id, node.round);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Snapshots
  // ---------------------------------------------------------------------------

  getSnapshot(): ProjectSnapshot {
    const state = this.requireLoaded();
    return {
      project: structuredClone(state.meta),
      workflow: structuredClone(state.workflow),
      nodes: Object.fromEntries(
        [...state.nodes].map(([id, node]) => [id, structuredClone(node)]),
      ),
      comments: Object.fromEntries(
        [...state.comments].map(([id, list]) => [id, structuredClone(list)]),
      ),
      changeRequests: structuredClone([...state.changeRequests.values()]),
      questions: Object.fromEntries(
        [...state.questions].map(([id, list]) => [id, structuredClone(list)]),
      ),
      inbox: structuredClone(state.inbox),
      status: deriveProjectStatus(state.nodes.values()),
      corrupt: state.corrupt,
    };
  }

  getNode(nodeId: string): NodeState | undefined {
    return this.getSnapshot().nodes[nodeId];
  }

  getProjectDir(): string {
    return this.dir;
  }

  getWorkspaceDir(): string {
    return this.workspaceDir;
  }

  async getEvents(afterSeq = 0, limit = 200): Promise<ProjectEvent[]> {
    return this.enqueueSerial(async () => {
      let raw: string;
      try {
        raw = await fs.readFile(this.eventsFile(), 'utf8');
      } catch {
        return [];
      }
      const events: ProjectEvent[] = [];
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line) as ProjectEvent;
          if (typeof event.seq === 'number' && event.seq > afterSeq) events.push(event);
        } catch {
          // Skip truncated trailing lines.
        }
      }
      events.sort((a, b) => a.seq - b.seq);
      const bounded = Math.min(Math.max(limit, 1), 1000);
      return events.slice(0, bounded);
    });
  }

  // ---------------------------------------------------------------------------
  // Owner actions
  // ---------------------------------------------------------------------------

  private requireNode(ctx: CommandContext, nodeId: string): NodeState {
    const node = ctx.draft.nodes.get(nodeId);
    if (!node) throw notFound(`node not found: ${nodeId}`);
    return node;
  }

  private assertNodeRevision(node: NodeState, expected: number): void {
    if (node.revision !== expected) {
      throw revisionConflict('node revision mismatch', {
        expected,
        actual: node.revision,
      });
    }
  }

  async startProject(expectedRevision: number): Promise<void> {
    await this.runCommand((c) => {
      if (c.draft.meta.revision !== expectedRevision) {
        throw revisionConflict('project revision mismatch', {
          expected: expectedRevision,
          actual: c.draft.meta.revision,
        });
      }
      if (c.draft.meta.started_at) {
        throw stateConflict('project has already been started');
      }
      if (![...c.draft.nodes.values()].every((n) => n.status === 'not_run')) {
        throw stateConflict('project can only be started while every node is not_run');
      }
      c.draft.meta.started_at = c.now;
      c.emit('project.started', undefined, { started_at: c.now });
      startProjectNodes(c.engine);
    });
  }

  async submit(nodeId: string, expectedRevision: number): Promise<void> {
    await this.runCommand((c) => {
      const node = this.requireNode(c, nodeId);
      this.assertNodeRevision(node, expectedRevision);
      const def = nodeDef(c.engine, nodeId);
      if (def.pass_method !== 'owner_submit') {
        throw preconditionFailed('Submit is only valid for owner_submit nodes', {
          pass_method: def.pass_method,
        });
      }
      if (node.status !== 'running') {
        throw stateConflict('Submit requires a running node', { status: node.status });
      }
      if (
        node.phase === 'ai_drafting' ||
        node.phase === 'awaiting_answer' ||
        node.phase === 'waiting_for_worker' ||
        node.phase === 'waiting_for_human'
      ) {
        throw stateConflict('Submit is not available while AI is running or inputs are missing', {
          phase: node.phase,
        });
      }
      if (!c.engine.probe.inputsSatisfied(def)) {
        throw preconditionFailed('required inputs are missing');
      }
      if (!c.engine.probe.requiredOutputsNonEmpty(def)) {
        throw preconditionFailed('required outputs are missing or empty');
      }
      passNode(c.engine, node, 'owner_submit');
      this.resolveOpenRequestsForSource(c, node.node_id);
    });
  }

  async approve(nodeId: string, expectedRevision: number, comment?: string): Promise<void> {
    await this.runCommand((c) => {
      const node = this.requireNode(c, nodeId);
      this.assertNodeRevision(node, expectedRevision);
      const def = nodeDef(c.engine, nodeId);
      if (def.pass_method !== 'review') {
        throw preconditionFailed('Approve is only valid for review nodes', {
          pass_method: def.pass_method,
        });
      }
      if (node.status !== 'running' || node.phase !== 'awaiting_review') {
        throw stateConflict('Approve requires a review node awaiting review', {
          status: node.status,
          phase: node.phase,
        });
      }
      if (!c.engine.probe.inputsSatisfied(def)) {
        throw preconditionFailed('required inputs are missing');
      }
      if (!c.engine.probe.requiredOutputsExist(def)) {
        throw preconditionFailed('required outputs are missing');
      }
      this.applyDecision(c, node, def, 'approve', comment);
      c.emit('review.approved', node.node_id, { comment: comment?.trim() || null }, node.round);
      passNode(c.engine, node, 'owner', { decision: 'approve' });
      this.resolveOpenRequestsForSource(c, node.node_id);
    });
  }

  async requestChanges(
    nodeId: string,
    expectedRevision: number,
    comment: string,
  ): Promise<void> {
    await this.runCommand(async (c) => {
      const node = this.requireNode(c, nodeId);
      this.assertNodeRevision(node, expectedRevision);
      const def = nodeDef(c.engine, nodeId);
      if (def.pass_method !== 'review') {
        throw preconditionFailed('Request changes is only valid for review nodes', {
          pass_method: def.pass_method,
        });
      }
      if (node.status !== 'running' || node.phase !== 'awaiting_review') {
        throw stateConflict('Request changes requires a review node awaiting review', {
          status: node.status,
          phase: node.phase,
        });
      }
      const text = comment.trim();
      if (!text) throw preconditionFailed('a comment is required to request changes');
      const targetId = c.engine.workflow.rework[nodeId];
      if (!targetId) {
        throw preconditionFailed('review node has no rework target', { nodeId });
      }
      const { documents } = await this.readReworkDocuments(node, def);
      this.supersedeOpenRequestsForSource(c, nodeId);
      const cr: ChangeRequest = {
        id: randomId('cr'),
        sourceNode: nodeId,
        targetNode: targetId,
        sourceRound: node.round,
        comment: text,
        createdAt: c.now,
        trigger: 'review_changes',
        documents,
        sourceFailureReason: node.failure_reason,
        status: 'open',
        resolvedAt: null,
      };
      c.draft.changeRequests.set(cr.id, cr);
      c.emit(
        'change_request.created',
        node.node_id,
        {
          changeRequestId: cr.id,
          targetNode: targetId,
          comment: text,
          trigger: cr.trigger,
          documents: documents.map((doc) => doc.path),
        },
        node.round,
      );
      this.applyDecision(c, node, def, 'request_changes', text, cr.id);
      c.emit(
        'review.changes_requested',
        node.node_id,
        { comment: text, changeRequestId: cr.id },
        node.round,
      );
      applyRequestChanges(c.engine, nodeId, targetId);
    });
  }

  async reject(nodeId: string, expectedRevision: number, comment?: string): Promise<void> {
    await this.runCommand((c) => {
      const node = this.requireNode(c, nodeId);
      this.assertNodeRevision(node, expectedRevision);
      const def = nodeDef(c.engine, nodeId);
      if (def.pass_method !== 'review') {
        throw preconditionFailed('Reject is only valid for review nodes', {
          pass_method: def.pass_method,
        });
      }
      if (node.status !== 'running' || node.phase !== 'awaiting_review') {
        throw stateConflict('Reject requires a review node awaiting review', {
          status: node.status,
          phase: node.phase,
        });
      }
      this.applyDecision(c, node, def, 'reject', comment);
      c.emit('review.rejected', node.node_id, { comment: comment?.trim() || null }, node.round);
      failNode(c.engine, node, 'rejected');
    });
  }

  async retry(nodeId: string, expectedRevision: number): Promise<void> {
    await this.runCommand((c) => {
      const node = this.requireNode(c, nodeId);
      this.assertNodeRevision(node, expectedRevision);
      if (node.status !== 'failed') {
        throw stateConflict('Retry requires a failed node', { status: node.status });
      }
      const fromRound = node.round;
      c.emit('node.retried', node.node_id, { fromRound, failure_reason: node.failure_reason }, node.round);
      if (beginNewRound(c.engine, node, { reason: 'retry', explicit: true })) {
        activateNode(c.engine, node);
      }
    });
  }

  async reopenImpact(nodeId: string): Promise<ReopenImpact> {
    return this.enqueueSerial(async () => {
      const state = this.requireLoaded();
      if (state.corrupt) {
        throw stateConflict(
          'project configuration is corrupt (workflow digest mismatch); the project is read-only',
        );
      }
      const node = state.nodes.get(nodeId);
      if (!node) throw notFound(`node not found: ${nodeId}`);
      if (node.status !== 'passed') {
        throw stateConflict('only passed nodes can be reopened', { status: node.status });
      }
      const engine = this.makeEngine(state.nodes, () => undefined, this.now());
      const affected = computeReopenImpact(engine, nodeId);
      return {
        nodeId,
        impactToken: this.reopenToken(state.meta.id, state.meta.revision, nodeId, affected),
        affected,
      };
    });
  }

  private reopenToken(
    projectId: string,
    projectRevision: number,
    nodeId: string,
    affected: ReopenedNodePlan[],
  ): string {
    return sha256(JSON.stringify({ projectId, projectRevision, nodeId, affected }));
  }

  async reopen(nodeId: string, expectedRevision: number, impactToken: string): Promise<void> {
    await this.runCommand((c) => {
      const node = this.requireNode(c, nodeId);
      this.assertNodeRevision(node, expectedRevision);
      if (node.status !== 'passed') {
        throw stateConflict('only passed nodes can be reopened', { status: node.status });
      }
      const affected = computeReopenImpact(c.engine, nodeId);
      const token = this.reopenToken(c.draft.meta.id, c.draft.meta.revision, nodeId, affected);
      if (token !== impactToken) {
        throw revisionConflict('reopen impact changed; recompute the impact and confirm again', {
          affected,
        });
      }
      applyReopen(c.engine, nodeId);
    });
  }

  async reworkImpact(nodeId: string): Promise<ReworkImpact> {
    return this.enqueueSerial(async () => {
      const state = this.requireLoaded();
      if (state.corrupt) {
        throw stateConflict(
          'project configuration is corrupt (workflow digest mismatch); the project is read-only',
        );
      }
      const node = state.nodes.get(nodeId);
      if (!node) throw notFound(`node not found: ${nodeId}`);
      const def = state.workflow.nodes.find((candidate) => candidate.id === nodeId);
      if (!def) throw notFound(`node definition not found: ${nodeId}`);
      const engine = this.makeEngine(state.nodes, () => undefined, this.now());
      const { previews } = await this.readReworkDocuments(node, def);
      const ancestorIds = (state.graph.ancestors.get(nodeId) ?? [])
        .filter((id) => id !== nodeId)
        .reverse();
      const configuredDefault = state.workflow.rework[nodeId];
      const defaultTargetNodeId =
        configuredDefault && ancestorIds.includes(configuredDefault)
          ? configuredDefault
          : null;
      const candidates = ancestorIds.map((targetNodeId) => {
        const targetNode = state.nodes.get(targetNodeId);
        const targetDef = state.workflow.nodes.find((candidate) => candidate.id === targetNodeId);
        if (!targetNode || !targetDef) return null;
        const affected = computeReworkImpact(engine, nodeId, targetNodeId);
        return {
          targetNodeId,
          targetNodeTitle: targetDef.title,
          targetStatus: targetNode.status,
          targetRound: targetNode.round,
          affected,
          impactToken: this.reworkToken(
            state.meta.id,
            state.meta.revision,
            nodeId,
            targetNodeId,
            affected,
            previews,
          ),
        };
      }).filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null);
      return {
        originNodeId: nodeId,
        originNodeTitle: def.title,
        originStatus: node.status,
        originRound: node.round,
        defaultTargetNodeId,
        documents: previews,
        candidates,
      };
    });
  }

  async rework(
    originNodeId: string,
    targetNodeId: string,
    expectedRevision: number,
    impactToken: string,
    comment?: string,
  ): Promise<void> {
    const outcome = await this.runCommand(async (c) => {
      const origin = this.requireNode(c, originNodeId);
      this.assertNodeRevision(origin, expectedRevision);
      if (origin.status === 'not_run') {
        throw stateConflict('Rework requires a node that has run', { status: origin.status });
      }
      if (originNodeId === targetNodeId) {
        throw preconditionFailed('rework target must be an ancestor of the origin node', {
          targetNodeId,
        });
      }
      const target = this.requireNode(c, targetNodeId);
      const ancestors = c.engine.graph.ancestors.get(originNodeId) ?? [];
      if (!ancestors.includes(targetNodeId)) {
        throw preconditionFailed('rework target must be an ancestor of the origin node', {
          targetNodeId,
        });
      }
      if (target.status === 'not_run') {
        throw stateConflict('Rework target has not run', { status: target.status });
      }
      const def = nodeDef(c.engine, originNodeId);
      const { documents, previews } = await this.readReworkDocuments(origin, def);
      const affected = computeReworkImpact(c.engine, originNodeId, targetNodeId);
      const token = this.reworkToken(
        c.draft.meta.id,
        c.draft.meta.revision,
        originNodeId,
        targetNodeId,
        affected,
        previews,
      );
      if (token !== impactToken) {
        throw revisionConflict('rework impact changed; recompute the impact and confirm again', {
          affected,
          documents: previews,
        });
      }
      const text = (comment ?? '').trim();
      if (!text && documents.length === 0) {
        throw preconditionFailed(
          'a rework comment or at least one output marked rework_carry is required',
        );
      }

      const attemptIds: string[] = [];
      const closedQuestions: Array<{ id: string; reason: string | null }> = [];
      for (const plan of affected) {
        const node = c.draft.nodes.get(plan.nodeId);
        if (!node?.ai.active_attempt_id) continue;
        const attemptId = node.ai.active_attempt_id;
        attemptIds.push(attemptId);
        const closed = this.closeOpenQuestions(
          c,
          node.node_id,
          'attempt_aborted',
          (question) => question.attempt_id === attemptId,
        );
        for (const question of closed) {
          closedQuestions.push({ id: question.id, reason: question.close_reason });
        }
        c.emit(
          'node.ai.attempt_finished',
          node.node_id,
          {
            attempt: node.ai.attempt,
            status: 'failed',
            code: 'aborted_by_rework',
            attempt_id: attemptId,
          },
          node.round,
        );
      }

      this.supersedeOpenRequestsForSource(c, originNodeId);
      const cr: ChangeRequest = {
        id: randomId('cr'),
        sourceNode: originNodeId,
        targetNode: targetNodeId,
        sourceRound: origin.round,
        comment: text,
        createdAt: c.now,
        trigger: 'manual',
        documents,
        sourceFailureReason: origin.failure_reason,
        status: 'open',
        resolvedAt: null,
      };
      c.draft.changeRequests.set(cr.id, cr);
      c.emit(
        'change_request.created',
        originNodeId,
        {
          changeRequestId: cr.id,
          targetNode: targetNodeId,
          comment: text,
          trigger: cr.trigger,
          documents: documents.map((doc) => doc.path),
        },
        origin.round,
      );
      applyRework(c.engine, originNodeId, targetNodeId);
      return { attemptIds, closedQuestions };
    });
    for (const attemptId of outcome.attemptIds) {
      this.options.attempts.revoke(attemptId);
      this.options.scheduler.abortAttempt?.(attemptId);
    }
    for (const question of outcome.closedQuestions) {
      this.questionBroker.resolve(question.id, {
        status: 'closed',
        reason: question.reason,
      });
    }
  }

  async addComment(nodeId: string, body: string): Promise<Comment> {
    return this.runCommand((c) => {
      const node = this.requireNode(c, nodeId);
      const text = body.trim();
      if (!text) throw preconditionFailed('comment body must not be empty');
      const comment: Comment = {
        id: randomId('cmt'),
        nodeId,
        author: c.draft.meta.owner.id,
        createdAt: c.now,
        body: text,
        status: 'open',
        resolvedAt: null,
      };
      const list = c.draft.comments.get(nodeId) ?? [];
      list.push(comment);
      c.draft.comments.set(nodeId, list);
      c.emit('comment.added', node.node_id, { commentId: comment.id }, node.round);
      return comment;
    });
  }

  async setCommentStatus(
    nodeId: string,
    commentId: string,
    status: 'open' | 'resolved',
  ): Promise<Comment> {
    return this.runCommand((c) => {
      const node = this.requireNode(c, nodeId);
      const list = c.draft.comments.get(nodeId) ?? [];
      const comment = list.find((cm) => cm.id === commentId);
      if (!comment) throw notFound(`comment not found: ${commentId}`);
      if (comment.status !== status) {
        comment.status = status;
        comment.resolvedAt = status === 'resolved' ? c.now : null;
        if (status === 'resolved') {
          c.emit('comment.resolved', node.node_id, { commentId }, node.round);
        }
      }
      return structuredClone(comment);
    });
  }

  private resolveOpenRequestsForSource(c: CommandContext, nodeId: string): void {
    for (const cr of c.draft.changeRequests.values()) {
      if (cr.sourceNode !== nodeId || cr.status !== 'open') continue;
      cr.status = 'resolved';
      cr.resolvedAt = c.now;
      c.emit(
        'change_request.resolved',
        nodeId,
        { changeRequestId: cr.id, reason: 'origin_passed' },
        c.draft.nodes.get(nodeId)?.round,
      );
    }
  }

  private supersedeOpenRequestsForSource(c: CommandContext, nodeId: string): void {
    for (const cr of c.draft.changeRequests.values()) {
      if (cr.sourceNode !== nodeId || cr.status !== 'open') continue;
      cr.status = 'superseded';
      cr.resolvedAt = c.now;
      c.emit(
        'change_request.resolved',
        nodeId,
        { changeRequestId: cr.id, reason: 'superseded' },
        c.draft.nodes.get(nodeId)?.round,
      );
    }
  }

  private async readReworkDocuments(
    node: NodeState,
    def: WorkflowNode,
  ): Promise<{ documents: ReworkDocument[]; previews: ReworkDocumentPreview[] }> {
    const documents: ReworkDocument[] = [];
    const previews: ReworkDocumentPreview[] = [];
    for (const output of def.outputs) {
      if (!output.rework_carry) continue;
      const base = {
        path: output.path,
        required: output.required,
        ...(output.description ? { description: output.description } : {}),
      };
      let abs: string;
      try {
        abs = this.resolveWorkspace(output.path);
      } catch {
        previews.push({ ...base, exists: false });
        continue;
      }
      const st = await fs.lstat(abs).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isFile()) {
        previews.push({ ...base, exists: false });
        continue;
      }
      const buffer = await fs.readFile(abs);
      let content: string;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        if (content.includes('\0')) throw new Error('NUL byte');
      } catch {
        throw preconditionFailed(`rework document is not valid UTF-8 text: ${output.path}`);
      }
      const digest = sha256(buffer);
      documents.push({
        ...base,
        round: node.round,
        sha256: digest,
        bytes: buffer.length,
        content,
      });
      previews.push({
        ...base,
        exists: true,
        bytes: buffer.length,
        sha256: digest,
      });
    }
    return { documents, previews };
  }

  private reworkToken(
    projectId: string,
    projectRevision: number,
    originNodeId: string,
    targetNodeId: string,
    affected: ReworkNodePlan[],
    documents: ReworkDocumentPreview[],
  ): string {
    return sha256(
      JSON.stringify({
        projectId,
        projectRevision,
        originNodeId,
        targetNodeId,
        affected,
        documents,
      }),
    );
  }

  private applyDecision(
    c: CommandContext,
    node: NodeState,
    def: WorkflowNode,
    decision: 'approve' | 'request_changes' | 'reject',
    comment?: string,
    changeRequestId?: string,
  ): void {
    const openComments = (c.draft.comments.get(node.node_id) ?? [])
      .filter((cm) => cm.status === 'open')
      .map((cm) => cm.body);
    node.last_decision = {
      decision,
      round: node.round,
      at: c.now,
      by: c.draft.meta.owner.id,
      ...(comment?.trim() ? { comment: comment.trim() } : {}),
      ...(changeRequestId ? { change_request_id: changeRequestId } : {}),
      references: this.collectReferences(def),
      open_comments: openComments,
    };
    c.records.set(node.node_id, buildRecord(c.draft.meta, def, node));
  }

  private collectReferences(def: WorkflowNode): ContentDigest[] {
    const out: ContentDigest[] = [];
    const seen = new Set<string>();
    const addFile = (rel: string) => {
      if (seen.has(rel)) return;
      seen.add(rel);
      let abs: string;
      try {
        abs = this.resolveWorkspace(rel);
      } catch {
        return;
      }
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        return;
      }
      if (st.isSymbolicLink() || !st.isFile()) return;
      try {
        const buf = readFileSync(abs);
        out.push({ path: rel, sha256: sha256(buf), bytes: buf.length });
      } catch {
        // Reference collection is best-effort metadata.
      }
    };
    const walk = (dirAbs: string, baseRel: string) => {
      let entries: import('node:fs').Dirent[];
      try {
        entries = readdirSync(dirAbs, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const abs = path.join(dirAbs, entry.name);
        const rel = `${baseRel}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(abs, rel);
        } else if (entry.isFile()) {
          addFile(rel);
        }
      }
    };
    for (const io of [...def.inputs, ...def.outputs]) {
      if (io.path.endsWith('/')) {
        const abs = this.resolveWorkspace(io.path);
        let st;
        try {
          st = lstatSync(abs);
        } catch {
          continue;
        }
        if (st.isDirectory() && !st.isSymbolicLink()) {
          walk(abs, io.path.replace(/\/$/, ''));
        }
      } else {
        addFile(io.path);
      }
    }
    return out;
  }

  async onWorkspaceChanged(): Promise<void> {
    await this.runCommand((c) => {
      recheckWaitingInputs(c.engine);
    }, { actor: { kind: 'system', id: 'watcher' } });
  }

  // ---------------------------------------------------------------------------
  // Agent questions
  // ---------------------------------------------------------------------------

  private closeOpenQuestions(
    c: CommandContext,
    nodeId: string,
    reason: AgentQuestionCloseReason,
    filter?: (question: AgentQuestion) => boolean,
  ): AgentQuestion[] {
    const list = c.draft.questions.get(nodeId) ?? [];
    const closed: AgentQuestion[] = [];
    for (const question of list) {
      if (question.status !== 'open') continue;
      if (filter && !filter(question)) continue;
      question.status = 'closed';
      question.closed_at = c.now;
      question.close_reason = reason;
      closed.push(question);
      c.emit(
        'node.ai.question_closed',
        nodeId,
        {
          question_id: question.id,
          attempt_id: question.attempt_id,
          reason,
        },
        question.round,
      );
    }
    return closed;
  }

  private questionCloseReasonForResult(result: AttemptResult): AgentQuestionCloseReason {
    if (result.status === 'succeeded') return 'attempt_ended';
    if (result.status === 'aborted') {
      return result.message?.includes('timeout') ? 'attempt_timeout' : 'attempt_aborted';
    }
    if (result.code === 'timeout') return 'attempt_timeout';
    if (result.code === 'aborted_by_owner') return 'stopped_by_owner';
    if (result.code === 'service_stopping') return 'attempt_aborted';
    return 'attempt_failed';
  }

  async askQuestion(attemptId: string, question: string): Promise<AgentQuestion> {
    const text = question.trim();
    let paused = false;
    try {
      const created = await this.runCommand(
        (c) => {
        if (!text) {
          throw new WorkerToolError('invalid_question', 'question must not be empty');
        }
        if (text.length > QUESTION_TEXT_MAX) {
          throw new WorkerToolError(
            'invalid_question',
            `question must be at most ${QUESTION_TEXT_MAX} characters`,
          );
        }
        const node = [...c.draft.nodes.values()].find(
          (candidate) => candidate.ai.active_attempt_id === attemptId,
        );
        if (!node) {
          throw new WorkerToolError('attempt_inactive', 'attempt is not active');
        }
        if (node.status !== 'running') {
          throw new WorkerToolError(
            'attempt_inactive',
            `attempt is not active while node is ${node.status}`,
          );
        }
        if (node.phase === 'awaiting_answer') {
          throw new WorkerToolError(
            'question_pending',
            'another question for this node is already waiting for an answer',
          );
        }
        if (node.phase !== 'ai_drafting') {
          throw new WorkerToolError(
            'attempt_inactive',
            `attempt is not active while node phase is ${node.phase ?? 'none'}`,
          );
        }
        const def = nodeDef(c.engine, node.node_id);
        if (!def.ai) {
          throw new WorkerToolError('questions_disabled', 'node has no AI worker');
        }
        const level = def.ai.ask_user_level ?? 'off';
        const limit = askUserLevelLimit(level);
        if (level === 'off' || limit <= 0) {
          throw new WorkerToolError(
            'questions_disabled',
            'agent questions are disabled for this node',
          );
        }
        const list = c.draft.questions.get(node.node_id) ?? [];
        const usedThisRound = list.filter((q) => q.round === node.round).length;
        if (usedThisRound >= limit) {
          throw new WorkerToolError(
            'question_limit_reached',
            `agent question limit for this round is ${limit}; ${usedThisRound} already created`,
          );
        }
        const seq = list.reduce((max, q) => Math.max(max, q.seq), 0) + 1;
        const record: AgentQuestion = {
          schema: 'agent-question/v1',
          id: randomId('q'),
          node_id: node.node_id,
          round: node.round,
          attempt_id: attemptId,
          attempt: node.ai.attempt,
          seq,
          question: text,
          status: 'open',
          asked_at: c.now,
          answer: null,
          answered_at: null,
          answered_by: null,
          closed_at: null,
          close_reason: null,
        };
          list.push(record);
          c.draft.questions.set(node.node_id, list);
          setNodePhase(c.engine, node, 'awaiting_answer', null);
          this.options.scheduler.pauseTimeout?.(attemptId);
          paused = true;
          c.emit(
            'node.ai.question_asked',
            node.node_id,
            {
              question_id: record.id,
              attempt_id: attemptId,
              attempt: record.attempt,
              level,
              limit,
              question: text,
            },
            node.round,
          );
          return structuredClone(record);
        },
        { actor: { kind: 'ai', id: 'agent' } },
      );
      return created;
    } catch (error) {
      if (paused) this.options.scheduler.resumeTimeout?.(attemptId);
      throw error;
    }
  }

  async askQuestionAndWait(
    attemptId: string,
    question: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const record = await this.askQuestion(attemptId, question);
    try {
      const outcome = await this.questionBroker.wait(record.id, signal);
      if (outcome.status === 'answered') return outcome.answer;
      throw new WorkerToolError(
        'question_closed',
        `question was closed without an answer${outcome.reason ? ` (${outcome.reason})` : ''}`,
      );
    } catch (error) {
      if (error instanceof WorkerToolError) throw error;
      throw new WorkerToolError(
        'question_aborted',
        `question wait ended: ${(error as Error).message}`,
      );
    }
  }

  async answerQuestion(
    nodeId: string,
    questionId: string,
    expectedRevision: number,
    answer: string,
  ): Promise<AgentQuestion> {
    const text = answer.trim();
    if (!text) throw preconditionFailed('answer must not be empty');
    if (text.length > ANSWER_TEXT_MAX) {
      throw preconditionFailed(`answer must be at most ${ANSWER_TEXT_MAX} characters`);
    }
    const answered = await this.runCommand((c) => {
      const node = this.requireNode(c, nodeId);
      this.assertNodeRevision(node, expectedRevision);
      if (node.status !== 'running' || node.phase !== 'awaiting_answer') {
        throw stateConflict('answer requires a node awaiting an answer', {
          status: node.status,
          phase: node.phase,
        });
      }
      const list = c.draft.questions.get(nodeId) ?? [];
      const question = list.find((q) => q.id === questionId);
      if (!question) throw notFound(`question not found: ${questionId}`);
      if (question.status !== 'open') {
        throw stateConflict('question is not waiting for an answer', {
          status: question.status,
        });
      }
      if (
        !node.ai.active_attempt_id ||
        question.attempt_id !== node.ai.active_attempt_id ||
        question.round !== node.round
      ) {
        throw stateConflict('question does not belong to the active attempt', {
          questionId,
          attemptId: question.attempt_id,
        });
      }
      question.status = 'answered';
      question.answer = text;
      question.answered_at = c.now;
      question.answered_by = c.draft.meta.owner.id;
      question.closed_at = null;
      question.close_reason = null;
      c.draft.questions.set(nodeId, list);
      setNodePhase(c.engine, node, 'ai_drafting', null);
      c.emit(
        'node.ai.question_answered',
        node.node_id,
        {
          question_id: question.id,
          attempt_id: question.attempt_id,
          answer: text,
        },
        node.round,
      );
      return structuredClone(question);
    });
    this.options.scheduler.resumeTimeout?.(answered.attempt_id);
    this.questionBroker.resolve(answered.id, { status: 'answered', answer: text });
    return answered;
  }

  async stopAgent(nodeId: string, expectedRevision: number): Promise<void> {
    const result = await this.runCommand((c) => {
      const node = this.requireNode(c, nodeId);
      this.assertNodeRevision(node, expectedRevision);
      if (node.status !== 'running' || node.phase !== 'awaiting_answer') {
        throw stateConflict('Stop agent requires a node waiting for an answer', {
          status: node.status,
          phase: node.phase,
        });
      }
      const attemptId = node.ai.active_attempt_id;
      if (!attemptId) {
        throw stateConflict('node has no active AI attempt', { status: node.status });
      }
      const closed = this.closeOpenQuestions(
        c,
        node.node_id,
        'stopped_by_owner',
        (question) => question.attempt_id === attemptId,
      );
      node.ai.active_attempt_id = null;
      c.emit(
        'node.ai.attempt_finished',
        node.node_id,
        {
          attempt: node.ai.attempt,
          status: 'failed',
          code: 'aborted_by_owner',
          attempt_id: attemptId,
        },
        node.round,
      );
      c.emit(
        'node.ai.attempt_aborted_by_owner',
        node.node_id,
        {
          attempt_id: attemptId,
          question_ids: closed.map((question) => question.id),
        },
        node.round,
      );
      failNode(c.engine, node, 'aborted_by_owner');
      return {
        attemptId,
        closed: closed.map((question) => ({
          id: question.id,
          reason: question.close_reason,
        })),
      };
    });
    for (const question of result.closed) {
      this.questionBroker.resolve(question.id, {
        status: 'closed',
        reason: question.reason,
      });
    }
    this.options.attempts.revoke(result.attemptId);
    this.options.scheduler.abortAttempt?.(result.attemptId);
  }

  // ---------------------------------------------------------------------------
  // AI attempt preparation and completion
  // ---------------------------------------------------------------------------

  private environment(): Record<string, string> {
    return this.options.resolveEnvironment?.() ?? {};
  }

  /**
   * String initial inputs are JSON files in the workspace. Read the current
   * values from those files so prompt interpolation reflects owner edits.
   */
  private async stringInputVariables(meta: ProjectMeta): Promise<Record<string, string>> {
    const variables: Record<string, string> = {};
    for (const input of meta.string_inputs) {
      try {
        const raw = await fs.readFile(this.resolveWorkspace(input.path), 'utf8');
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value === 'string') variables[key] = value;
        }
      } catch {
        // Missing or malformed files leave their prompt references untouched.
      }
    }
    return variables;
  }

  private async buildTask(
    c: CommandContext,
    node: NodeState,
    def: WorkflowNode,
    attemptNumber: number,
  ): Promise<TaskPackage> {
    const ai = def.ai;
    const worker = automatedWorker(def);
    if (!worker) throw new Error(`node ${def.id} has no worker`);
    const variables = await this.stringInputVariables(c.draft.meta);
    const openCRRecords = [...c.draft.changeRequests.values()]
      .filter((cr) => cr.status === 'open' && cr.targetNode === node.node_id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const openCRs = openCRRecords.map((cr) => ({
      id: cr.id,
      sourceNode: cr.sourceNode,
      comment: cr.comment,
    }));
    const reworkDocuments = openCRRecords.flatMap((cr) =>
      cr.documents.map((doc) => ({
        requestId: cr.id,
        sourceNode: cr.sourceNode,
        sourceRound: cr.sourceRound,
        path: doc.path,
        ...(doc.description ? { description: doc.description } : {}),
        required: doc.required,
        round: doc.round,
        sha256: doc.sha256,
        bytes: doc.bytes,
        content: doc.content,
      })),
    );
    const openComments = (c.draft.comments.get(node.node_id) ?? [])
      .filter((cm) => cm.status === 'open')
      .map((cm) => ({ id: cm.id, body: cm.body }));
    const askUserLevel = ai?.ask_user_level ?? 'off';
    const questionLimit = askUserLevelLimit(askUserLevel);
    const nodeQuestions = c.draft.questions.get(node.node_id) ?? [];
    const questionsUsed = nodeQuestions.filter((q) => q.round === node.round).length;
    const answeredQuestions = nodeQuestions
      .filter((q) => q.status === 'answered' && q.answer !== null)
      .map((q) => ({
        round: q.round,
        attempt: q.attempt,
        question: q.question,
        answer: q.answer as string,
      }));
    const loaded = this.requireLoaded();
    const skills = (ai?.skills ?? []).map((skillId) => {
      const skill = loaded.skills.get(skillId);
      if (!skill) {
        throw new Error(`skill snapshot is missing: ${skillId}`);
      }
      return {
        id: skill.id,
        name: skill.name,
        revision: skill.revision,
        sha256: sha256(skill.instructions),
        instructions: skill.instructions,
      };
    });
    return {
      projectId: c.draft.meta.id,
      projectName: c.draft.meta.name,
      nodeId: node.node_id,
      nodeTitle: def.title,
      round: node.round,
      attempt: attemptNumber,
      passMethod: def.pass_method,
      prompt: ai
        ? renderInitialInputValues(
            renderEnvironmentValues(ai.prompt, this.environment()),
            variables,
          )
        : '',
      variables,
      inputs: def.inputs.map((io) => ({
        path: io.path,
        required: io.required,
        ...(io.description ? { description: io.description } : {}),
      })),
      outputs: def.outputs.map((io) => ({
        path: io.path,
        required: io.required,
        ...(io.description ? { description: io.description } : {}),
      })),
      openChangeRequests: openCRs,
      reworkDocuments,
      openComments,
      askUserLevel,
      questionLimit,
      questionsUsed,
      answeredQuestions,
      skills,
      rules: [
        'Only access declared inputs and declared current artifacts through the workflow tools.',
        'Write every required output as Markdown or plain text to its declared path; do not write undeclared files.',
        'A final chat summary does not replace the required output files.',
        'Do not attempt to approve, reject, or change workflow state; the workflow engine owns state transitions.',
      ],
    };
  }

  async prepareAttempt(nodeId: string, round: number): Promise<AttemptJob | null> {
    return this.runCommand(
      async (c) => {
        const node = c.draft.nodes.get(nodeId);
        if (!node) return null;
        if (node.status !== 'running') return null;
        if (node.phase !== 'ai_drafting') return null;
        if (node.round !== round) return null;
        if (node.ai.active_attempt_id) return null;
        const def = nodeDef(c.engine, nodeId);
        const worker = automatedWorker(def);
        if (!worker) return null;
        const maxAttempts = workerRetries(def) + 1;
        if (node.ai.attempt >= maxAttempts) {
          failNode(c.engine, node, 'ai_retries_exhausted');
          return null;
        }
      const attemptNumber = node.ai.attempt + 1;
        const targetWorker = def.worker ?? 'local';
        const returnPaths = (def.return_paths ?? []).map((item) => item.path);

        let profile: ResolvedAgentProfile;
        if (def.script) {
          profile = {
            id: 'stage-script',
            runtimeId: SCRIPT_RUNTIME_ID,
            options: {
              source: def.script.source,
              env: this.environment(),
            },
            adapterVersion: SCRIPT_ADAPTER_VERSION,
          };
        } else {
          try {
            profile = this.options.resolveAgent(def.ai!, targetWorker);
          } catch (err) {
            node.ai.attempt = attemptNumber;
            c.emit(
              'node.ai.attempt_started',
              node.node_id,
              {
                attempt: attemptNumber,
                max_attempts: maxAttempts,
                agent_id: def.ai!.agent,
                ...(def.ai!.model ? { model: def.ai!.model } : {}),
              },
              node.round,
            );
            c.emit(
              'node.ai.attempt_finished',
              node.node_id,
              {
                attempt: attemptNumber,
                status: 'failed',
                code: 'agent_unavailable',
                detail: String((err as Error).message ?? err),
              },
              node.round,
            );
            if (attemptNumber >= maxAttempts) {
              failNode(c.engine, node, 'ai_retries_exhausted');
            }
            return null;
          }
        }

        const attemptId = randomId('att');
        const attemptDir = path.join(this.progressDir, 'runtime', 'attempts', attemptId);
        const materials = await createAttemptMaterials({
          attemptDir,
          workspaceDir: this.workspaceDir,
          nodeDef: def,
        });
        const task = await this.buildTask(c, node, def, attemptNumber);
        const timeoutMs = workerTimeoutSeconds(def, c.engine.workflow.defaults) * 1000;
        const request: AttemptRequest = {
          attemptId,
          projectId: c.draft.meta.id,
          nodeId,
          round,
          attempt: attemptNumber,
          profile,
          task,
          materials,
          timeoutMs,
        };
        const modelRoute: Record<string, unknown> = {};
        for (const key of ['provider', 'model', 'reasoningEffort', 'maxTokens']) {
          if (profile.options[key] !== undefined) modelRoute[key] = profile.options[key];
        }
        const manifest = {
          schema: 'attempt-manifest/v1',
          attempt_id: attemptId,
          project_id: c.draft.meta.id,
          node_id: node.node_id,
          round: node.round,
          attempt: attemptNumber,
          runtime_id: profile.runtimeId,
          profile_id: profile.id,
          worker_kind: worker.kind,
          adapter_version: profile.adapterVersion ?? null,
          model_route: modelRoute,
          ask_user_level: task.askUserLevel,
          question_limit: task.questionLimit,
          questions_used_before_attempt: task.questionsUsed,
          skills: task.skills.map(({ instructions: _instructions, ...skill }) => skill),
          inputs: def.inputs,
          outputs: def.outputs,
          materials: {
            inputs: materials.inputsDir,
            current: materials.currentDir,
            staging: materials.stagingDir,
          },
          status: 'running',
          started_at: c.now,
        };
        await writeManifest(attemptDir, manifest);

        const { tools } = createAttemptTools({
          attemptDir,
          inputs: def.inputs,
          outputs: def.outputs,
        });
        const token = randomToken();
        node.ai.attempt = attemptNumber;
        node.ai.active_attempt_id = attemptId;
        this.options.attempts.register({
          attemptId,
          projectId: c.draft.meta.id,
          nodeId,
          round,
          token,
          tools,
          active: true,
          createdAt: c.now,
        });
        c.emit(
          'node.ai.attempt_started',
          node.node_id,
          {
            attempt: attemptNumber,
            max_attempts: maxAttempts,
            runtime_id: profile.runtimeId,
            profile_id: profile.id,
            attempt_id: attemptId,
          },
          node.round,
        );
        const runtimeDir = path.join(this.progressDir, 'runtime', profile.runtimeId);
        const job: AttemptJob = {
          attemptId,
          projectId: c.draft.meta.id,
          nodeId,
          round,
          token,
          request,
          tools,
          runtimeDir,
          worker: targetWorker,
          returnPaths,
        };
        return job;
      },
      { actor: { kind: 'system', id: 'scheduler' } },
    );
  }

  private async checkAndCommitOutputs(
    node: NodeState,
    def: WorkflowNode,
    attemptId: string,
  ): Promise<
    | { ok: true; committed: ContentDigest[] }
    | { ok: false; code: 'output_contract_failed' | 'return_path_missing'; reason: string }
  > {
    const attemptDir = path.join(this.progressDir, 'runtime', 'attempts', attemptId);
    const stagingDir = path.join(attemptDir, 'staging');
    const stagingRoot = path.resolve(stagingDir);
    const pending: Array<{ path: string; buffer: Buffer; sha256: string; bytes: number }> = [];
    const isRemote = (def.worker ?? 'local') !== 'local';
    const returnPaths = def.return_paths ?? [];
    for (const output of def.outputs) {
      if (
        isRemote &&
        !output.required &&
        !isReturnPathSelected(returnPaths, output.path)
      ) {
        continue;
      }
      const abs = path.resolve(stagingRoot, output.path);
      if (!abs.startsWith(stagingRoot + path.sep)) {
        return {
          ok: false,
          code: 'output_contract_failed',
          reason: `output path escapes staging: ${output.path}`,
        };
      }
      const st = await fs.lstat(abs).catch(() => null);
      if (!st) {
        if (output.required) {
          return {
            ok: false,
            code: 'output_contract_failed',
            reason: `required output was not written: ${output.path}`,
          };
        }
        continue;
      }
      if (st.isSymbolicLink() || !st.isFile()) {
        return {
          ok: false,
          code: 'output_contract_failed',
          reason: `output is not a regular file: ${output.path}`,
        };
      }
      const buffer = await fs.readFile(abs);
      if (output.required && buffer.length === 0) {
        return {
          ok: false,
          code: 'output_contract_failed',
          reason: `required output is empty: ${output.path}`,
        };
      }
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        if (text.includes('\0')) throw new Error('NUL byte');
      } catch {
        return {
          ok: false,
          code: 'output_contract_failed',
          reason: `output is not valid UTF-8 text: ${output.path}`,
        };
      }
      pending.push({
        path: output.path,
        buffer,
        sha256: sha256(buffer),
        bytes: buffer.length,
      });
    }
    // Remote return paths can also commit explicitly selected extra files and
    // folders. Local execution keeps its historical declared-output contract.
    if (isRemote) {
      const pendingPaths = new Set(pending.map((item) => item.path));
      const addExtraFile = async (relativePath: string) => {
        if (pendingPaths.has(relativePath)) return;
        const abs = path.resolve(stagingRoot, relativePath);
        if (!abs.startsWith(stagingRoot + path.sep)) return;
        const stat = await fs.lstat(abs).catch(() => null);
        if (!stat || stat.isSymbolicLink() || !stat.isFile()) return;
        const buffer = await fs.readFile(abs);
        pending.push({
          path: relativePath,
          buffer,
          sha256: sha256(buffer),
          bytes: buffer.length,
        });
        pendingPaths.add(relativePath);
      };
      const walkExtraFolder = async (relativeFolder: string) => {
        const absDir = path.resolve(stagingRoot, relativeFolder);
        if (absDir !== stagingRoot && !absDir.startsWith(stagingRoot + path.sep)) return;
        const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => []);
        for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
          if (entry.isSymbolicLink()) continue;
          const relativePath = relativeFolder ? `${relativeFolder}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            await walkExtraFolder(relativePath);
          } else if (entry.isFile()) {
            await addExtraFile(relativePath);
          }
        }
      };
      for (const returnPath of returnPaths) {
        const normalized = returnPath.path.replace(/\/+$/, '');
        const abs = path.resolve(stagingRoot, normalized);
        if (!abs.startsWith(stagingRoot + path.sep)) continue;
        const stat = await fs.lstat(abs).catch(() => null);
        if (!stat || stat.isSymbolicLink()) continue;
        if (stat.isFile()) {
          await addExtraFile(normalized);
        } else if (stat.isDirectory()) {
          await walkExtraFolder(normalized);
        }
      }
      for (const returnPath of returnPaths) {
        if (!returnPath.required) continue;
        const normalized = returnPath.path.replace(/\/+$/, '');
        const abs = path.resolve(stagingRoot, normalized);
        if (!abs.startsWith(stagingRoot + path.sep)) {
          return {
            ok: false,
            code: 'return_path_missing',
            reason: `required return path is invalid: ${returnPath.path}`,
          };
        }
        const stat = await fs.lstat(abs).catch(() => null);
        if (!stat || stat.isSymbolicLink()) {
          return {
            ok: false,
            code: 'return_path_missing',
            reason: `required return path does not exist in the returned content: ${returnPath.path}`,
          };
        }
      }
    }
    for (const item of pending) {
      await atomicWrite(this.resolveWorkspace(item.path), item.buffer);
    }
    return {
      ok: true,
      committed: pending.map(({ path: p, sha256: digest, bytes }) => ({
        path: p,
        sha256: digest,
        bytes,
      })),
    };
  }

  async finishAttempt(attemptId: string, result: AttemptResult): Promise<void> {
    this.options.attempts.revoke(attemptId);
    const attemptDir = path.join(this.progressDir, 'runtime', 'attempts', attemptId);
    let closedQuestions: Array<{ id: string; reason: string | null }> = [];
    try {
      closedQuestions = await this.runCommand(
        async (c) => {
          const node = [...c.draft.nodes.values()].find(
            (n) => n.ai.active_attempt_id === attemptId,
          );
          if (!node) return [];
          const def = nodeDef(c.engine, node.node_id);
          const attemptNumber = node.ai.attempt;
          const maxAttempts = workerRetries(def) + 1;
          node.ai.active_attempt_id = null;
          if (
            node.status !== 'running' ||
            (node.phase !== 'ai_drafting' && node.phase !== 'awaiting_answer')
          ) {
            const closed = this.closeOpenQuestions(
              c,
              node.node_id,
              'attempt_aborted',
              (question) => question.attempt_id === attemptId,
            );
            c.emit(
              'node.ai.attempt_finished',
              node.node_id,
              {
                attempt: attemptNumber,
                status: 'failed',
                code: 'attempt_abandoned',
                attempt_id: attemptId,
              },
              node.round,
            );
            return closed.map((question) => ({
              id: question.id,
              reason: question.close_reason,
            }));
          }
          const closeReason = this.questionCloseReasonForResult(result);
          const closed = this.closeOpenQuestions(
            c,
            node.node_id,
            closeReason,
            (question) => question.attempt_id === attemptId,
          );
          if (node.phase === 'awaiting_answer') {
            setNodePhase(c.engine, node, 'ai_drafting', null);
          }
          let failure: { code: string; detail?: string } | null = null;
          if (result.status === 'succeeded') {
            const contract = await this.checkAndCommitOutputs(node, def, attemptId);
            if (contract.ok) {
              node.ai.completed_round = node.round;
              c.emit(
                'node.ai.attempt_finished',
                node.node_id,
                {
                  attempt: attemptNumber,
                  status: 'succeeded',
                  attempt_id: attemptId,
                  ...(result.summary ? { summary: result.summary } : {}),
                  ...(result.sessionRef ? { session_ref: result.sessionRef } : {}),
                },
                node.round,
              );
              if (contract.committed.length > 0) {
                c.emit(
                  'node.outputs_committed',
                  node.node_id,
                  { outputs: contract.committed },
                  node.round,
                );
              }
              if (def.pass_method === 'ai_ready') {
                passNode(c.engine, node, 'ai_ready', { attempt: attemptNumber });
                this.resolveOpenRequestsForSource(c, node.node_id);
              } else if (def.pass_method === 'review') {
                setNodePhase(c.engine, node, 'awaiting_review', null);
              } else {
                setNodePhase(c.engine, node, 'human_work', null);
              }
            } else {
              failure = { code: contract.code, detail: contract.reason };
            }
          } else if (result.status === 'aborted') {
            failure = {
              code: result.message?.includes('timeout') ? 'timeout' : 'aborted',
              ...(result.message ? { detail: result.message } : {}),
            };
          } else {
            failure = {
              code: result.code || 'agent_error',
              ...(result.message ? { detail: result.message } : {}),
            };
          }
          if (failure) {
            c.emit(
              'node.ai.attempt_finished',
              node.node_id,
              {
                attempt: attemptNumber,
                status: 'failed',
                code: failure.code,
                ...(failure.detail ? { detail: failure.detail } : {}),
                attempt_id: attemptId,
              },
              node.round,
            );
            if (attemptNumber >= maxAttempts) {
              failNode(c.engine, node, 'ai_retries_exhausted');
            }
          }
          return closed.map((question) => ({
            id: question.id,
            reason: question.close_reason,
          }));
        },
        { actor: { kind: 'ai', id: 'agent' } },
      );
    } finally {
      for (const question of closedQuestions) {
        this.questionBroker.resolve(question.id, {
          status: 'closed',
          reason: question.reason,
        });
      }
      await this.updateManifestAfterFinish(attemptId, result).catch(() => undefined);
      await cleanupAttemptMaterials(attemptDir).catch(() => undefined);
      this.options.attempts.remove(attemptId);
    }
  }

  private async updateManifestAfterFinish(
    attemptId: string,
    result: AttemptResult,
  ): Promise<void> {
    const manifestPath = path.join(
      this.progressDir,
      'runtime',
      'attempts',
      attemptId,
      'manifest.json',
    );
    const manifest = await readJson<Record<string, unknown>>(manifestPath).catch(() => null);
    if (!manifest) return;
    manifest.status = result.status === 'succeeded' ? 'succeeded' : 'failed';
    manifest.finished_at = this.now();
    if (result.status === 'succeeded') {
      if (result.summary) manifest.summary = result.summary;
      if (result.sessionRef) manifest.session_ref = result.sessionRef;
    } else if (result.status === 'failed') {
      manifest.failure_code = result.code;
      manifest.failure_message = result.message;
    } else {
      manifest.failure_code = 'aborted';
      if (result.message) manifest.failure_message = result.message;
    }
    await writeManifest(path.dirname(manifestPath), manifest);
  }
}
