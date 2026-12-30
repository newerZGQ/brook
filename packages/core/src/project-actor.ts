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
  commentSchema,
  coordinatorDecisionSchema,
  loopStateFileSchema,
  nodeStateSchema,
  projectSchema,
  projectWorkflowSchema,
  skillSchema,
  type AgentQuestion,
  type AgentQuestionCloseReason,
  type AiSpec,
  type Comment,
  type ContentDigest,
  type CoordinatorDecision,
  type EventActor,
  type EventType,
  type InboxFile,
  type WorkflowNode,
  type NodeState,
  type ProjectEvent,
  type ProjectMeta,
  type ProjectStatus,
  type SseEvent,
  type ProjectWorkflow,
  type Skill,
} from '@brook/contracts';
import type {
  AttemptRequest,
  AttemptResult,
  AttemptWritableRoot,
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
  type WorkflowGraphInfo,
} from './workflow.js';
import {
  applyRetry,
  advanceLoops,
  failNode,
  nodeDef,
  passNode,
  setNodePhase,
  startProjectNodes,
  type EngineContext,
} from './state-machine.js';
import {
  coordinatorForNode,
  coordinatorMaxCalls,
  coordinatorRetryBlockedBy,
  coordinatorTimeoutMs,
  coordinatorTokenLimit,
  segmentOfNode,
} from './coordinator.js';
import {
  deriveLoopRuntime,
  loopConfigForSegment,
  loopRuntimeForSegment,
  loopSegments,
  loopStateFile,
  normalizeProjectLoops,
  type LoopSegmentRuntime,
} from './loops.js';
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
import { TRANSFER_ADAPTER_VERSION, TRANSFER_RUNTIME_ID } from './transfer.js';
import {
  automatedWorker,
  renderEnvironmentValues,
  renderParameterValues,
  workerTimeoutSeconds,
} from './worker.js';

export interface ProjectActorOptions {
  dir: string;
  scheduler: AttemptEnqueuer;
  attempts: AttemptRegistry;
  resolveAgent: (ai: AiSpec, targetWorker?: string) => ResolvedAgentProfile;
  /** Owner-configured environment for script workers and AI prompts. */
  resolveEnvironment?: () => Record<string, string>;
  /** Owner-configured absolute directories local node attempts may also write to. */
  resolveWritableRoots?: () => AttemptWritableRoot[];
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
  loops: LoopSegmentRuntime[];
  comments: Record<string, Comment[]>;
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
  loops: Map<string, LoopSegmentRuntime>;
  comments: Map<string, Comment[]>;
  questions: Map<string, AgentQuestion[]>;
  skills: Map<string, Skill>;
  lastSeq: number;
  inbox: InboxFile;
  corrupt: boolean;
}

interface DraftState {
  meta: ProjectMeta;
  nodes: Map<string, NodeState>;
  loops: Map<string, LoopSegmentRuntime>;
  comments: Map<string, Comment[]>;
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
  private readonly coordinatorDecisions = new Map<string, CoordinatorDecision>();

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
      const activeCoordinators = [...state.nodes.values()].filter(
        (n) => n.coordinator.active_attempt_id,
      );
      if (activeNodes.length > 0 || activeCoordinators.length > 0) {
        await this.runCommand(
          (c) => {
            for (const def of state.workflow.nodes) {
              const node = c.draft.nodes.get(def.id);
              if (!node) continue;
              const attemptId = node.ai.active_attempt_id;
              if (attemptId) {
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
                    attempt: node.ai.attempt,
                    status: 'failed',
                    code: 'agent_lost_on_restart',
                    attempt_id: attemptId,
                  },
                  node.round,
                );
                failNode(c.engine, node, 'agent_failed');
              }
              const coordinatorAttemptId = node.coordinator.active_attempt_id;
              if (coordinatorAttemptId) {
                node.coordinator.active_attempt_id = null;
                node.coordinator.last_error = {
                  code: 'coordinator_lost_on_restart',
                  message: 'coordinator attempt was lost on service restart',
                  at: c.now,
                  attempt_id: coordinatorAttemptId,
                };
                c.emit(
                  'coordinator.failed',
                  node.node_id,
                  {
                    attempt_id: coordinatorAttemptId,
                    code: 'coordinator_lost_on_restart',
                    message: 'coordinator attempt was lost on service restart',
                  },
                  node.round,
                );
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

  /**
   * Stop a running workflow-level loop immediately. Active attempts are
   * aborted, running nodes fail with `loop_stopped`, and the loop will not
   * advance or release its handoffs. An owner retry in the same segment
   * resumes the current iteration and clears the stop.
   */
  async stopLoop(segment: string, expectedRevision: number): Promise<void> {
    const outcome = await this.runCommand((c) => {
      if (c.draft.meta.revision !== expectedRevision) {
        throw revisionConflict('project revision mismatch', {
          expected: expectedRevision,
          actual: c.draft.meta.revision,
        });
      }
      const loop = c.draft.loops.get(segment);
      if (!loop) throw notFound(`workflow segment not found: ${segment}`);
      if (loop.count <= 1) {
        throw stateConflict('this workflow segment is not configured to loop');
      }
      if (loop.status !== 'running') {
        throw stateConflict('only a running workflow loop can be stopped', {
          status: loop.status,
        });
      }
      const nodeAttemptIds: string[] = [];
      const coordinatorAttemptIds: string[] = [];
      const closedQuestions: Array<{ id: string; reason: string | null }> = [];
      const defs = c.engine.workflow.nodes.filter(
        (def) => segmentOfNode(def) === segment,
      );
      const stoppedIteration = loop.iteration;

      for (const def of defs) {
        const node = c.draft.nodes.get(def.id);
        if (!node) continue;
        const attemptId = node.ai.active_attempt_id;
        if (attemptId) {
          const closed = this.closeOpenQuestions(
            c,
            node.node_id,
            'stopped_by_owner',
            (question) => question.attempt_id === attemptId,
          );
          for (const question of closed) {
            closedQuestions.push({ id: question.id, reason: question.close_reason });
          }
          node.ai.active_attempt_id = null;
          nodeAttemptIds.push(attemptId);
          c.emit(
            'node.ai.attempt_finished',
            node.node_id,
            {
              attempt: node.ai.attempt,
              status: 'failed',
              code: 'loop_stopped',
              attempt_id: attemptId,
            },
            node.round,
          );
        }
        const coordinatorAttemptId = node.coordinator.active_attempt_id;
        if (coordinatorAttemptId) {
          node.coordinator.active_attempt_id = null;
          coordinatorAttemptIds.push(coordinatorAttemptId);
          c.emit(
            'coordinator.failed',
            node.node_id,
            {
              attempt_id: coordinatorAttemptId,
              code: 'loop_stopped',
              message: 'coordinator attempt was stopped by the owner',
            },
            node.round,
          );
        }
        if (node.status === 'running') {
          failNode(c.engine, node, 'loop_stopped');
        }
        const remaining = this.closeOpenQuestions(c, node.node_id, 'stopped_by_owner');
        for (const question of remaining) {
          closedQuestions.push({ id: question.id, reason: question.close_reason });
        }
      }

      loop.status = 'failed';
      loop.failure_reason = 'loop_stopped';
      loop.updated_at = c.now;
      c.emit('loop.stopped', undefined, {
        segment,
        iteration: stoppedIteration,
        count: loop.count,
      });
      return { nodeAttemptIds, coordinatorAttemptIds, closedQuestions };
    });
    this.completeRetryAbort(outcome);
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
    workflow = normalizeProjectLoops(workflow);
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

    let loopState: ReturnType<typeof loopStateFileSchema.parse> | null = null;
    try {
      const raw = await fs.readFile(path.join(this.progressDir, 'loops.yaml'), 'utf8');
      loopState = loopStateFileSchema.parse(YAML.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new AppError(
          'internal_error',
          `loop state is invalid: ${(err as Error).message}`,
          undefined,
          500,
        );
      }
    }
    const loops = new Map<string, LoopSegmentRuntime>();
    for (const segment of loopSegments(workflow)) {
      const config = loopConfigForSegment(workflow, segment);
      const existing = loopState?.segments.find((item) => item.segment === segment);
      if (existing) {
        loops.set(segment, {
          ...existing,
          count: config?.count ?? 1,
          ...(config?.budget ? { budget: config.budget } : {}),
        });
      } else {
        loops.set(segment, deriveLoopRuntime(workflow, nodes, segment, config, now));
      }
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
      loops,
      comments,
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
      loops: new Map(
        [...state.loops].map(([id, loop]) => [id, structuredClone(loop)]),
      ),
      comments: new Map([...state.comments].map(([id, list]) => [id, structuredClone(list)])),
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
      loops: this.requireLoaded().loops,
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
      engine.loops = draft.loops;
      const ctx: CommandContext = { commandId, actor, now, draft, engine, records, emit };
      const result = await fn(ctx);
      advanceLoops(engine);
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

    const previousLoopState = loopStateFile(state.workflow, state.loops, info.at);
    const nextLoopState = loopStateFile(state.workflow, draft.loops, info.at);
    if (JSON.stringify(previousLoopState) !== JSON.stringify(nextLoopState)) {
      changed = true;
      files.push({ path: 'progress/loops.yaml', content: toYaml(nextLoopState) });
    }

    for (const [id, list] of draft.comments) {
      const old = state.comments.get(id) ?? [];
      if (JSON.stringify(old) !== JSON.stringify(list)) {
        changed = true;
        files.push({ path: `progress/comments/${id}.json`, content: toJson(list) });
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
    state.loops = draft.loops;
    state.comments = draft.comments;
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
    if (info.workspaceChanged) {
      sse({ type: 'workspace.changed', projectId });
    }
    sse({ type: 'inbox.changed', projectId });
    if (
      info.events.some(
        (e) => e.type.startsWith('node.ai.') || e.type.startsWith('coordinator.'),
      )
    ) {
      sse({ type: 'attempt.changed', projectId });
    }
    this.enqueuePendingAi();
    this.enqueueCoordinatorsForEvents(info.events);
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

  private enqueueCoordinatorsForEvents(events: ProjectEvent[]): void {
    for (const event of events) {
      if (event.type !== 'node.failed' || !event.nodeId) continue;
      this.enqueueCoordinatorIfEligible(event.nodeId);
    }
  }

  private enqueueCoordinatorIfEligible(nodeId: string): void {
    const state = this.state;
    if (!state || state.corrupt) return;
    const node = state.nodes.get(nodeId);
    const def = state.workflow.nodes.find((candidate) => candidate.id === nodeId);
    if (!node || !def || node.status !== 'failed') return;
    const loop = state.loops.get(segmentOfNode(def));
    if (loop?.status === 'failed') return;
    if (
      loop?.budget?.max_calls !== undefined &&
      loop.coordinator_calls >= loop.budget.max_calls
    ) {
      return;
    }
    if (
      loop?.budget?.max_tokens !== undefined &&
      loop.coordinator_tokens >= loop.budget.max_tokens
    ) {
      return;
    }
    if (node.coordinator.active_attempt_id) return;
    const coordinator = coordinatorForNode(state.workflow, def);
    if (!coordinator) return;
    if (node.coordinator.calls >= coordinatorMaxCalls(coordinator)) return;
    const tokenLimit = coordinatorTokenLimit(coordinator);
    if (tokenLimit !== undefined && node.coordinator.tokens >= tokenLimit) return;
    this.options.scheduler.enqueueCoordinator(state.meta.id, nodeId);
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
      loops: loopSegments(state.workflow).map((segment) => {
        const loop = state.loops.get(segment);
        return structuredClone(
          loop ?? loopRuntimeForSegment(segment, loopConfigForSegment(state.workflow, segment), this.now()),
        );
      }),
      comments: Object.fromEntries(
        [...state.comments].map(([id, list]) => [id, structuredClone(list)]),
      ),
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
        node.phase === 'waiting_for_worker'
      ) {
        throw stateConflict('Submit is not available while AI is running', {
          phase: node.phase,
        });
      }
      if ((def.worker ?? 'local') === 'local') {
        if (!c.engine.probe.inputsSatisfied(def)) {
          throw preconditionFailed('required inputs are missing');
        }
      }
      passNode(c.engine, node, 'owner_submit');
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
      if ((def.worker ?? 'local') === 'local') {
        if (!c.engine.probe.inputsSatisfied(def)) {
          throw preconditionFailed('required inputs are missing');
        }
      }
      this.applyDecision(c, node, def, 'approve', comment);
      c.emit('review.approved', node.node_id, { comment: comment?.trim() || null }, node.round);
      passNode(c.engine, node, 'owner', { decision: 'approve' });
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

  async retry(nodeId: string, expectedRevision: number, note?: string): Promise<void> {
    const outcome = await this.runCommand((c) => {
      const node = this.requireNode(c, nodeId);
      this.assertNodeRevision(node, expectedRevision);
      if (node.status === 'not_run') {
        throw stateConflict('Retry requires a node that has already run', {
          status: node.status,
        });
      }
      if (node.status === 'running') {
        throw stateConflict('Stop the running node before retrying it', {
          status: node.status,
          phase: node.phase,
        });
      }
      const affected = c.engine.graph.downstream.get(nodeId) ?? [nodeId];
      const abort = this.detachRetryAttempts(c, affected);
      applyRetry(c.engine, nodeId, {
        by: 'owner',
        note,
        resetCoordinatorBudget: true,
      });
      return abort;
    });
    this.completeRetryAbort(outcome);
  }

  /**
   * Capture running attempts and open questions under nodes that a retry will
   * reset. The caller aborts them after the state command commits.
   */
  private detachRetryAttempts(
    c: CommandContext,
    affectedIds: string[],
  ): {
    nodeAttemptIds: string[];
    coordinatorAttemptIds: string[];
    closedQuestions: Array<{ id: string; reason: string | null }>;
  } {
    const nodeAttemptIds: string[] = [];
    const coordinatorAttemptIds: string[] = [];
    const closedQuestions: Array<{ id: string; reason: string | null }> = [];
    for (const id of affectedIds) {
      const node = c.draft.nodes.get(id);
      if (!node) continue;
      const attemptId = node.ai.active_attempt_id;
      if (attemptId) {
        nodeAttemptIds.push(attemptId);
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
            code: 'aborted_by_retry',
            attempt_id: attemptId,
          },
          node.round,
        );
      }
      const coordinatorAttemptId = node.coordinator.active_attempt_id;
      if (coordinatorAttemptId) {
        coordinatorAttemptIds.push(coordinatorAttemptId);
        c.emit(
          'coordinator.failed',
          node.node_id,
          {
            attempt_id: coordinatorAttemptId,
            code: 'aborted_by_retry',
            message: 'coordinator attempt was superseded by a retry',
          },
          node.round,
        );
      }
    }
    return { nodeAttemptIds, coordinatorAttemptIds, closedQuestions };
  }

  private completeRetryAbort(outcome: {
    nodeAttemptIds: string[];
    coordinatorAttemptIds: string[];
    closedQuestions: Array<{ id: string; reason: string | null }>;
  }): void {
    for (const attemptId of outcome.nodeAttemptIds) {
      this.options.attempts.revoke(attemptId);
      this.options.scheduler.abortAttempt?.(attemptId);
    }
    for (const attemptId of outcome.coordinatorAttemptIds) {
      this.options.attempts.revoke(attemptId);
      this.options.scheduler.abortAttempt?.(attemptId);
      this.coordinatorDecisions.delete(attemptId);
    }
    for (const question of outcome.closedQuestions) {
      this.questionBroker.resolve(question.id, {
        status: 'closed',
        reason: question.reason,
      });
    }
  }

  async triggerCoordinator(nodeId: string, expectedRevision: number): Promise<void> {
    await this.enqueueSerial(async () => {
      const state = this.requireLoaded();
      if (state.corrupt) {
        throw stateConflict(
          'project configuration is corrupt (workflow digest mismatch); the project is read-only',
        );
      }
      const node = state.nodes.get(nodeId);
      if (!node) throw notFound(`node not found: ${nodeId}`);
      if (node.revision !== expectedRevision) {
        throw revisionConflict('node revision mismatch', {
          expected: expectedRevision,
          actual: node.revision,
        });
      }
      if (node.status !== 'failed') {
        throw stateConflict('Coordinator can only be asked about a failed node', {
          status: node.status,
        });
      }
      if (node.coordinator.active_attempt_id) {
        throw stateConflict('A coordinator attempt is already running for this node');
      }
      const def = state.workflow.nodes.find((candidate) => candidate.id === nodeId);
      if (!def) throw notFound(`node definition not found: ${nodeId}`);
      const coordinator = coordinatorForNode(state.workflow, def);
      if (!coordinator) throw stateConflict('this workflow has no coordinator');
      const loop = state.loops.get(segmentOfNode(def));
      if (loop?.status === 'failed') {
        throw stateConflict('this workflow loop was stopped', {
          segment: loop.segment,
          failure_reason: loop.failure_reason,
        });
      }
      if (
        loop?.budget?.max_calls !== undefined &&
        loop.coordinator_calls >= loop.budget.max_calls
      ) {
        throw stateConflict('the workflow loop coordinator call budget is exhausted', {
          calls: loop.coordinator_calls,
          max_calls: loop.budget.max_calls,
        });
      }
      if (
        loop?.budget?.max_tokens !== undefined &&
        loop.coordinator_tokens >= loop.budget.max_tokens
      ) {
        throw stateConflict('the workflow loop coordinator token budget is exhausted', {
          tokens: loop.coordinator_tokens,
          max_tokens: loop.budget.max_tokens,
        });
      }
      const maxCalls = coordinatorMaxCalls(coordinator);
      const maxTokens = coordinatorTokenLimit(coordinator);
      if (
        node.coordinator.calls >= maxCalls ||
        (maxTokens !== undefined && node.coordinator.tokens >= maxTokens)
      ) {
        throw stateConflict('the coordinator budget for this node is exhausted', {
          calls: node.coordinator.calls,
          max_calls: maxCalls,
          tokens: node.coordinator.tokens,
          max_tokens: maxTokens ?? null,
        });
      }
      this.options.scheduler.enqueueCoordinator(state.meta.id, nodeId);
    });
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

  private applyDecision(
    c: CommandContext,
    node: NodeState,
    def: WorkflowNode,
    decision: 'approve' | 'reject',
    comment?: string,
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
    for (const io of def.inputs) {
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

  private async stringParameterValues(def: WorkflowNode): Promise<Record<string, string>> {
    if (!def.string_params) return {};
    try {
      const raw = await fs.readFile(this.resolveWorkspace(def.string_params.path), 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const values: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === 'string') values[key] = value;
      }
      return values;
    } catch {
      return {};
    }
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
    const parameterValues = await this.stringParameterValues(def);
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
    const loop = c.draft.loops.get(segmentOfNode(def));
    const loopInfo =
      loop && loop.count > 1
        ? { segment: loop.segment, iteration: loop.iteration, count: loop.count }
        : undefined;
    return {
      role: 'node' as const,
      projectId: c.draft.meta.id,
      projectName: c.draft.meta.name,
      nodeId: node.node_id,
      nodeTitle: def.title,
      round: node.round,
      attempt: attemptNumber,
      ...(loopInfo ? { loop: loopInfo } : {}),
      passMethod: def.pass_method,
      prompt: (() => {
        if (!ai) return '';
        const base = renderParameterValues(
          renderEnvironmentValues(ai.prompt, this.environment()),
          parameterValues,
        );
        const note = node.retry_note?.trim();
        return note ? `${base}\n\n## Recovery instruction\n${note}` : base;
      })(),
      inputs: def.inputs.map((io) => ({
        path: io.path,
        required: io.required,
        ...(io.description ? { description: io.description } : {}),
      })),
      outputs: def.outputs.map((output) => ({
        path: output.path,
        ...(output.description ? { description: output.description } : {}),
      })),
      openComments,
      askUserLevel,
      questionLimit,
      questionsUsed,
      answeredQuestions,
      skills,
      rules: [
        'Work inside the workspace and any additional writable directories configured for the attempt. Workspace files may be read or written; records/ is system-managed and read-only.',
        'The stage prompt names the files to create or modify; a final chat summary does not replace workspace changes.',
        'Declared inputs are workspace paths this node expects; the stage prompt says whether an input should be modified.',
        'Do not attempt to approve, reject, or change workflow state; the workflow engine owns state transitions.',
      ],
      ...(def.push
        ? {
            transfer: {
              kind: 'push' as const,
              source: def.push.source,
              target: def.push.target,
            },
          }
        : {}),
      ...(def.pull
        ? {
            transfer: {
              kind: 'pull' as const,
              source: def.pull.source,
              target: def.pull.target,
            },
          }
        : {}),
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
        const attemptNumber = node.ai.attempt + 1;
        const targetWorker = def.worker ?? 'local';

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
        } else if (def.push || def.pull) {
          profile = {
            id: 'stage-transfer',
            runtimeId: TRANSFER_RUNTIME_ID,
            options: {},
            adapterVersion: TRANSFER_ADAPTER_VERSION,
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
            failNode(c.engine, node, 'agent_failed');
            return null;
          }
        }

        const attemptId = randomId('att');
        const attemptDir = path.join(this.progressDir, 'runtime', 'attempts', attemptId);
        const materials = await createAttemptMaterials({
          attemptDir,
          workspaceDir: this.workspaceDir,
        });
        const task = await this.buildTask(c, node, def, attemptNumber);
        const retryNote = node.retry_note;
        const timeoutMs = workerTimeoutSeconds(def) * 1000;
        const localWritableRoots: AttemptWritableRoot[] =
          targetWorker === 'local' ? [...(this.options.resolveWritableRoots?.() ?? [])] : [];
        const request: AttemptRequest = {
          attemptId,
          projectId: c.draft.meta.id,
          nodeId,
          round,
          attempt: attemptNumber,
          profile,
          task,
          materials,
          ...(localWritableRoots.length > 0 ? { writableRoots: localWritableRoots } : {}),
          timeoutMs,
        };
        const modelRoute: Record<string, unknown> = {};
        for (const key of ['provider', 'model', 'reasoningEffort', 'maxTokens']) {
          if (profile.options[key] !== undefined) modelRoute[key] = profile.options[key];
        }
        const manifest = {
          schema: 'attempt-manifest/v1',
          role: 'node',
          attempt_id: attemptId,
          project_id: c.draft.meta.id,
          node_id: node.node_id,
          round: node.round,
          attempt: attemptNumber,
          ...(task.loop ? { loop: task.loop } : {}),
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
          ...(retryNote ? { retry_note: retryNote } : {}),
        };
        await writeManifest(attemptDir, manifest);

        const { tools } = createAttemptTools({
          workspaceDir: this.workspaceDir,
          inputs: def.inputs,
        });
        const token = randomToken();
        node.ai.attempt = attemptNumber;
        node.ai.active_attempt_id = attemptId;
        if (def.ai && node.retry_note) node.retry_note = null;
        const transferContext =
          worker.kind === 'push' || worker.kind === 'pull'
            ? {
                kind: worker.kind,
                source: worker.spec.source,
                target: worker.spec.target,
                workspaceDir: this.workspaceDir,
              }
            : undefined;
        this.options.attempts.register({
          attemptId,
          role: 'node',
          projectId: c.draft.meta.id,
          nodeId,
          round,
          token,
          tools,
          ...(transferContext ? { transfer: transferContext } : {}),
          active: true,
          createdAt: c.now,
        });
        c.emit(
          'node.ai.attempt_started',
          node.node_id,
          {
            attempt: attemptNumber,
            runtime_id: profile.runtimeId,
            profile_id: profile.id,
            attempt_id: attemptId,
          },
          node.round,
        );
        const runtimeDir = path.join(this.progressDir, 'runtime', profile.runtimeId);
        const job: AttemptJob = {
          role: 'node',
          attemptId,
          projectId: c.draft.meta.id,
          nodeId,
          round,
          token,
          request,
          tools,
          runtimeDir,
          worker: targetWorker,
        };
        return job;
      },
      { actor: { kind: 'system', id: 'scheduler' } },
    );
  }

  // ---------------------------------------------------------------------------
  // Workflow coordinator
  // ---------------------------------------------------------------------------

  /**
   * Record the decision submitted by the active coordinator attempt. The
   * decision is applied only after the attempt finishes so a later tool call
   * can never race a partially applied state change.
   */
  async recordCoordinatorDecision(
    attemptId: string,
    input: CoordinatorDecision,
  ): Promise<void> {
    const decision = coordinatorDecisionSchema.parse(input);
    await this.enqueueSerial(async () => {
      const state = this.requireLoaded();
      const node = [...state.nodes.values()].find(
        (candidate) => candidate.coordinator.active_attempt_id === attemptId,
      );
      if (!node) {
        throw stateConflict('coordinator attempt is not active');
      }
      if (this.coordinatorDecisions.has(attemptId)) {
        throw stateConflict('this coordinator attempt has already submitted a decision');
      }
      this.coordinatorDecisions.set(attemptId, decision);
    });
  }

  private async readNodeAttemptManifests(
    nodeId: string,
  ): Promise<Array<Record<string, unknown>>> {
    const attemptsDir = path.join(this.progressDir, 'runtime', 'attempts');
    let names: string[];
    try {
      names = await fs.readdir(attemptsDir);
    } catch {
      return [];
    }
    const manifests: Array<Record<string, unknown>> = [];
    for (const name of names) {
      try {
        const raw = await fs.readFile(path.join(attemptsDir, name, 'manifest.json'), 'utf8');
        const manifest = JSON.parse(raw) as Record<string, unknown>;
        if (manifest.node_id !== nodeId) continue;
        if (manifest.role === 'coordinator') continue;
        manifests.push(manifest);
      } catch {
        // Ignore incomplete attempt directories.
      }
    }
    manifests.sort((a, b) =>
      String(b.started_at ?? '').localeCompare(String(a.started_at ?? '')),
    );
    return manifests.slice(0, 5);
  }

  private async buildCoordinatorTask(
    c: CommandContext,
    triggerNodeId: string,
    node: NodeState,
    def: WorkflowNode,
    coordinator: NonNullable<
      ReturnType<typeof coordinatorForNode>
    >,
    call: number,
  ): Promise<TaskPackage> {
    const segment = segmentOfNode(def);
    const segmentNodes = c.engine.workflow.nodes.filter(
      (candidate) => segmentOfNode(candidate) === segment,
    );
    const goals = [coordinator.goal, c.engine.workflow.description]
      .map((value) => value?.trim())
      .filter((value): value is string => Boolean(value));
    const lines: string[] = [];
    lines.push(`Workflow: ${c.engine.workflow.name}`);
    lines.push(`Workflow goal: ${goals[0] ?? '(not specified)'}`);
    if (goals.length > 1) {
      lines.push(`Project goal: ${goals[1]}`);
    }
    lines.push(`Workflow segment: ${segment}`);
    const loop = c.draft.loops.get(segment);
    if (loop && loop.count > 1) {
      lines.push(
        `Workflow loop: iteration ${loop.iteration} of ${loop.count}${loop.status === 'failed' ? ' (stopped)' : ''}`,
      );
      if (loop.budget?.max_calls !== undefined) {
        lines.push(
          `Loop coordinator calls used: ${loop.coordinator_calls} of ${loop.budget.max_calls}`,
        );
      }
      if (loop.budget?.max_tokens !== undefined) {
        lines.push(
          `Loop coordinator tokens used: ${loop.coordinator_tokens} of ${loop.budget.max_tokens}`,
        );
      }
    }
    lines.push(`Coordinator call: ${call} of ${coordinatorMaxCalls(coordinator)} for trigger node "${triggerNodeId}"`);
    lines.push('');
    lines.push('## Coordinator instructions');
    lines.push('');
    lines.push(coordinator.prompt.trim());
    lines.push('');
    lines.push('## Triggering failure');
    lines.push('');
    lines.push(`- Node: ${node.node_id} — ${def.title}`);
    lines.push(`- Round: ${node.round}`);
    lines.push(`- Failure reason: ${node.failure_reason ?? '(unknown)'}`);
    lines.push(`- Coordinator calls used for this failure: ${node.coordinator.calls}`);
    if (coordinatorTokenLimit(coordinator) !== undefined) {
      lines.push(
        `- Coordinator tokens used for this failure: ${node.coordinator.tokens} of ${coordinatorTokenLimit(coordinator)}`,
      );
    }
    const manifests = await this.readNodeAttemptManifests(triggerNodeId);
    if (manifests.length > 0) {
      lines.push('');
      lines.push('### Recent attempts for the triggering node');
      lines.push('');
      for (const manifest of manifests) {
        const pieces = [
          `round ${String(manifest.round ?? '?')}`,
          `attempt ${String(manifest.attempt ?? '?')}`,
          `status ${String(manifest.status ?? '?')}`,
          ...(manifest.failure_code ? [`failure ${String(manifest.failure_code)}`] : []),
          ...(manifest.failure_message ? [`message: ${String(manifest.failure_message)}`] : []),
          ...(manifest.summary ? [`summary: ${String(manifest.summary)}`] : []),
        ];
        lines.push(`- ${pieces.join(' · ')}`);
      }
    }
    lines.push('');
    lines.push(`## Workflow segment "${segment}"`);
    lines.push('');
    lines.push('Raw node definitions and initial prompts (placeholders are not expanded):');
    lines.push('');
    for (const candidate of segmentNodes) {
      const state = c.draft.nodes.get(candidate.id);
      lines.push(`### ${candidate.id} — ${candidate.title}`);
      lines.push('');
      lines.push(`- Pass method: ${candidate.pass_method}`);
      if (candidate.inputs.length > 0) {
        lines.push(
          `- Inputs: ${candidate.inputs
            .map(
              (input) =>
                `\`${input.path}\`${input.required ? ' (required)' : ' (optional)'}${
                  input.description ? ` — ${input.description}` : ''
                }`,
            )
            .join('; ')}`,
        );
      }
      if (candidate.string_params) {
        lines.push(
          `- String parameters: ${candidate.string_params.entries
            .map((entry) => `${entry.name}${entry.required ? ' (required)' : ''}`)
            .join(', ')}`,
        );
      }
      if (candidate.ai) {
        lines.push(
          `- Agent runtime: ${candidate.ai.agent}${
            candidate.ai.model ? ` · model ${candidate.ai.model}` : ''
          }`,
        );
        lines.push('- Initial AI prompt:');
        lines.push('');
        lines.push(candidate.ai.prompt.trim());
        lines.push('');
      }
      if (candidate.script) {
        lines.push('- Script source:');
        lines.push('');
        lines.push('```ts');
        lines.push(candidate.script.source);
        lines.push('```');
        lines.push('');
      }
      if (candidate.push || candidate.pull) {
        const transfer = candidate.push ?? candidate.pull!;
        lines.push(
          `- Transfer: ${candidate.push ? 'push' : 'pull'} ${transfer.source} -> ${transfer.target}`,
        );
      }
      if (candidate.worker) lines.push(`- Worker: ${candidate.worker}`);
      if (state) {
        lines.push(
          `- Current state: ${state.status} · round ${state.round}${
            state.phase ? ` · phase ${state.phase}` : ''
          }${state.failure_reason ? ` · failure ${state.failure_reason}` : ''}`,
        );
      }
      const openComments = (c.draft.comments.get(candidate.id) ?? []).filter(
        (comment) => comment.status === 'open',
      );
      if (openComments.length > 0) {
        lines.push(`- Open comments: ${openComments.map((comment) => `"${comment.body}"`).join('; ')}`);
      }
      const openQuestions = (c.draft.questions.get(candidate.id) ?? []).filter(
        (question) => question.status === 'open',
      );
      if (openQuestions.length > 0) {
        lines.push(
          `- Open questions: ${openQuestions
            .map((question) => `"${question.question}"`)
            .join('; ')}`,
        );
      }
    }
    const answeredQuestions = (c.draft.questions.get(triggerNodeId) ?? [])
      .filter((question) => question.status === 'answered' && question.answer !== null)
      .slice(-5);
    if (answeredQuestions.length > 0) {
      lines.push('');
      lines.push('### Recent answered questions for the triggering node');
      lines.push('');
      for (const question of answeredQuestions) {
        lines.push(`- Q: ${question.question}`);
        lines.push(`  A: ${question.answer}`);
      }
    }
    lines.push('');
    lines.push('### Segment edges');
    lines.push('');
    const segmentNodeIds = new Set(segmentNodes.map((candidate) => candidate.id));
    const edges = c.engine.workflow.edges.filter(
      (edge) => segmentNodeIds.has(edge.from) && segmentNodeIds.has(edge.to),
    );
    if (edges.length === 0) {
      lines.push('(none recorded in the workflow definition)');
    } else {
      for (const edge of edges) lines.push(`- ${edge.from} -> ${edge.to}`);
    }
    lines.push('');
    lines.push('### Current states');
    lines.push('');
    for (const candidate of segmentNodes) {
      const state = c.draft.nodes.get(candidate.id);
      if (!state) continue;
      lines.push(
        `- ${candidate.id} — ${state.status}, round ${state.round}${
          state.phase ? `, phase ${state.phase}` : ''
        }${state.failure_reason ? `, failure ${state.failure_reason}` : ''}`,
      );
    }
    if (node.coordinator.last_decision) {
      lines.push('');
      lines.push('### Previous coordinator decision for this trigger');
      lines.push('');
      lines.push(
        `- ${node.coordinator.last_decision.action}${
          node.coordinator.last_decision.target_node_id
            ? ` ${node.coordinator.last_decision.target_node_id}`
            : ''
        } — ${node.coordinator.last_decision.reason}`,
      );
    }
    const eligible = segmentNodes
      .filter((candidate) => {
        const state = c.draft.nodes.get(candidate.id);
        if (!state || (state.status !== 'passed' && state.status !== 'failed')) return false;
        return (
          coordinatorRetryBlockedBy(c.engine.graph, c.draft.nodes, candidate.id) === null
        );
      })
      .map((candidate) => candidate.id);
    lines.push('');
    lines.push('## Eligible retry targets');
    lines.push('');
    lines.push(
      eligible.length > 0
        ? eligible.join(', ')
        : '(none — take no action or ask the owner to resolve the failure)',
    );
    lines.push('');
    lines.push('## Decision rules');
    lines.push('');
    lines.push(
      '- Retrying a target resets that target and every reachable downstream node (including passed review gates) and re-executes them in dependency order.',
    );
    lines.push(
      '- A target must be a node in this workflow segment that has already run and is not running.',
    );
    lines.push(
      '- A target is ineligible when it, or any descendant that would be rerun with it, has a human Reject/Stop/Cancel lock. Those locks must be cleared by an owner retry.',
    );
    lines.push(
      '- The retry reason is injected into the target node prompt for its next attempt. It does not modify the workflow definition.',
    );
    lines.push(
      '- You may read workspace files, but you must not create, modify, or delete workspace files, workflow definitions, prompts, or parameters.',
    );
    lines.push(
      '- Submit exactly one decision with the workflow_coordinator_decide tool: {"action":"retry","target_node_id":"<id>","reason":"..."} or {"action":"noop","reason":"..."}.',
    );
    lines.push('');
    lines.push(
      'Choose "noop" when the failure cannot be addressed by rerunning a node in this segment.',
    );
    const prompt = lines.join('\n');
    return {
      role: 'coordinator',
      projectId: c.draft.meta.id,
      projectName: c.draft.meta.name,
      nodeId: triggerNodeId,
      nodeTitle: def.title,
      round: node.round,
      attempt: call,
      passMethod: 'coordinator',
      prompt,
      inputs: [],
      outputs: [],
      openComments: [],
      askUserLevel: 'off',
      questionLimit: 0,
      questionsUsed: 0,
      answeredQuestions: [],
      skills: [],
      rules: [
        'Read only: do not create, modify, or delete any workspace file.',
        'Do not change workflow definitions, node prompts, parameters, or libraries.',
        'Use only workflow_coordinator_decide to submit a decision, exactly once.',
        'A retry may target only a node in this workflow segment that has run and is not running.',
        'Do not retry a human Reject/Stop/Cancel locked node, or an ancestor that would rerun it.',
      ],
    };
  }

  async prepareCoordinatorAttempt(triggerNodeId: string): Promise<AttemptJob | null> {
    return this.runCommand(
      async (c) => {
        const node = c.draft.nodes.get(triggerNodeId);
        if (!node || node.status !== 'failed') return null;
        if (node.coordinator.active_attempt_id) return null;
        const def = nodeDef(c.engine, triggerNodeId);
        const coordinator = coordinatorForNode(c.engine.workflow, def);
        if (!coordinator) return null;
        const loop = c.draft.loops.get(segmentOfNode(def));
        if (loop?.status === 'failed') return null;
        if (
          loop?.budget?.max_calls !== undefined &&
          loop.coordinator_calls >= loop.budget.max_calls
        ) {
          return null;
        }
        if (
          loop?.budget?.max_tokens !== undefined &&
          loop.coordinator_tokens >= loop.budget.max_tokens
        ) {
          return null;
        }
        const maxCalls = coordinatorMaxCalls(coordinator);
        if (node.coordinator.calls >= maxCalls) return null;
        const maxTokens = coordinatorTokenLimit(coordinator);
        if (maxTokens !== undefined && node.coordinator.tokens >= maxTokens) return null;
        const call = node.coordinator.calls + 1;
        const attemptId = randomId('att');
        const coordinatorAi: AiSpec = {
          agent: coordinator.agent,
          prompt: coordinator.prompt,
          skills: [],
          ...(coordinator.model ? { model: coordinator.model } : {}),
          ...(coordinator.provider ? { provider: coordinator.provider } : {}),
          ...(coordinator.reasoningEffort
            ? { reasoningEffort: coordinator.reasoningEffort }
            : {}),
          ...(coordinator.maxTokens ? { maxTokens: coordinator.maxTokens } : {}),
        };
        let profile: ResolvedAgentProfile;
        try {
          profile = this.options.resolveAgent(coordinatorAi);
        } catch (err) {
          node.coordinator.calls = call;
          if (loop) {
            loop.coordinator_calls += 1;
            loop.updated_at = c.now;
          }
          const message = String((err as Error).message ?? err);
          node.coordinator.last_error = {
            code: 'agent_unavailable',
            message,
            at: c.now,
            attempt_id: attemptId,
          };
          c.emit(
            'coordinator.failed',
            node.node_id,
            {
              trigger_node_id: node.node_id,
              attempt_id: attemptId,
              call,
              code: 'agent_unavailable',
              message,
            },
            node.round,
          );
          return null;
        }
        const attemptDir = path.join(this.progressDir, 'runtime', 'attempts', attemptId);
        const materials = await createAttemptMaterials({
          attemptDir,
          workspaceDir: this.workspaceDir,
        });
        node.coordinator.calls = call;
        if (loop) {
          loop.coordinator_calls += 1;
          loop.updated_at = c.now;
        }
        const task = await this.buildCoordinatorTask(
          c,
          triggerNodeId,
          node,
          def,
          coordinator,
          call,
        );
        node.coordinator.active_attempt_id = attemptId;
        const modelRoute: Record<string, unknown> = {};
        for (const key of ['provider', 'model', 'reasoningEffort', 'maxTokens']) {
          if (profile.options[key] !== undefined) modelRoute[key] = profile.options[key];
        }
        const manifest = {
          schema: 'attempt-manifest/v1',
          role: 'coordinator',
          attempt_id: attemptId,
          project_id: c.draft.meta.id,
          node_id: node.node_id,
          trigger_node_id: node.node_id,
          coordinator_segment: segmentOfNode(def),
          round: node.round,
          attempt: call,
          runtime_id: profile.runtimeId,
          profile_id: profile.id,
          adapter_version: profile.adapterVersion ?? null,
          model_route: modelRoute,
          call,
          max_calls: maxCalls,
          status: 'running',
          started_at: c.now,
        };
        await writeManifest(attemptDir, manifest);
        const { tools } = createAttemptTools({
          workspaceDir: this.workspaceDir,
          inputs: [],
        });
        tools.coordinatorDecide = async (decision) => {
          await this.recordCoordinatorDecision(attemptId, decision);
        };
        const token = randomToken();
        this.options.attempts.register({
          attemptId,
          role: 'coordinator',
          projectId: c.draft.meta.id,
          nodeId: triggerNodeId,
          round: node.round,
          token,
          tools,
          active: true,
          createdAt: c.now,
        });
        c.emit(
          'coordinator.started',
          node.node_id,
          {
            trigger_node_id: node.node_id,
            attempt_id: attemptId,
            coordinator_segment: segmentOfNode(def),
            call,
            max_calls: maxCalls,
            runtime_id: profile.runtimeId,
            profile_id: profile.id,
          },
          node.round,
        );
        const runtimeDir = path.join(this.progressDir, 'runtime', profile.runtimeId);
        return {
          role: 'coordinator',
          attemptId,
          projectId: c.draft.meta.id,
          nodeId: triggerNodeId,
          round: node.round,
          token,
          request: {
            attemptId,
            projectId: c.draft.meta.id,
            nodeId: triggerNodeId,
            round: node.round,
            attempt: call,
            profile,
            task,
            materials,
            timeoutMs: coordinatorTimeoutMs(coordinator),
          },
          tools,
          runtimeDir,
          worker: 'local',
        };
      },
      { actor: { kind: 'system', id: 'scheduler' } },
    );
  }

  async finishCoordinatorAttempt(
    attemptId: string,
    result: AttemptResult,
  ): Promise<void> {
    this.options.attempts.revoke(attemptId);
    const attemptDir = path.join(this.progressDir, 'runtime', 'attempts', attemptId);
    let outcome: {
      nodeAttemptIds: string[];
      coordinatorAttemptIds: string[];
      closedQuestions: Array<{ id: string; reason: string | null }>;
    } | null = null;
    try {
      outcome = await this.runCommand(
        async (c) => {
          const node = [...c.draft.nodes.values()].find(
            (candidate) => candidate.coordinator.active_attempt_id === attemptId,
          );
          if (!node) return null;
          node.coordinator.active_attempt_id = null;
          const def = nodeDef(c.engine, node.node_id);
          const loop = c.draft.loops.get(segmentOfNode(def));
          const usage = result.usage;
          if (usage) {
            const total =
              usage.totalTokens ??
              (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
            if (total > 0) {
              node.coordinator.tokens += total;
              if (loop) {
                loop.coordinator_tokens += total;
                loop.updated_at = c.now;
              }
            }
          }
          const decision = this.coordinatorDecisions.get(attemptId);
          const recordFailure = (code: string, message: string) => {
            node.coordinator.last_error = {
              code,
              message,
              at: c.now,
              attempt_id: attemptId,
            };
            c.emit(
              'coordinator.failed',
              node.node_id,
              {
                trigger_node_id: node.node_id,
                attempt_id: attemptId,
                call: node.coordinator.calls,
                code,
                message,
                ...(result.status === 'failed' && result.code
                  ? { attempt_code: result.code }
                  : {}),
              },
              node.round,
            );
            return null;
          };
          if (!decision) {
            if (result.status === 'succeeded') {
              return recordFailure(
                'no_decision',
                'coordinator attempt finished without a decision',
              );
            }
            const message =
              result.status === 'failed'
                ? result.message
                : result.message ?? 'coordinator attempt was aborted';
            return recordFailure(
              result.status === 'failed' ? result.code : 'aborted',
              message,
            );
          }
          if (decision.action === 'noop') {
            node.coordinator.last_decision = {
              action: 'noop',
              target_node_id: null,
              reason: decision.reason,
              at: c.now,
              attempt_id: attemptId,
            };
            node.coordinator.last_error = null;
            c.emit(
              'coordinator.decided',
              node.node_id,
              {
                trigger_node_id: node.node_id,
                attempt_id: attemptId,
                call: node.coordinator.calls,
                action: 'noop',
                reason: decision.reason,
              },
              node.round,
            );
            return null;
          }
          const targetId = decision.target_node_id;
          const target = c.draft.nodes.get(targetId);
          const targetDef = c.engine.workflow.nodes.find(
            (candidate) => candidate.id === targetId,
          );
          if (!target || !targetDef) {
            return recordFailure('target_missing', `retry target not found: ${targetId}`);
          }
          if (segmentOfNode(targetDef) !== segmentOfNode(def)) {
            return recordFailure(
              'target_outside_segment',
              `retry target ${targetId} is outside this coordinator's workflow segment`,
            );
          }
          if (target.status === 'not_run' || target.status === 'running') {
            return recordFailure(
              'target_not_retryable',
              `retry target ${targetId} is ${target.status}; only passed or failed nodes can be retried`,
            );
          }
          const blockedBy = coordinatorRetryBlockedBy(
            c.engine.graph,
            c.draft.nodes,
            targetId,
          );
          if (blockedBy) {
            return recordFailure(
              'target_blocked_by_human_decision',
              `retry target ${targetId} would rerun human-locked node ${blockedBy}`,
            );
          }
          const maxCalls = (() => {
            const coordinator = coordinatorForNode(c.engine.workflow, def);
            return coordinator ? coordinatorMaxCalls(coordinator) : 0;
          })();
          node.coordinator.last_decision = {
            action: 'retry',
            target_node_id: targetId,
            reason: decision.reason,
            at: c.now,
            attempt_id: attemptId,
          };
          node.coordinator.last_error = null;
          c.emit(
            'coordinator.decided',
            node.node_id,
            {
              trigger_node_id: node.node_id,
              attempt_id: attemptId,
              call: node.coordinator.calls,
              max_calls: maxCalls,
              action: 'retry',
              target_node_id: targetId,
              reason: decision.reason,
            },
            node.round,
          );
          const affected = c.engine.graph.downstream.get(targetId) ?? [targetId];
          const abort = this.detachRetryAttempts(c, affected);
          applyRetry(c.engine, targetId, {
            by: 'coordinator',
            note: decision.reason,
            resetCoordinatorBudget: false,
          });
          return abort;
        },
        { actor: { kind: 'ai', id: 'coordinator' } },
      );
    } finally {
      this.coordinatorDecisions.delete(attemptId);
      await this.updateManifestAfterFinish(attemptId, result).catch(() => undefined);
      await cleanupAttemptMaterials(attemptDir).catch(() => undefined);
      this.options.attempts.remove(attemptId);
    }
    if (outcome) this.completeRetryAbort(outcome);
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
            if (def.pass_method === 'ai_ready') {
              passNode(c.engine, node, 'ai_ready', { attempt: attemptNumber });
            } else if (def.pass_method === 'review') {
              setNodePhase(c.engine, node, 'awaiting_review', null);
            } else {
              setNodePhase(c.engine, node, 'human_work', null);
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
            if (failure.code === 'missing_inputs') {
              failNode(c.engine, node, 'missing_inputs');
            } else if (failure.code === 'missing_outputs') {
              failNode(c.engine, node, 'missing_outputs');
            } else {
              failNode(c.engine, node, 'agent_failed');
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
