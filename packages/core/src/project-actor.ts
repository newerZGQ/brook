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
  OWNER_REQUEST_ID_MAX,
  OWNER_REQUEST_MESSAGE_MAX,
  OWNER_REQUEST_TITLE_MAX,
  OWNER_REQUEST_URL_MAX,
  agentQuestionSchema,
  askUserLevelLimit,
  commentSchema,
  coordinatorDecisionSchema,
  loopStateFileSchema,
  normalizeOwnerRequestText,
  ownerRequestSchema,
  agentStateSchema,
  projectSchema,
  projectWorkflowSchema,
  safeHttpUrl,
  skillSchema,
  mcpServerSchema,
  type AgentQuestion,
  type AgentQuestionCloseReason,
  type AiSpec,
  type AgentPhase,
  type Comment,
  type ContentDigest,
  type CoordinatorDecision,
  type EventActor,
  type EventType,
  type GateBlockedReason,
  type InboxFile,
  type OwnerRequest,
  type OwnerRequestResolvedBy,
  type WorkflowAgent,
  type AgentState,
  type ProjectEvent,
  type ProjectMeta,
  type ProjectStatus,
  type SseEvent,
  type ProjectWorkflow,
  type Skill,
  type McpServer,
} from '@brook/contracts';
import type {
  AttemptRequest,
  AttemptResult,
  AttemptContextPath,
  ResolvedAgentProfile,
  TaskMcpServer,
  TaskPackage,
  WorkerToolset,
} from '@brook/agent-runtime';
import { WorkerToolError } from '@brook/agent-runtime';
import { migrateAgentVocabulary } from './legacy-vocabulary.js';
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
  blockGate,
  enterGate,
  failAgent,
  agentDef,
  passAgent,
  setAgentPhase,
  startProjectAgents,
  type EngineContext,
} from './state-machine.js';
import {
  coordinatorCanStartAttempt,
  coordinatorForAgent,
  coordinatorMaxCalls,
  coordinatorRetryBlockedBy,
  coordinatorTimeoutMs,
  coordinatorTokenLimit,
  gateForAgent,
  gateMaxReturns,
  gateReturnBonusForAgent,
  gateReturnsForAgent,
  segmentOfAgent,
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
import {
  buildInbox,
  buildRecord,
  deriveProjectStatus,
  type InboxDerivationOptions,
} from './projections.js';
import { coordinatorAutoRecoveryPending } from './attention.js';
import {
  cleanupAttemptMaterials,
  createAttemptMaterials,
  writeManifest,
} from './attempt-materials.js';
import { createAttemptTools } from './attempt-tools.js';
import {
  PAUSED_ABORT_MESSAGE,
  type AttemptEnqueuer,
  type AttemptJob,
  type CoordinatorTrigger,
} from './scheduler.js';
import type { AttemptRegistry } from './attempt-registry.js';
import { QuestionBroker } from './question-broker.js';
import { resolveMcpEnvironment } from './mcp.js';
import { SCRIPT_ADAPTER_VERSION, SCRIPT_RUNTIME_ID } from './script-runtime.js';
import { TRANSFER_ADAPTER_VERSION, TRANSFER_RUNTIME_ID } from './transfer.js';
import {
  automatedWorker,
  hasAutomatedWorker,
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
  /** Owner-configured absolute directories local agent attempts may also write to. */
  resolveContextPaths?: () => AttemptContextPath[];
  /** Owner-written prompt describing this Brook instance's core function. */
  resolveContextPrompt?: () => string;
  /** Application data directory shown to local attempts as shared context. */
  appDataDir?: string;
  /** Owning workspace id recorded on every attempt of this project. */
  workspaceId?: string;
  /** Runtime check used to park automated agents whose target worker is absent. */
  workerAvailable?: (worker: string) => boolean;
  emitSse: (event: SseEvent) => void;
  workspaceProbe?: (workspaceDir: string) => import('./state-machine.js').WorkspaceProbe;
  now?: () => string;
  /**
   * Called after every committed command (after SSE and scheduling hints).
   * Only a wake-up hint for the notification layer: must not throw or block.
   */
  onCommit?: (projectId: string) => void;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

export interface ProjectSnapshot {
  project: ProjectMeta;
  workflow: ProjectWorkflow;
  agents: Record<string, AgentState>;
  loops: LoopSegmentRuntime[];
  comments: Record<string, Comment[]>;
  questions: Record<string, AgentQuestion[]>;
  ownerRequests: Record<string, OwnerRequest[]>;
  inbox: InboxFile;
  status: ProjectStatus;
  corrupt: boolean;
}

interface LoadedProject {
  meta: ProjectMeta;
  workflow: ProjectWorkflow;
  graph: WorkflowGraphInfo;
  agents: Map<string, AgentState>;
  loops: Map<string, LoopSegmentRuntime>;
  comments: Map<string, Comment[]>;
  questions: Map<string, AgentQuestion[]>;
  ownerRequests: Map<string, OwnerRequest[]>;
  skills: Map<string, Skill>;
  mcpServers: Map<string, { server: McpServer; sha256: string }>;
  lastSeq: number;
  inbox: InboxFile;
  corrupt: boolean;
}

interface DraftState {
  meta: ProjectMeta;
  agents: Map<string, AgentState>;
  loops: Map<string, LoopSegmentRuntime>;
  comments: Map<string, Comment[]>;
  questions: Map<string, AgentQuestion[]>;
  ownerRequests: Map<string, OwnerRequest[]>;
}

interface CommandContext {
  commandId: string;
  actor: EventActor;
  now: string;
  draft: DraftState;
  engine: EngineContext;
  records: Map<string, string>;
  emit: (type: EventType, agentId?: string, data?: Record<string, unknown>, round?: number) => void;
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

function defaultAgentState(agentId: string, now: string): AgentState {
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

interface PauseOutcome {
  agentAttemptIds: string[];
  coordinatorAttemptIds: string[];
  closedQuestions: Array<{ id: string; reason: string | null }>;
}

export class ProjectActor {
  private readonly dir: string;
  private readonly progressDir: string;
  private readonly workspaceDir: string;
  private state: LoadedProject | null = null;
  private serial: Promise<void> = Promise.resolve();
  private readonly questionBroker = new QuestionBroker();
  private readonly coordinatorDecisions = new Map<string, CoordinatorDecision>();
  private readonly coordinatorTriggers = new Map<string, CoordinatorTrigger>();

  constructor(private readonly options: ProjectActorOptions) {
    this.dir = options.dir;
    this.progressDir = path.join(this.dir, 'progress');
    this.workspaceDir = path.join(this.dir, 'workspace');
  }

  private now(): string {
    return this.options.now ? this.options.now() : new Date().toISOString();
  }

  /** Gate events keep only a short excerpt; full reasons stay in the decision record. */
  private reasonExcerpt(reason: string): string {
    return reason.length > 200 ? `${reason.slice(0, 199)}…` : reason;
  }

  private enqueueSerial<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.serial.then(fn, fn);
    this.serial = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private agentFile(agentId: string): string {
    return path.join(this.progressDir, 'agents', agentId, 'agent.yaml');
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

  /** Describe whether one declared output currently exists in the workspace. */
  private outputStatus(rel: string): string {
    try {
      const abs = this.resolveWorkspace(rel);
      const st = statSync(abs);
      if (rel.endsWith('/')) return st.isDirectory() ? 'exists (directory)' : 'MISSING';
      if (!st.isFile()) return 'MISSING';
      return `exists (${st.size} bytes)`;
    } catch {
      return 'MISSING';
    }
  }

  // ---------------------------------------------------------------------------
  // Initialization, recovery and loading
  // ---------------------------------------------------------------------------

  /**
   * Move pre-rename project files (`progress/nodes`, node-state fields, and
   * event keys) to the Agent vocabulary while preserving project history.
   */
  private async migrateLegacyProjectFiles(): Promise<void> {
    const legacyNodesDir = path.join(this.progressDir, 'nodes');
    const agentsDir = path.join(this.progressDir, 'agents');
    const existed = await fs
      .access(legacyNodesDir)
      .then(() => true)
      .catch(() => false);
    if (existed) {
      const entries = await fs.readdir(legacyNodesDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const oldFile = path.join(legacyNodesDir, entry.name, 'node.yaml');
        const raw = await fs.readFile(oldFile, 'utf8').catch(() => null);
        if (raw === null) continue;
        let state: Record<string, unknown>;
        try {
          const parsed = YAML.parse(raw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
          state = parsed as Record<string, unknown>;
        } catch {
          continue;
        }
        if (state.schema === 'node-state/v1') state.schema = 'agent-state/v1';
        if (state.node_id !== undefined && state.agent_id === undefined) {
          state.agent_id = state.node_id;
          delete state.node_id;
        }
        await ensureDir(path.join(agentsDir, entry.name));
        await atomicWrite(path.join(agentsDir, entry.name, 'agent.yaml'), toYaml(state));
      }
      await fs.rm(legacyNodesDir, { recursive: true, force: true });
    }

    const commentsDir = path.join(this.progressDir, 'comments');
    for (const file of await fs.readdir(commentsDir).catch(() => [])) {
      if (!file.endsWith('.json')) continue;
      const abs = path.join(commentsDir, file);
      try {
        const parsed = JSON.parse(await fs.readFile(abs, 'utf8')) as unknown;
        if (!Array.isArray(parsed)) continue;
        let changed = false;
        for (const item of parsed) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const comment = item as Record<string, unknown>;
            if (comment.nodeId !== undefined && comment.agentId === undefined) {
              comment.agentId = comment.nodeId;
              delete comment.nodeId;
              changed = true;
            }
          }
        }
        if (changed) await atomicWrite(abs, toJson(parsed));
      } catch {
        // Invalid comment files are reported by the normal load path.
      }
    }

    const questionsDir = path.join(this.progressDir, 'questions');
    for (const file of await fs.readdir(questionsDir).catch(() => [])) {
      if (!file.endsWith('.json')) continue;
      const abs = path.join(questionsDir, file);
      try {
        const parsed = JSON.parse(await fs.readFile(abs, 'utf8')) as unknown;
        if (!Array.isArray(parsed)) continue;
        let changed = false;
        for (const item of parsed) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const question = item as Record<string, unknown>;
            if (question.node_id !== undefined && question.agent_id === undefined) {
              question.agent_id = question.node_id;
              delete question.node_id;
              changed = true;
            }
          }
        }
        if (changed) await atomicWrite(abs, toJson(parsed));
      } catch {
        // Invalid question files are reported by the normal load path.
      }
    }

    const eventsRaw = await fs.readFile(this.eventsFile(), 'utf8').catch(() => null);
    if (eventsRaw) {
      let changed = false;
      const lines = eventsRaw.split('\n').map((line) => {
        if (!line.trim()) return line;
        try {
          const event = JSON.parse(line) as Record<string, unknown>;
          if (typeof event.type === 'string' && event.type.startsWith('node.')) {
            event.type = `agent.${event.type.slice('node.'.length)}`;
            changed = true;
          }
          if (event.nodeId !== undefined && event.agentId === undefined) {
            event.agentId = event.nodeId;
            delete event.nodeId;
            changed = true;
          }
          if (event.data && typeof event.data === 'object' && !Array.isArray(event.data)) {
            const data = event.data as Record<string, unknown>;
            if (data.target_node_id !== undefined && data.target_agent_id === undefined) {
              data.target_agent_id = data.target_node_id;
              delete data.target_node_id;
              changed = true;
            }
            if (data.trigger_node_id !== undefined && data.trigger_agent_id === undefined) {
              data.trigger_agent_id = data.trigger_node_id;
              delete data.trigger_node_id;
              changed = true;
            }
          }
          return JSON.stringify(event);
        } catch {
          return line;
        }
      });
      if (changed) await atomicWrite(this.eventsFile(), lines.join('\n'));
    }
  }

  async init(): Promise<void> {
    await this.migrateLegacyProjectFiles();
    await ensureDir(path.join(this.workspaceDir, 'records'));
    await ensureDir(path.join(this.progressDir, 'agents'));
    await ensureDir(path.join(this.progressDir, 'questions'));
    await ensureDir(path.join(this.progressDir, 'owner-requests'));
    await ensureDir(path.join(this.progressDir, 'runtime', 'journal'));
    await ensureDir(path.join(this.progressDir, 'runtime', 'attempts'));
    await this.recoverJournals();
    await this.load();
    await this.rebuildDerived();
    await this.cleanupAttemptDirectories();

    const state = this.state!;
    if (!state.corrupt) {
      const activeAgents = [...state.agents.values()].filter((n) => n.ai.active_attempt_id);
      const activeCoordinators = [...state.agents.values()].filter(
        (n) => n.coordinator.active_attempt_id,
      );
      const staleGate = [...state.agents.values()].some(
        (n) =>
          n.status === 'running' &&
          n.phase === 'awaiting_gate' &&
          !n.gate?.blocked_reason,
      );
      if (activeAgents.length > 0 || activeCoordinators.length > 0 || staleGate) {
        await this.runCommand(
          (c) => {
            for (const def of state.workflow.agents) {
              const agent = c.draft.agents.get(def.id);
              if (!agent) continue;
              const attemptId = agent.ai.active_attempt_id;
              if (attemptId) {
                const paused = agent.status === 'paused';
                this.closeOpenQuestions(
                  c,
                  agent.agent_id,
                  paused ? 'paused_by_owner' : 'service_restart',
                  (question) => question.attempt_id === attemptId,
                );
                if (!paused && agent.phase === 'awaiting_answer') {
                  setAgentPhase(c.engine, agent, 'ai_drafting', null);
                }
                agent.ai.active_attempt_id = null;
                c.emit(
                  'agent.ai.attempt_finished',
                  agent.agent_id,
                  {
                    attempt: agent.ai.attempt,
                    status: paused ? 'aborted' : 'failed',
                    code: paused ? 'paused_by_project' : 'agent_lost_on_restart',
                    attempt_id: attemptId,
                  },
                  agent.round,
                );
                // A paused agent stays paused across a restart; the interrupted
                // attempt is gone, so resume continues the same round afresh.
                if (!paused) failAgent(c.engine, agent, 'agent_failed');
              }
              const coordinatorAttemptId = agent.coordinator.active_attempt_id;
              if (coordinatorAttemptId) {
                agent.coordinator.active_attempt_id = null;
                agent.coordinator.last_error = {
                  code: 'coordinator_lost_on_restart',
                  message: 'coordinator attempt was lost on service restart',
                  at: c.now,
                  attempt_id: coordinatorAttemptId,
                };
                c.emit(
                  'coordinator.failed',
                  agent.agent_id,
                  {
                    attempt_id: coordinatorAttemptId,
                    code: 'coordinator_lost_on_restart',
                    message: 'coordinator attempt was lost on service restart',
                  },
                  agent.round,
                );
              }
              if (
                agent.status === 'running' &&
                agent.phase === 'awaiting_gate' &&
                !agent.gate?.blocked_reason &&
                !agent.coordinator.active_attempt_id
              ) {
                blockGate(c.engine, agent, 'coordinator_unavailable', {
                  detail: 'coordinator_lost_on_restart',
                });
              }
            }
          },
          { actor: { kind: 'system', id: 'recovery' } },
        );
      }
      this.enqueuePendingAi();
      this.enqueuePendingCoordinators();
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

  /** Re-check agents parked because no worker was available. */
  async wakeWaitingForWorkers(): Promise<void> {
    await this.runCommand(
      (c) => {
        for (const agent of c.draft.agents.values()) {
          if (
            agent.status !== 'running' ||
            agent.phase !== 'waiting_for_worker' ||
            agent.waiting_reason !== 'worker_unavailable'
          ) {
            continue;
          }
          const def = agentDef(c.engine, agent.agent_id);
          const target = def.worker ?? 'local';
          if (
            target === 'local' ||
            !this.options.workerAvailable ||
            this.options.workerAvailable(target)
          ) {
            setAgentPhase(c.engine, agent, 'ai_drafting', null);
          }
        }
      },
      { actor: { kind: 'system', id: 'scheduler' } },
    );
  }

  /** The execution worker configured for a workflow agent. */
  workerTarget(agentId: string): string {
    const state = this.requireLoaded();
    const def = state.workflow.agents.find((agent) => agent.id === agentId);
    return def?.worker ?? 'local';
  }

  /** Park a queued agent when its target worker is no longer able to run it. */
  async parkForWorker(agentId: string, round: number): Promise<void> {
    await this.runCommand(
      (c) => {
        const agent = c.draft.agents.get(agentId);
        if (
          !agent ||
          agent.status !== 'running' ||
          agent.phase !== 'ai_drafting' ||
          agent.round !== round ||
          agent.ai.active_attempt_id
        ) {
          return;
        }
        setAgentPhase(c.engine, agent, 'waiting_for_worker', 'worker_unavailable');
      },
      { actor: { kind: 'system', id: 'scheduler' } },
    );
  }

  async cancelWaitingForWorker(agentId: string, expectedRevision: number): Promise<void> {
    await this.runCommand(
      (c) => {
        this.assertProjectNotPaused(c, 'cancelling a waiting agent');
        const agent = this.requireAgent(c, agentId);
        this.assertAgentRevision(agent, expectedRevision);
        if (agent.status !== 'running' || agent.phase !== 'waiting_for_worker') {
          throw stateConflict('only an agent waiting for a worker can be cancelled', {
            phase: agent.phase,
          });
        }
        failAgent(c.engine, agent, 'dispatch_cancelled');
      },
      { actor: { kind: 'owner', id: this.requireLoaded().meta.owner.id } },
    );
  }

  /**
   * Stop a running workflow-level loop immediately. Active attempts are
   * aborted, running agents fail with `loop_stopped`, and the loop will not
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
      this.assertProjectNotPaused(c, 'stopping a workflow loop');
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
      const agentAttemptIds: string[] = [];
      const coordinatorAttemptIds: string[] = [];
      const closedQuestions: Array<{ id: string; reason: string | null }> = [];
      const defs = c.engine.workflow.agents.filter(
        (def) => segmentOfAgent(def) === segment,
      );
      const stoppedIteration = loop.iteration;

      for (const def of defs) {
        const agent = c.draft.agents.get(def.id);
        if (!agent) continue;
        const attemptId = agent.ai.active_attempt_id;
        if (attemptId) {
          const closed = this.closeOpenQuestions(
            c,
            agent.agent_id,
            'stopped_by_owner',
            (question) => question.attempt_id === attemptId,
          );
          for (const question of closed) {
            closedQuestions.push({ id: question.id, reason: question.close_reason });
          }
          agent.ai.active_attempt_id = null;
          agentAttemptIds.push(attemptId);
          c.emit(
            'agent.ai.attempt_finished',
            agent.agent_id,
            {
              attempt: agent.ai.attempt,
              status: 'failed',
              code: 'loop_stopped',
              attempt_id: attemptId,
            },
            agent.round,
          );
        }
        const coordinatorAttemptId = agent.coordinator.active_attempt_id;
        if (coordinatorAttemptId) {
          agent.coordinator.active_attempt_id = null;
          coordinatorAttemptIds.push(coordinatorAttemptId);
          c.emit(
            'coordinator.failed',
            agent.agent_id,
            {
              attempt_id: coordinatorAttemptId,
              code: 'loop_stopped',
              message: 'coordinator attempt was stopped by the owner',
            },
            agent.round,
          );
        }
        if (agent.status === 'running') {
          failAgent(c.engine, agent, 'loop_stopped');
        }
        const remaining = this.closeOpenQuestions(c, agent.agent_id, 'stopped_by_owner');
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
      return { agentAttemptIds, coordinatorAttemptIds, closedQuestions };
    });
    this.completeRetryAbort(outcome);
  }

  /**
   * Pause the project. Every running agent is interrupted immediately (the
   * Codex Esc equivalent) and enters the paused state without failing: its
   * round, round history and workspace outputs are kept. Pausing an already
   * paused project is a no-op.
   */
  async pauseProject(expectedRevision: number): Promise<void> {
    const outcome = await this.runCommand((c) => {
      const result: PauseOutcome = {
        agentAttemptIds: [],
        coordinatorAttemptIds: [],
        closedQuestions: [],
      };
      // Idempotent: an already paused project stays paused and reports success.
      if (c.draft.meta.paused_at) return result;
      if (c.draft.meta.revision !== expectedRevision) {
        throw revisionConflict('project revision mismatch', {
          expected: expectedRevision,
          actual: c.draft.meta.revision,
        });
      }
      if (!c.draft.meta.started_at) {
        throw stateConflict('project has not been started', {});
      }
      const at = c.now;
      c.draft.meta.paused_at = at;
      c.emit('project.paused', undefined, { paused_at: at });

      for (const agent of c.draft.agents.values()) {
        const attemptId = agent.ai.active_attempt_id;
        const coordinatorAttemptId = agent.coordinator.active_attempt_id;
        // Passed, failed and not-run agents are unaffected by a pause.
        if (agent.status !== 'running' && !attemptId && !coordinatorAttemptId) continue;
        const phase = agent.phase ?? null;
        const interrupted = Boolean(attemptId);
        if (attemptId) result.agentAttemptIds.push(attemptId);
        if (coordinatorAttemptId) {
          agent.coordinator.active_attempt_id = null;
          result.coordinatorAttemptIds.push(coordinatorAttemptId);
          c.emit(
            'coordinator.failed',
            agent.agent_id,
            {
              attempt_id: coordinatorAttemptId,
              call: agent.coordinator.calls,
              code: 'paused_by_project',
              message: 'coordinator attempt was interrupted by a project pause',
            },
            agent.round,
          );
        }
        if (agent.status !== 'running') continue;
        const closed = this.closeOpenQuestions(c, agent.agent_id, 'paused_by_owner');
        for (const question of closed) {
          result.closedQuestions.push({ id: question.id, reason: question.close_reason });
        }
        agent.status = 'paused';
        agent.phase = null;
        agent.waiting_reason = null;
        agent.paused = {
          at,
          phase,
          interrupted_attempt: interrupted,
          session_ref: null,
        };
        c.emit(
          'agent.paused',
          agent.agent_id,
          { round: agent.round, phase, interrupted_attempt: interrupted },
          agent.round,
        );
      }
      return result;
    });
    this.completePauseAbort(outcome);
  }

  /**
   * Resume a paused project. Paused agents return to running in the same round:
   * interrupted agents continue from their saved runtime session, waiting
   * agents return to the phase they were waiting in. Resuming a running project
   * is a no-op.
   */
  async resumeProject(expectedRevision: number): Promise<void> {
    await this.runCommand((c) => {
      // Idempotent: a project that is not paused is already running.
      if (!c.draft.meta.paused_at) return;
      if (c.draft.meta.revision !== expectedRevision) {
        throw revisionConflict('project revision mismatch', {
          expected: expectedRevision,
          actual: c.draft.meta.revision,
        });
      }
      const resumedAt = c.now;
      c.draft.meta.paused_at = null;
      c.emit('project.resumed', undefined, { resumed_at: resumedAt });

      for (const agent of c.draft.agents.values()) {
        if (agent.status !== 'paused') continue;
        const paused = agent.paused;
        const interrupted = Boolean(
          paused?.interrupted_attempt || agent.ai.active_attempt_id,
        );
        agent.status = 'running';
        agent.paused = null;
        // An interrupted attempt is gone: continue the same round by starting
        // the next attempt with the saved session instead of restarting it.
        const phase: AgentPhase = interrupted ? 'ai_drafting' : paused?.phase ?? 'ai_drafting';
        setAgentPhase(
          c.engine,
          agent,
          phase,
          phase === 'waiting_for_worker' ? 'worker_unavailable' : null,
        );
        c.emit(
          'agent.resumed',
          agent.agent_id,
          {
            round: agent.round,
            phase,
            resume_session: Boolean(agent.resume_session_ref),
          },
          agent.round,
        );
        if (phase === 'awaiting_gate' && !agent.gate?.blocked_reason) {
          const def = agentDef(c.engine, agent.agent_id);
          const loop = c.draft.loops.get(segmentOfAgent(def));
          const coordinator = coordinatorForAgent(c.engine.workflow, def);
          const budgetExhausted =
            loop?.status === 'failed' ||
            (loop?.budget?.max_calls !== undefined &&
              loop.coordinator_calls >= loop.budget.max_calls) ||
            (loop?.budget?.max_tokens !== undefined &&
              loop.coordinator_tokens >= loop.budget.max_tokens);
          if (!coordinator || coordinator.gate?.enabled !== true || budgetExhausted) {
            blockGate(c.engine, agent, 'coordinator_unavailable', {
              detail: budgetExhausted ? 'loop_budget_exhausted' : 'gate_not_enabled',
            });
          } else {
            c.emit(
              'agent.gate.requested',
              agent.agent_id,
              {
                by: 'resume',
                returns: gateReturnsForAgent(loop, agent.agent_id),
                max_returns: gateMaxReturns(coordinator, agent.agent_id, loop),
              },
              agent.round,
            );
          }
        }
      }
    });
  }

  /** Interrupt the detached attempts of a paused project after the commit. */
  private completePauseAbort(outcome: PauseOutcome): void {
    for (const attemptId of outcome.agentAttemptIds) {
      this.options.scheduler.pauseAttempt?.(attemptId);
    }
    for (const attemptId of outcome.coordinatorAttemptIds) {
      this.options.attempts.revoke(attemptId);
      this.options.scheduler.pauseAttempt?.(attemptId);
      this.coordinatorDecisions.delete(attemptId);
    }
    for (const question of outcome.closedQuestions) {
      this.questionBroker.resolve(question.id, {
        status: 'closed',
        reason: question.reason,
      });
    }
  }

  /** Reject owner actions that would advance a paused project. */
  private assertProjectNotPaused(c: CommandContext, action: string): void {
    if (c.draft.meta.paused_at) {
      throw stateConflict(`project is paused; resume the project before ${action}`, {
        paused_at: c.draft.meta.paused_at,
      });
    }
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
    if (workflowData.agents === undefined && Array.isArray(workflowData.nodes)) {
      workflowData.agents = workflowData.nodes;
      delete workflowData.nodes;
      workflowMigrated = true;
    } else if (Array.isArray(workflowData.nodes)) {
      delete workflowData.nodes;
      workflowMigrated = true;
    }
    const workflowBeforeVocabulary = JSON.stringify(workflowData);
    migrateAgentVocabulary(workflowData);
    if (JSON.stringify(workflowData) !== workflowBeforeVocabulary) workflowMigrated = true;
    if (Array.isArray(workflowData.agents)) {
      for (const item of workflowData.agents) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const agent = item as Record<string, unknown>;
        if (agent.card !== undefined && agent.agent_ref === undefined) {
          agent.agent_ref = agent.card;
          delete agent.card;
          workflowMigrated = true;
        }
        if (agent.node_ref !== undefined && agent.agent_ref === undefined) {
          agent.agent_ref = agent.node_ref;
          delete agent.node_ref;
          workflowMigrated = true;
        }
        if (agent.source_node !== undefined && agent.source_agent === undefined) {
          agent.source_agent = agent.source_node;
          delete agent.source_node;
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
      workflow.agents.map((n) => n.id),
      workflow.edges,
    );
    if (!graph) {
      throw new AppError('internal_error', 'project workflow graph is invalid', undefined, 500);
    }

    const now = this.now();
    const agents = new Map<string, AgentState>();
    for (const def of workflow.agents) {
      let agent: AgentState;
      try {
        const raw = await fs.readFile(this.agentFile(def.id), 'utf8');
        agent = agentStateSchema.parse(YAML.parse(raw));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          agent = defaultAgentState(def.id, now);
        } else {
          throw new AppError(
            'internal_error',
            `agent state is invalid for ${def.id}: ${(err as Error).message}`,
            undefined,
            500,
          );
        }
      }
      if (agent.agent_id !== def.id) {
        throw new AppError('internal_error', `agent state file id mismatch for ${def.id}`, undefined, 500);
      }
      agents.set(def.id, agent);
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
        loops.set(segment, deriveLoopRuntime(workflow, agents, segment, config, now));
      }
    }

    const comments = new Map<string, Comment[]>();
    for (const def of workflow.agents) {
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
    for (const def of workflow.agents) {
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
        if (question.agent_id !== def.id) {
          throw new AppError(
            'internal_error',
            `question ${question.id} belongs to ${question.agent_id}, not ${def.id}`,
            undefined,
            500,
          );
        }
      }
      list.sort((a, b) => a.seq - b.seq);
      questions.set(def.id, list);
    }

    const ownerRequests = new Map<string, OwnerRequest[]>();
    for (const def of workflow.agents) {
      let list: OwnerRequest[] = [];
      try {
        const raw = await fs.readFile(
          path.join(this.progressDir, 'owner-requests', `${def.id}.json`),
          'utf8',
        );
        list = z.array(ownerRequestSchema).parse(JSON.parse(raw));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new AppError(
            'internal_error',
            `owner requests file is invalid for ${def.id}: ${(err as Error).message}`,
            undefined,
            500,
          );
        }
      }
      for (const request of list) {
        if (request.agent_id !== def.id) {
          throw new AppError(
            'internal_error',
            `owner request ${request.id} belongs to ${request.agent_id}, not ${def.id}`,
            undefined,
            500,
          );
        }
      }
      ownerRequests.set(def.id, list);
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
    for (const def of workflow.agents) {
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

    const mcpServers = new Map<string, { server: McpServer; sha256: string }>();
    const mcpDir = path.join(this.progressDir, 'mcp-servers');
    let mcpFiles: string[] = [];
    try {
      mcpFiles = (await fs.readdir(mcpDir)).filter((file) => /\.(ya?ml|json)$/i.test(file));
    } catch {
      mcpFiles = [];
    }
    for (const file of mcpFiles) {
      try {
        const raw = await fs.readFile(path.join(mcpDir, file), 'utf8');
        const server = mcpServerSchema.parse(YAML.parse(raw));
        mcpServers.set(server.id, { server, sha256: sha256(raw) });
      } catch (err) {
        throw new AppError(
          'internal_error',
          `MCP server snapshot is invalid: ${file}: ${(err as Error).message}`,
          undefined,
          500,
        );
      }
    }
    for (const def of workflow.agents) {
      for (const binding of def.ai?.mcp ?? []) {
        if (!mcpServers.has(binding.server)) {
          throw new AppError(
            'internal_error',
            `project MCP server snapshot is missing: ${binding.server}`,
            undefined,
            500,
          );
        }
      }
    }

    const lastSeq = await this.readLastSeq();
    const inbox = buildInbox(
      meta,
      workflow,
      agents,
      now,
      questions,
      this.inboxOptions(meta.id, graph, ownerRequests),
    );
    this.state = {
      meta,
      workflow,
      graph,
      agents,
      loops,
      comments,
      questions,
      ownerRequests,
      skills,
      mcpServers,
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
      state.agents,
      this.now(),
      state.questions,
      this.inboxOptions(state.meta.id, state.graph, state.ownerRequests),
    );
    state.inbox = inbox;
    if (state.corrupt) return;
    await atomicWrite(path.join(this.progressDir, 'inbox', 'inbox.json'), toJson(inbox));
    for (const def of state.workflow.agents) {
      const agent = state.agents.get(def.id);
      if (!agent?.last_decision) continue;
      await atomicWrite(
        path.join(this.workspaceDir, 'records', `${def.id}.md`),
        buildRecord(state.meta, def, agent),
      );
    }
  }

  /**
   * Derivation inputs shared with the notification layer: the analyzed graph
   * and the scheduler's pending-coordinator check, so the Inbox item set is
   * exactly the set external notifications deliver.
   */
  private inboxOptions(
    projectId: string,
    graph: WorkflowGraphInfo,
    ownerRequests?: Map<string, OwnerRequest[]>,
  ): InboxDerivationOptions {
    return {
      graph,
      ...(ownerRequests ? { ownerRequests } : {}),
      isCoordinatorPending: (agentId) =>
        this.options.scheduler.hasPendingCoordinator?.(projectId, agentId) ?? false,
    };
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
      agents: new Map([...state.agents].map(([id, agent]) => [id, structuredClone(agent)])),
      loops: new Map(
        [...state.loops].map(([id, loop]) => [id, structuredClone(loop)]),
      ),
      comments: new Map([...state.comments].map(([id, list]) => [id, structuredClone(list)])),
      questions: new Map(
        [...state.questions].map(([id, list]) => [id, structuredClone(list)]),
      ),
      ownerRequests: new Map(
        [...state.ownerRequests].map(([id, list]) => [id, structuredClone(list)]),
      ),
    };
  }

  private makeEngine(
    draftAgents: Map<string, AgentState>,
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
      agents: draftAgents,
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
      const emit: CommandContext['emit'] = (type, agentId, data, round) => {
        seq += 1;
        events.push({ seq, commandId, at: now, actor, type, agentId, round, data });
      };
      const records = new Map<string, string>();
      const engine = this.makeEngine(draft.agents, emit, now);
      engine.loops = draft.loops;
      const ctx: CommandContext = { commandId, actor, now, draft, engine, records, emit };
      const result = await fn(ctx);
      this.reconcileOwnerRequests(ctx);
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
    const changedAgentIds: string[] = [];
    let changed = false;

    for (const [id, agent] of draft.agents) {
      const old = state.agents.get(id);
      if (!old) {
        changed = true;
        agent.revision = agent.revision + 1;
        agent.updated_at = info.at;
        changedAgentIds.push(id);
        files.push({ path: `progress/agents/${id}/agent.yaml`, content: toYaml(agent) });
        continue;
      }
      if (JSON.stringify(old) !== JSON.stringify(agent)) {
        agent.revision = old.revision + 1;
        agent.updated_at = info.at;
        changed = true;
        changedAgentIds.push(id);
        files.push({ path: `progress/agents/${id}/agent.yaml`, content: toYaml(agent) });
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

    for (const [id, list] of draft.ownerRequests) {
      const old = state.ownerRequests.get(id) ?? [];
      if (JSON.stringify(old) !== JSON.stringify(list)) {
        changed = true;
        files.push({ path: `progress/owner-requests/${id}.json`, content: toJson(list) });
      }
    }

    let workspaceChanged = false;
    for (const [agentId, content] of records) {
      files.push({ path: `workspace/records/${agentId}.md`, content });
      changed = true;
      workspaceChanged = true;
    }

    if (!changed && events.length === 0) return;

    draft.meta.revision = state.meta.revision + 1;
    files.push({ path: 'progress/project.yaml', content: toYaml(draft.meta) });
    const inbox = buildInbox(
      draft.meta,
      state.workflow,
      draft.agents,
      info.at,
      draft.questions,
      this.inboxOptions(draft.meta.id, state.graph, draft.ownerRequests),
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
    state.agents = draft.agents;
    state.loops = draft.loops;
    state.comments = draft.comments;
    state.questions = draft.questions;
    state.ownerRequests = draft.ownerRequests;
    if (events.length > 0) state.lastSeq = events[events.length - 1]!.seq;
    state.inbox = inbox;

    this.afterCommit({
      changedAgentIds,
      workspaceChanged,
      events,
      at: info.at,
    });
  }

  private afterCommit(info: {
    changedAgentIds: string[];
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
    for (const agentId of info.changedAgentIds) {
      sse({ type: 'project.agent.changed', projectId, agentId });
    }
    if (info.workspaceChanged) {
      sse({ type: 'workspace.changed', projectId });
    }
    sse({ type: 'inbox.changed', projectId });
    if (
      info.events.some(
        (e) =>
          e.type.startsWith('agent.ai.') ||
          e.type.startsWith('agent.gate.') ||
          e.type.startsWith('coordinator.'),
      )
    ) {
      sse({ type: 'attempt.changed', projectId });
    }
    this.enqueuePendingAi();
    this.enqueueCoordinatorsForEvents(info.events);
    try {
      this.options.onCommit?.(projectId);
    } catch (err) {
      this.options.log?.('commit hook failed', { error: String((err as Error).message) });
    }
  }

  private enqueuePendingAi(): void {
    const state = this.state;
    if (!state || state.corrupt) return;
    // A paused project does not advance: resumed agents are enqueued on resume.
    if (state.meta.paused_at) return;
    for (const agent of state.agents.values()) {
      if (
        agent.status === 'running' &&
        agent.phase === 'ai_drafting' &&
        !agent.ai.active_attempt_id
      ) {
        this.options.scheduler.enqueue(state.meta.id, agent.agent_id, agent.round);
      }
    }
  }

  private enqueueCoordinatorsForEvents(events: ProjectEvent[]): void {
    for (const event of events) {
      // A resumed project re-arms coordinator recovery for failures that were
      // still waiting for a coordinator when the project was paused.
      if (event.type === 'project.resumed') {
        this.enqueuePendingCoordinators();
        continue;
      }
      if (!event.agentId) continue;
      if (event.type === 'agent.failed') {
        this.enqueueCoordinatorIfEligible(event.agentId);
      } else if (event.type === 'agent.gate.requested') {
        this.enqueueGateCoordinatorIfEligible(event.agentId);
      }
    }
  }

  /**
   * Re-arm coordinator work for failed agents whose coordinator job was only
   * queued in memory (it is lost on restart) or was suppressed by a pause. A
   * failed agent with unused coordinator budget but no coordinator job would
   * otherwise stay silently failed: no coordinator, and no owner item either
   * (the owner-attention derivation hides a failure only while the coordinator
   * can still recover it, so the same predicate decides what to re-arm).
   */
  private enqueuePendingCoordinators(): void {
    const state = this.state;
    if (!state || state.corrupt) return;
    if (state.meta.paused_at) return;
    const projectId = state.meta.id;
    const isCoordinatorPending = (agentId: string) =>
      this.options.scheduler.hasPendingCoordinator?.(projectId, agentId) ?? false;
    for (const agent of state.agents.values()) {
      if (agent.status !== 'failed') continue;
      const def = state.workflow.agents.find((candidate) => candidate.id === agent.agent_id);
      if (!def) continue;
      const pending = coordinatorAutoRecoveryPending({
        projectId,
        workflow: state.workflow,
        def,
        agent,
        agents: state.agents,
        loops: state.loops,
        graph: state.graph,
        isCoordinatorPending,
      });
      if (pending) this.enqueueCoordinatorIfEligible(agent.agent_id);
    }
  }

  private enqueueCoordinatorIfEligible(agentId: string): void {
    const state = this.state;
    if (!state || state.corrupt) return;
    if (state.meta.paused_at) return;
    const agent = state.agents.get(agentId);
    const def = state.workflow.agents.find((candidate) => candidate.id === agentId);
    if (!agent || !def) return;
    if (agent.coordinator.active_attempt_id) return;
    if (
      !coordinatorCanStartAttempt({
        workflow: state.workflow,
        def,
        agent,
        loops: state.loops,
      })
    ) {
      return;
    }
    this.options.scheduler.enqueueCoordinator(state.meta.id, agentId);
  }

  private enqueueGateCoordinatorIfEligible(agentId: string): void {
    const state = this.state;
    if (!state || state.corrupt) return;
    if (state.meta.paused_at) return;
    const agent = state.agents.get(agentId);
    const def = state.workflow.agents.find((candidate) => candidate.id === agentId);
    if (!agent || !def) return;
    if (agent.status !== 'running' || agent.phase !== 'awaiting_gate') return;
    if (agent.gate?.blocked_reason) return;
    if (agent.coordinator.active_attempt_id) return;
    const gate = gateForAgent(state.workflow, def);
    if (!gate?.enabled) return;
    const loop = state.loops.get(segmentOfAgent(def));
    if (loop?.status === 'failed') return;
    this.options.scheduler.enqueueCoordinator(state.meta.id, agentId, 'gate');
  }

  // ---------------------------------------------------------------------------
  // Snapshots
  // ---------------------------------------------------------------------------

  getSnapshot(): ProjectSnapshot {
    const state = this.requireLoaded();
    return {
      project: structuredClone(state.meta),
      workflow: structuredClone(state.workflow),
      agents: Object.fromEntries(
        [...state.agents].map(([id, agent]) => [id, structuredClone(agent)]),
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
      ownerRequests: Object.fromEntries(
        [...state.ownerRequests].map(([id, list]) => [id, structuredClone(list)]),
      ),
      inbox: structuredClone(state.inbox),
      status: deriveProjectStatus(state.agents.values(), {
        paused: Boolean(state.meta.paused_at),
      }),
      corrupt: state.corrupt,
    };
  }

  getAgent(agentId: string): AgentState | undefined {
    return this.getSnapshot().agents[agentId];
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

  private requireAgent(ctx: CommandContext, agentId: string): AgentState {
    const agent = ctx.draft.agents.get(agentId);
    if (!agent) throw notFound(`agent not found: ${agentId}`);
    return agent;
  }

  private assertAgentRevision(agent: AgentState, expected: number): void {
    if (agent.revision !== expected) {
      throw revisionConflict('agent revision mismatch', {
        expected,
        actual: agent.revision,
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
      if (![...c.draft.agents.values()].every((n) => n.status === 'not_run')) {
        throw stateConflict('project can only be started while every agent is not_run');
      }
      c.draft.meta.started_at = c.now;
      c.emit('project.started', undefined, { started_at: c.now });
      startProjectAgents(c.engine);
    });
  }

  async submit(agentId: string, expectedRevision: number): Promise<void> {
    await this.runCommand((c) => {
      const agent = this.requireAgent(c, agentId);
      this.assertAgentRevision(agent, expectedRevision);
      this.assertProjectNotPaused(c, 'submitting');
      const def = agentDef(c.engine, agentId);
      if (def.pass_method !== 'owner_submit') {
        throw preconditionFailed('Submit is only valid for owner_submit agents', {
          pass_method: def.pass_method,
        });
      }
      if (agent.status !== 'running') {
        throw stateConflict('Submit requires a running agent', { status: agent.status });
      }
      if (
        agent.phase === 'ai_drafting' ||
        agent.phase === 'awaiting_answer' ||
        agent.phase === 'waiting_for_worker'
      ) {
        throw stateConflict('Submit is not available while AI is running', {
          phase: agent.phase,
        });
      }
      if ((def.worker ?? 'local') === 'local') {
        if (!c.engine.probe.inputsSatisfied(def)) {
          throw preconditionFailed('required inputs are missing');
        }
      }
      passAgent(c.engine, agent, 'owner_submit');
    });
  }

  async approve(agentId: string, expectedRevision: number, comment?: string): Promise<void> {
    await this.runCommand((c) => {
      const agent = this.requireAgent(c, agentId);
      this.assertAgentRevision(agent, expectedRevision);
      this.assertProjectNotPaused(c, 'approving');
      const def = agentDef(c.engine, agentId);
      if (def.pass_method !== 'review') {
        throw preconditionFailed('Approve is only valid for review agents', {
          pass_method: def.pass_method,
        });
      }
      if (agent.status !== 'running' || agent.phase !== 'awaiting_review') {
        throw stateConflict('Approve requires a review agent awaiting review', {
          status: agent.status,
          phase: agent.phase,
        });
      }
      if ((def.worker ?? 'local') === 'local') {
        if (!c.engine.probe.inputsSatisfied(def)) {
          throw preconditionFailed('required inputs are missing');
        }
      }
      this.applyDecision(c, agent, def, 'approve', comment);
      c.emit('review.approved', agent.agent_id, { comment: comment?.trim() || null }, agent.round);
      passAgent(c.engine, agent, 'owner', { decision: 'approve' });
    });
  }

  async reject(agentId: string, expectedRevision: number, comment?: string): Promise<void> {
    await this.runCommand((c) => {
      const agent = this.requireAgent(c, agentId);
      this.assertAgentRevision(agent, expectedRevision);
      this.assertProjectNotPaused(c, 'rejecting');
      const def = agentDef(c.engine, agentId);
      if (def.pass_method !== 'review') {
        throw preconditionFailed('Reject is only valid for review agents', {
          pass_method: def.pass_method,
        });
      }
      if (agent.status !== 'running' || agent.phase !== 'awaiting_review') {
        throw stateConflict('Reject requires a review agent awaiting review', {
          status: agent.status,
          phase: agent.phase,
        });
      }
      this.applyDecision(c, agent, def, 'reject', comment);
      c.emit('review.rejected', agent.agent_id, { comment: comment?.trim() || null }, agent.round);
      failAgent(c.engine, agent, 'rejected');
    });
  }

  async retry(agentId: string, expectedRevision: number, note?: string): Promise<void> {
    const outcome = await this.runCommand((c) => {
      const agent = this.requireAgent(c, agentId);
      this.assertAgentRevision(agent, expectedRevision);
      this.assertProjectNotPaused(c, 'retrying an agent');
      if (agent.status === 'not_run') {
        throw stateConflict('Retry requires an agent that has already run', {
          status: agent.status,
        });
      }
      if (agent.status === 'running') {
        throw stateConflict('Stop the running agent before retrying it', {
          status: agent.status,
          phase: agent.phase,
        });
      }
      const affected = c.engine.graph.downstream.get(agentId) ?? [agentId];
      const abort = this.detachRetryAttempts(c, affected);
      applyRetry(c.engine, agentId, {
        by: 'owner',
        note,
        resetCoordinatorBudget: true,
      });
      return abort;
    });
    this.completeRetryAbort(outcome);
  }

  /**
   * Capture running attempts and open questions under agents that a retry will
   * reset. The caller aborts them after the state command commits.
   */
  private detachRetryAttempts(
    c: CommandContext,
    affectedIds: string[],
  ): {
    agentAttemptIds: string[];
    coordinatorAttemptIds: string[];
    closedQuestions: Array<{ id: string; reason: string | null }>;
  } {
    const agentAttemptIds: string[] = [];
    const coordinatorAttemptIds: string[] = [];
    const closedQuestions: Array<{ id: string; reason: string | null }> = [];
    for (const id of affectedIds) {
      const agent = c.draft.agents.get(id);
      if (!agent) continue;
      const attemptId = agent.ai.active_attempt_id;
      if (attemptId) {
        agentAttemptIds.push(attemptId);
        const closed = this.closeOpenQuestions(
          c,
          agent.agent_id,
          'attempt_aborted',
          (question) => question.attempt_id === attemptId,
        );
        for (const question of closed) {
          closedQuestions.push({ id: question.id, reason: question.close_reason });
        }
        c.emit(
          'agent.ai.attempt_finished',
          agent.agent_id,
          {
            attempt: agent.ai.attempt,
            status: 'failed',
            code: 'aborted_by_retry',
            attempt_id: attemptId,
          },
          agent.round,
        );
      }
      const coordinatorAttemptId = agent.coordinator.active_attempt_id;
      if (coordinatorAttemptId) {
        coordinatorAttemptIds.push(coordinatorAttemptId);
        c.emit(
          'coordinator.failed',
          agent.agent_id,
          {
            attempt_id: coordinatorAttemptId,
            code: 'aborted_by_retry',
            message: 'coordinator attempt was superseded by a retry',
          },
          agent.round,
        );
      }
    }
    return { agentAttemptIds, coordinatorAttemptIds, closedQuestions };
  }

  private completeRetryAbort(outcome: {
    agentAttemptIds: string[];
    coordinatorAttemptIds: string[];
    closedQuestions: Array<{ id: string; reason: string | null }>;
  }): void {
    for (const attemptId of outcome.agentAttemptIds) {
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

  async triggerCoordinator(agentId: string, expectedRevision: number): Promise<void> {
    await this.enqueueSerial(async () => {
      const state = this.requireLoaded();
      if (state.corrupt) {
        throw stateConflict(
          'project configuration is corrupt (workflow digest mismatch); the project is read-only',
        );
      }
      const agent = state.agents.get(agentId);
      if (!agent) throw notFound(`agent not found: ${agentId}`);
      if (agent.revision !== expectedRevision) {
        throw revisionConflict('agent revision mismatch', {
          expected: expectedRevision,
          actual: agent.revision,
        });
      }
      if (state.meta.paused_at) {
        throw stateConflict('project is paused; resume the project before asking the coordinator', {
          paused_at: state.meta.paused_at,
        });
      }
      if (agent.status !== 'failed') {
        throw stateConflict('Coordinator can only be asked about a failed agent', {
          status: agent.status,
        });
      }
      if (agent.coordinator.active_attempt_id) {
        throw stateConflict('A coordinator attempt is already running for this agent');
      }
      const def = state.workflow.agents.find((candidate) => candidate.id === agentId);
      if (!def) throw notFound(`agent definition not found: ${agentId}`);
      const coordinator = coordinatorForAgent(state.workflow, def);
      if (!coordinator) throw stateConflict('this workflow has no coordinator');
      const loop = state.loops.get(segmentOfAgent(def));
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
        agent.coordinator.calls >= maxCalls ||
        (maxTokens !== undefined && agent.coordinator.tokens >= maxTokens)
      ) {
        throw stateConflict('the coordinator budget for this agent is exhausted', {
          calls: agent.coordinator.calls,
          max_calls: maxCalls,
          tokens: agent.coordinator.tokens,
          max_tokens: maxTokens ?? null,
        });
      }
      this.options.scheduler.enqueueCoordinator(state.meta.id, agentId);
    });
  }

  async addComment(agentId: string, body: string): Promise<Comment> {
    return this.runCommand((c) => {
      const agent = this.requireAgent(c, agentId);
      const text = body.trim();
      if (!text) throw preconditionFailed('comment body must not be empty');
      const comment: Comment = {
        id: randomId('cmt'),
        agentId,
        author: c.draft.meta.owner.id,
        createdAt: c.now,
        body: text,
        status: 'open',
        resolvedAt: null,
      };
      const list = c.draft.comments.get(agentId) ?? [];
      list.push(comment);
      c.draft.comments.set(agentId, list);
      c.emit('comment.added', agent.agent_id, { commentId: comment.id }, agent.round);
      return comment;
    });
  }

  async setCommentStatus(
    agentId: string,
    commentId: string,
    status: 'open' | 'resolved',
  ): Promise<Comment> {
    return this.runCommand((c) => {
      const agent = this.requireAgent(c, agentId);
      const list = c.draft.comments.get(agentId) ?? [];
      const comment = list.find((cm) => cm.id === commentId);
      if (!comment) throw notFound(`comment not found: ${commentId}`);
      if (comment.status !== status) {
        comment.status = status;
        comment.resolvedAt = status === 'resolved' ? c.now : null;
        if (status === 'resolved') {
          c.emit('comment.resolved', agent.agent_id, { commentId }, agent.round);
        }
      }
      return structuredClone(comment);
    });
  }

  private applyDecision(
    c: CommandContext,
    agent: AgentState,
    def: WorkflowAgent,
    decision: 'approve' | 'reject',
    comment?: string,
  ): void {
    const openComments = (c.draft.comments.get(agent.agent_id) ?? [])
      .filter((cm) => cm.status === 'open')
      .map((cm) => cm.body);
    agent.last_decision = {
      decision,
      round: agent.round,
      at: c.now,
      by: c.draft.meta.owner.id,
      ...(comment?.trim() ? { comment: comment.trim() } : {}),
      references: this.collectReferences(def),
      open_comments: openComments,
    };
    c.records.set(agent.agent_id, buildRecord(c.draft.meta, def, agent));
  }

  private collectReferences(def: WorkflowAgent): ContentDigest[] {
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
    agentId: string,
    reason: AgentQuestionCloseReason,
    filter?: (question: AgentQuestion) => boolean,
  ): AgentQuestion[] {
    const list = c.draft.questions.get(agentId) ?? [];
    const closed: AgentQuestion[] = [];
    for (const question of list) {
      if (question.status !== 'open') continue;
      if (filter && !filter(question)) continue;
      question.status = 'closed';
      question.closed_at = c.now;
      question.close_reason = reason;
      closed.push(question);
      c.emit(
        'agent.ai.question_closed',
        agentId,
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
        const agent = [...c.draft.agents.values()].find(
          (candidate) => candidate.ai.active_attempt_id === attemptId,
        );
        if (!agent) {
          throw new WorkerToolError('attempt_inactive', 'attempt is not active');
        }
        if (agent.status !== 'running') {
          throw new WorkerToolError(
            'attempt_inactive',
            `attempt is not active while agent is ${agent.status}`,
          );
        }
        if (agent.phase === 'awaiting_answer') {
          throw new WorkerToolError(
            'question_pending',
            'another question for this agent is already waiting for an answer',
          );
        }
        if (agent.phase !== 'ai_drafting') {
          throw new WorkerToolError(
            'attempt_inactive',
            `attempt is not active while agent phase is ${agent.phase ?? 'none'}`,
          );
        }
        const def = agentDef(c.engine, agent.agent_id);
        if (!def.ai) {
          throw new WorkerToolError('questions_disabled', 'agent has no AI worker');
        }
        const level = def.ai.ask_user_level ?? 'off';
        const limit = askUserLevelLimit(level);
        if (level === 'off' || limit <= 0) {
          throw new WorkerToolError(
            'questions_disabled',
            'agent questions are disabled for this agent',
          );
        }
        const list = c.draft.questions.get(agent.agent_id) ?? [];
        const usedThisRound = list.filter((q) => q.round === agent.round).length;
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
          agent_id: agent.agent_id,
          round: agent.round,
          attempt_id: attemptId,
          attempt: agent.ai.attempt,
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
          c.draft.questions.set(agent.agent_id, list);
          setAgentPhase(c.engine, agent, 'awaiting_answer', null);
          this.options.scheduler.pauseTimeout?.(attemptId);
          paused = true;
          c.emit(
            'agent.ai.question_asked',
            agent.agent_id,
            {
              question_id: record.id,
              attempt_id: attemptId,
              attempt: record.attempt,
              level,
              limit,
              question: text,
            },
            agent.round,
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
    agentId: string,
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
      const agent = this.requireAgent(c, agentId);
      this.assertAgentRevision(agent, expectedRevision);
      this.assertProjectNotPaused(c, 'answering a question');
      if (agent.status !== 'running' || agent.phase !== 'awaiting_answer') {
        throw stateConflict('answer requires an agent awaiting an answer', {
          status: agent.status,
          phase: agent.phase,
        });
      }
      const list = c.draft.questions.get(agentId) ?? [];
      const question = list.find((q) => q.id === questionId);
      if (!question) throw notFound(`question not found: ${questionId}`);
      if (question.status !== 'open') {
        throw stateConflict('question is not waiting for an answer', {
          status: question.status,
        });
      }
      if (
        !agent.ai.active_attempt_id ||
        question.attempt_id !== agent.ai.active_attempt_id ||
        question.round !== agent.round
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
      c.draft.questions.set(agentId, list);
      setAgentPhase(c.engine, agent, 'ai_drafting', null);
      c.emit(
        'agent.ai.question_answered',
        agent.agent_id,
        {
          question_id: question.id,
          attempt_id: question.attempt_id,
          answer: text,
        },
        agent.round,
      );
      return structuredClone(question);
    });
    this.options.scheduler.resumeTimeout?.(answered.attempt_id);
    this.questionBroker.resolve(answered.id, { status: 'answered', answer: text });
    return answered;
  }

  // ---------------------------------------------------------------------------
  // Owner action requests
  // ---------------------------------------------------------------------------

  private closeOwnerRequests(
    c: CommandContext,
    agentId: string,
    resolvedBy: OwnerRequestResolvedBy,
    filter: (request: OwnerRequest) => boolean,
  ): OwnerRequest[] {
    const list = c.draft.ownerRequests.get(agentId) ?? [];
    const closed: OwnerRequest[] = [];
    for (const request of list) {
      if (request.status !== 'open') continue;
      if (!filter(request)) continue;
      request.status = 'closed';
      request.resolved_at = c.now;
      request.resolved_by = resolvedBy;
      closed.push(request);
      c.emit(
        'agent.owner_request.closed',
        agentId,
        { request_id: request.id, resolved_by: resolvedBy },
        request.round,
      );
    }
    return closed;
  }

  /**
   * Automatic lifecycle cleanup for owner action requests, applied on every
   * committed command:
   * - an agent entering a new round closes its still-open requests of earlier
   *   rounds (round_end);
   * - a retry that resets an agent to `not_run` closes its open requests
   *   (round_end).
   * A request deliberately stays open when its requesting agent merely passes:
   * the owner may still have to act outside the workflow (review and merge a
   * pull request). It disappears on `resolveOwnerAction` or the rules above.
   */
  private reconcileOwnerRequests(c: CommandContext): void {
    const state = this.state;
    if (!state) return;
    for (const [agentId, agent] of c.draft.agents) {
      const list = c.draft.ownerRequests.get(agentId) ?? [];
      if (list.length === 0) continue;
      const previous = state.agents.get(agentId);
      if (!previous) continue;
      const roundAdvanced = agent.round > previous.round;
      const retried = previous.status !== 'not_run' && agent.status === 'not_run';
      if (!roundAdvanced && !retried) continue;
      this.closeOwnerRequests(
        c,
        agentId,
        'round_end',
        (request) => retried || request.round < agent.round,
      );
    }
  }

  /**
   * Record an owner action request for the active attempt (or return the
   * existing record with the same stable `id` — idempotent, no duplicate event,
   * no repeated notification). Writes only the owner-request record: it never
   * changes the agent state machine and never blocks.
   */
  async requestOwnerAction(
    attemptId: string,
    input: { id?: unknown; title?: unknown; message?: unknown; url?: unknown },
  ): Promise<OwnerRequest> {
    let id: string;
    if (
      input.id === undefined ||
      input.id === null ||
      (typeof input.id === 'string' && input.id.trim() === '')
    ) {
      id = randomId('or');
    } else {
      if (typeof input.id !== 'string') {
        throw new WorkerToolError('invalid_owner_request', '"id" must be a string');
      }
      id = input.id.replace(/\s+/g, ' ').trim();
      if (!id || id.length > OWNER_REQUEST_ID_MAX) {
        throw new WorkerToolError(
          'invalid_owner_request',
          `"id" must be at most ${OWNER_REQUEST_ID_MAX} characters`,
        );
      }
      if (/[\u0000-\u001f\u007f]/.test(id)) {
        throw new WorkerToolError(
          'invalid_owner_request',
          '"id" must not contain control characters',
        );
      }
    }
    const title = normalizeOwnerRequestText(input.title, OWNER_REQUEST_TITLE_MAX);
    if (!title) {
      throw new WorkerToolError('invalid_owner_request', '"title" must be a non-empty string');
    }
    const message = normalizeOwnerRequestText(input.message, OWNER_REQUEST_MESSAGE_MAX);
    if (!message) {
      throw new WorkerToolError('invalid_owner_request', '"message" must be a non-empty string');
    }
    let url: string | null = null;
    if (
      input.url !== undefined &&
      input.url !== null &&
      !(typeof input.url === 'string' && input.url.trim() === '')
    ) {
      if (typeof input.url !== 'string') {
        throw new WorkerToolError('invalid_url', '"url" must be a string');
      }
      const safe = safeHttpUrl(input.url);
      if (!safe) {
        throw new WorkerToolError(
          'invalid_url',
          `"url" must be an http/https URL without userinfo, at most ${OWNER_REQUEST_URL_MAX} characters`,
        );
      }
      url = safe;
    }
    const outcome = await this.runCommand(
      (c) => {
        const agent = [...c.draft.agents.values()].find(
          (candidate) => candidate.ai.active_attempt_id === attemptId,
        );
        if (!agent) {
          throw new WorkerToolError('attempt_inactive', 'attempt is not active');
        }
        if (agent.status !== 'running') {
          throw new WorkerToolError(
            'attempt_inactive',
            `attempt is not active while agent is ${agent.status}`,
          );
        }
        if (agent.phase !== 'ai_drafting') {
          throw new WorkerToolError(
            'attempt_inactive',
            `attempt is not active while agent phase is ${agent.phase ?? 'none'}`,
          );
        }
        const list = c.draft.ownerRequests.get(agent.agent_id) ?? [];
        const existing = list.find((request) => request.id === id);
        if (existing) return { record: structuredClone(existing), created: false };
        // Owner-request ids are project-wide idempotency keys: if another agent
        // already owns this id, `resolveOwnerAction` (which resolves the first
        // match across agents) would be ambiguous. Reject instead of allowing it.
        for (const [ownerAgentId, requests] of c.draft.ownerRequests) {
          if (ownerAgentId === agent.agent_id) continue;
          if (requests.some((request) => request.id === id)) {
            throw new WorkerToolError(
              'invalid_owner_request',
              `"id" is already used by agent ${ownerAgentId}`,
            );
          }
        }
        const record: OwnerRequest = {
          schema: 'owner-request/v1',
          id,
          agent_id: agent.agent_id,
          round: agent.round,
          attempt_id: attemptId,
          title,
          message,
          url,
          created_at: c.now,
          status: 'open',
          resolved_at: null,
          resolved_by: null,
        };
        list.push(record);
        c.draft.ownerRequests.set(agent.agent_id, list);
        c.emit(
          'agent.owner_request.created',
          agent.agent_id,
          {
            request_id: record.id,
            attempt_id: attemptId,
            title: record.title,
            ...(record.url ? { url: record.url } : {}),
          },
          agent.round,
        );
        return { record: structuredClone(record), created: true };
      },
      { actor: { kind: 'ai', id: 'agent' } },
    );
    return outcome.record;
  }

  /**
   * Mark an open owner action request as resolved by the active attempt. The
   * request may belong to any agent of the project (for example mr-wait-merge
   * resolving the request mr-create raised). Unknown or already-closed ids are
   * a no-op so a retried caller stays idempotent.
   */
  async resolveOwnerAction(attemptId: string, requestId: string): Promise<OwnerRequest | null> {
    const id = typeof requestId === 'string' ? requestId.replace(/\s+/g, ' ').trim() : '';
    if (!id) {
      throw new WorkerToolError('invalid_owner_request', '"id" must be a non-empty string');
    }
    return this.runCommand(
      (c) => {
        const agent = [...c.draft.agents.values()].find(
          (candidate) => candidate.ai.active_attempt_id === attemptId,
        );
        if (!agent) {
          throw new WorkerToolError('attempt_inactive', 'attempt is not active');
        }
        if (agent.status !== 'running') {
          throw new WorkerToolError(
            'attempt_inactive',
            `attempt is not active while agent is ${agent.status}`,
          );
        }
        if (agent.phase !== 'ai_drafting') {
          throw new WorkerToolError(
            'attempt_inactive',
            `attempt is not active while agent phase is ${agent.phase ?? 'none'}`,
          );
        }
        for (const [agentId, list] of c.draft.ownerRequests) {
          const request = list.find((candidate) => candidate.id === id && candidate.status === 'open');
          if (!request) continue;
          request.status = 'resolved';
          request.resolved_at = c.now;
          request.resolved_by = 'agent';
          c.emit(
            'agent.owner_request.resolved',
            agentId,
            { request_id: request.id, resolved_by: 'agent', attempt_id: attemptId },
            request.round,
          );
          return structuredClone(request);
        }
        return null;
      },
      { actor: { kind: 'ai', id: 'agent' } },
    );
  }

  async stopAgent(agentId: string, expectedRevision: number): Promise<void> {
    const result = await this.runCommand((c) => {
      const agent = this.requireAgent(c, agentId);
      this.assertAgentRevision(agent, expectedRevision);
      this.assertProjectNotPaused(c, 'stopping an agent');
      if (agent.status !== 'running' || agent.phase !== 'awaiting_answer') {
        throw stateConflict('Stop agent requires an agent waiting for an answer', {
          status: agent.status,
          phase: agent.phase,
        });
      }
      const attemptId = agent.ai.active_attempt_id;
      if (!attemptId) {
        throw stateConflict('agent has no active AI attempt', { status: agent.status });
      }
      const closed = this.closeOpenQuestions(
        c,
        agent.agent_id,
        'stopped_by_owner',
        (question) => question.attempt_id === attemptId,
      );
      agent.ai.active_attempt_id = null;
      c.emit(
        'agent.ai.attempt_finished',
        agent.agent_id,
        {
          attempt: agent.ai.attempt,
          status: 'failed',
          code: 'aborted_by_owner',
          attempt_id: attemptId,
        },
        agent.round,
      );
      c.emit(
        'agent.ai.attempt_aborted_by_owner',
        agent.agent_id,
        {
          attempt_id: attemptId,
          question_ids: closed.map((question) => question.id),
        },
        agent.round,
      );
      failAgent(c.engine, agent, 'aborted_by_owner');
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

  private requireBlockedGate(
    c: CommandContext,
    agentId: string,
    expectedRevision: number,
    action: string,
  ): AgentState {
    const agent = this.requireAgent(c, agentId);
    this.assertAgentRevision(agent, expectedRevision);
    this.assertProjectNotPaused(c, action);
    if (agent.status !== 'running' || agent.phase !== 'awaiting_gate') {
      throw stateConflict('this action requires an agent waiting at the coordinator gate', {
        status: agent.status,
        phase: agent.phase,
      });
    }
    if (!agent.gate?.blocked_reason) {
      throw stateConflict('the coordinator gate is not waiting for the owner', {
        blocked_reason: null,
      });
    }
    return agent;
  }

  /** Owner accepts the node's completion: it passes and its downstream unlocks. */
  async acceptGate(agentId: string, expectedRevision: number): Promise<void> {
    await this.runCommand((c) => {
      const agent = this.requireBlockedGate(
        c,
        agentId,
        expectedRevision,
        'accepting the coordinator gate',
      );
      const def = agentDef(c.engine, agent.agent_id);
      const loop = c.draft.loops.get(segmentOfAgent(def));
      const coordinator = coordinatorForAgent(c.engine.workflow, def);
      const maxReturns = coordinator
        ? gateMaxReturns(coordinator, agent.agent_id, loop)
        : agent.gate?.max_returns ?? null;
      const returns = agent.gate?.returns ?? gateReturnsForAgent(loop, agent.agent_id);
      c.emit(
        'agent.gate.proceeded',
        agent.agent_id,
        { by: 'owner', returns, max_returns: maxReturns },
        agent.round,
      );
      passAgent(c.engine, agent, 'owner', { gate: 'accept' });
    });
  }

  /** Owner grants one more return and asks the coordinator again. */
  async reopenGate(agentId: string, expectedRevision: number): Promise<void> {
    await this.runCommand((c) => {
      const agent = this.requireBlockedGate(
        c,
        agentId,
        expectedRevision,
        'reopening the coordinator gate',
      );
      const def = agentDef(c.engine, agent.agent_id);
      const segment = segmentOfAgent(def);
      const loop = c.draft.loops.get(segment);
      if (!loop) throw stateConflict('workflow segment loop state not found', { segment });
      const coordinator = coordinatorForAgent(c.engine.workflow, def);
      if (!coordinator) throw stateConflict('this workflow has no coordinator');
      // The owner grants one more return to this triggering agent only.
      loop.gate_return_bonus = {
        ...loop.gate_return_bonus,
        [agent.agent_id]: gateReturnBonusForAgent(loop, agent.agent_id) + 1,
      };
      loop.updated_at = c.now;
      const maxReturns = gateMaxReturns(coordinator, agent.agent_id, loop);
      const returns = gateReturnsForAgent(loop, agent.agent_id);
      agent.gate = {
        role: agent.gate?.role ?? null,
        peer_agent_id: agent.gate?.peer_agent_id ?? null,
        returns,
        max_returns: maxReturns,
        blocked_reason: null,
      };
      agent.updated_at = c.now;
      c.emit(
        'agent.gate.requested',
        agent.agent_id,
        { by: 'owner', returns, max_returns: maxReturns },
        agent.round,
      );
    });
  }

  /** Owner stops a blocked gate: the node fails with the owner-abort lock. */
  async stopGate(agentId: string, expectedRevision: number): Promise<void> {
    await this.runCommand((c) => {
      const agent = this.requireBlockedGate(
        c,
        agentId,
        expectedRevision,
        'stopping the coordinator gate',
      );
      const def = agentDef(c.engine, agent.agent_id);
      const loop = c.draft.loops.get(segmentOfAgent(def));
      const coordinator = coordinatorForAgent(c.engine.workflow, def);
      const maxReturns = coordinator
        ? gateMaxReturns(coordinator, agent.agent_id, loop)
        : agent.gate?.max_returns ?? null;
      const returns = agent.gate?.returns ?? gateReturnsForAgent(loop, agent.agent_id);
      c.emit(
        'agent.gate.blocked',
        agent.agent_id,
        {
          blocked_reason: 'owner_stopped',
          by: 'owner',
          returns,
          max_returns: maxReturns,
        },
        agent.round,
      );
      failAgent(c.engine, agent, 'aborted_by_owner');
      agent.gate = {
        role: null,
        peer_agent_id: null,
        returns,
        max_returns: maxReturns,
        blocked_reason: 'owner_stopped',
      };
    });
  }

  // ---------------------------------------------------------------------------
  // AI attempt preparation and completion
  // ---------------------------------------------------------------------------

  private environment(): Record<string, string> {
    return this.options.resolveEnvironment?.() ?? {};
  }

  private async stringParameterValues(def: WorkflowAgent): Promise<Record<string, string>> {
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
    agent: AgentState,
    def: WorkflowAgent,
    attemptNumber: number,
  ): Promise<TaskPackage> {
    const ai = def.ai;
    const worker = automatedWorker(def);
    if (!worker) throw new Error(`agent ${def.id} has no worker`);
    const openComments = (c.draft.comments.get(agent.agent_id) ?? [])
      .filter((cm) => cm.status === 'open')
      .map((cm) => ({ id: cm.id, body: cm.body }));
    const askUserLevel = ai?.ask_user_level ?? 'off';
    const questionLimit = askUserLevelLimit(askUserLevel);
    const agentQuestions = c.draft.questions.get(agent.agent_id) ?? [];
    const questionsUsed = agentQuestions.filter((q) => q.round === agent.round).length;
    const answeredQuestions = agentQuestions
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
    const mcp: TaskMcpServer[] = (ai?.mcp ?? []).map((binding) => {
      const snapshot = loaded.mcpServers.get(binding.server);
      if (!snapshot) {
        throw new Error(`MCP server snapshot is missing: ${binding.server}`);
      }
      const server = snapshot.server;
      return {
        id: server.id,
        name: server.name,
        revision: server.revision,
        sha256: snapshot.sha256,
        transport: server.transport,
        ...(server.transport === 'stdio'
          ? {
              command: server.command,
              args: [...server.args],
              env: { ...server.env },
            }
          : {
              url: server.url,
              headers: { ...server.headers },
              credentials: Object.fromEntries(
                Object.entries(server.credentials).map(([header, credential]) => [
                  header,
                  { ...credential },
                ]),
              ),
            }),
        tools: Array.isArray(binding.tools) ? [...binding.tools] : 'all',
      };
    });
    const loop = c.draft.loops.get(segmentOfAgent(def));
    const loopInfo =
      loop && loop.count > 1
        ? { segment: loop.segment, iteration: loop.iteration, count: loop.count }
        : undefined;
    return {
      role: 'agent' as const,
      projectId: c.draft.meta.id,
      projectName: c.draft.meta.name,
      agentId: agent.agent_id,
      agentTitle: def.title,
      round: agent.round,
      attempt: attemptNumber,
      ...(loopInfo ? { loop: loopInfo } : {}),
      passMethod: def.pass_method,
      prompt: (() => {
        if (!ai) return '';
        const base = renderParameterValues(
          renderEnvironmentValues(ai.prompt, this.environment()),
          parameterValues,
        );
        const parts = [base];
        const note = agent.retry_note?.trim();
        if (note) parts.push(`## Recovery instruction\n${note}`);
        if (gateForAgent(c.engine.workflow, def)?.enabled) {
          parts.push(
            [
              '## Completion statement (gate enabled workflow)',
              'When you finish, your final summary must state, in this order:',
              '1. what you produced and where (workspace paths);',
              '2. whether the workflow may continue to the next agent (yes / no);',
              '3. if an upstream agent must change something: which agent and what exactly',
              '   (for example: "code-implementer must fix I-1..I-3 in artifacts/code-review.md").',
            ].join('\n'),
          );
        }
        if (agent.resume_session_ref) {
          parts.push(
            [
              '## Resumed after a project pause',
              'This agent was interrupted by a project pause and the project has now resumed. This is the same round and the same agent attempt series: continue from where you were interrupted.',
              `Continue the runtime session "${agent.resume_session_ref}" instead of restarting; do not redo work that already finished in the workspace.`,
            ].join('\n'),
          );
        }
        return parts.join('\n\n');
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
      ...(mcp.length > 0 ? { mcp } : {}),
      rules: [
        'Work inside the workspace and any additional writable directories configured for the attempt. Workspace files may be read or written; records/ is system-managed and read-only.',
        'The stage prompt names the files to create or modify; a final chat summary does not replace workspace changes.',
        'Declared inputs are workspace paths this agent expects; the stage prompt says whether an input should be modified.',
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

  async prepareAttempt(agentId: string, round: number): Promise<AttemptJob | null> {
    return this.runCommand(
      async (c) => {
        const agent = c.draft.agents.get(agentId);
        if (!agent) return null;
        if (agent.status !== 'running') return null;
        if (agent.phase !== 'ai_drafting') return null;
        if (agent.round !== round) return null;
        if (agent.ai.active_attempt_id) return null;
        const def = agentDef(c.engine, agentId);
        const worker = automatedWorker(def);
        if (!worker) return null;
        const attemptNumber = agent.ai.attempt + 1;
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
            agent.ai.attempt = attemptNumber;
            c.emit(
              'agent.ai.attempt_started',
              agent.agent_id,
              {
                attempt: attemptNumber,
                agent_id: def.ai!.agent,
                ...(def.ai!.model ? { model: def.ai!.model } : {}),
              },
              agent.round,
            );
            c.emit(
              'agent.ai.attempt_finished',
              agent.agent_id,
              {
                attempt: attemptNumber,
                status: 'failed',
                code: 'agent_unavailable',
                detail: String((err as Error).message ?? err),
              },
              agent.round,
            );
            failAgent(c.engine, agent, 'agent_failed');
            return null;
          }
        }

        const attemptId = randomId('att');
        const attemptDir = path.join(this.progressDir, 'runtime', 'attempts', attemptId);
        const materials = await createAttemptMaterials({
          attemptDir,
          workspaceDir: this.workspaceDir,
        });
        const task = await this.buildTask(c, agent, def, attemptNumber);
        const retryNote = agent.retry_note;
        const timeoutMs = workerTimeoutSeconds(def) * 1000;
        const localContextPaths: AttemptContextPath[] =
          targetWorker === 'local' ? [...(this.options.resolveContextPaths?.() ?? [])] : [];
        const localContextPrompt =
          targetWorker === 'local' ? (this.options.resolveContextPrompt?.() ?? '') : '';
        const mcpEnvironment =
          targetWorker === 'local' && task.mcp && task.mcp.length > 0
            ? resolveMcpEnvironment(task.mcp, this.environment())
            : undefined;
        const request: AttemptRequest = {
          attemptId,
          projectId: c.draft.meta.id,
          agentId,
          round,
          attempt: attemptNumber,
          profile,
          task,
          materials,
          // After a pause the same round continues in a fresh attempt that
          // resumes the interrupted runtime session.
          ...(agent.resume_session_ref ? { sessionRef: agent.resume_session_ref } : {}),
          ...(localContextPaths.length > 0 ? { contextPaths: localContextPaths } : {}),
          ...(localContextPrompt.trim().length > 0
            ? { contextPrompt: localContextPrompt }
            : {}),
          ...(this.options.appDataDir ? { appDataDir: this.options.appDataDir } : {}),
          ...(mcpEnvironment && Object.keys(mcpEnvironment).length > 0
            ? { mcpEnvironment }
            : {}),
          timeoutMs,
        };
        const modelRoute: Record<string, unknown> = {};
        for (const key of ['provider', 'model', 'reasoningEffort', 'maxTokens']) {
          if (profile.options[key] !== undefined) modelRoute[key] = profile.options[key];
        }
        const manifest = {
          schema: 'attempt-manifest/v1',
          role: 'agent',
          attempt_id: attemptId,
          project_id: c.draft.meta.id,
          agent_id: agent.agent_id,
          round: agent.round,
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
          ...(task.mcp
            ? {
                mcp: task.mcp.map((server) => ({
                  id: server.id,
                  name: server.name,
                  revision: server.revision,
                  sha256: server.sha256,
                  transport: server.transport,
                  tools: server.tools,
                })),
              }
            : {}),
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
          ...(agent.resume_session_ref
            ? { resume_session_ref: agent.resume_session_ref }
            : {}),
        };
        await writeManifest(attemptDir, manifest);

        const { tools } = createAttemptTools({
          workspaceDir: this.workspaceDir,
          inputs: def.inputs,
        });
        const token = randomToken();
        agent.ai.attempt = attemptNumber;
        agent.ai.active_attempt_id = attemptId;
        if (agent.retry_note) agent.retry_note = null;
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
          role: 'agent',
          projectId: c.draft.meta.id,
          ...(this.options.workspaceId ? { workspaceId: this.options.workspaceId } : {}),
          agentId,
          round,
          token,
          tools,
          ...(transferContext ? { transfer: transferContext } : {}),
          active: true,
          createdAt: c.now,
        });
        c.emit(
          'agent.ai.attempt_started',
          agent.agent_id,
          {
            attempt: attemptNumber,
            runtime_id: profile.runtimeId,
            profile_id: profile.id,
            attempt_id: attemptId,
          },
          agent.round,
        );
        const runtimeDir = path.join(this.progressDir, 'runtime', profile.runtimeId);
        const job: AttemptJob = {
          role: 'agent',
          attemptId,
          projectId: c.draft.meta.id,
          agentId,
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
      const agent = [...state.agents.values()].find(
        (candidate) => candidate.coordinator.active_attempt_id === attemptId,
      );
      if (!agent) {
        throw stateConflict('coordinator attempt is not active');
      }
      if (this.coordinatorDecisions.has(attemptId)) {
        throw stateConflict('this coordinator attempt has already submitted a decision');
      }
      this.coordinatorDecisions.set(attemptId, decision);
    });
  }

  private async readAgentAttemptManifests(
    agentId: string,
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
        if (manifest.agent_id !== agentId) continue;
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
    triggerAgentId: string,
    agent: AgentState,
    def: WorkflowAgent,
    coordinator: NonNullable<
      ReturnType<typeof coordinatorForAgent>
    >,
    call: number,
    trigger: CoordinatorTrigger = 'failure',
  ): Promise<TaskPackage> {
    const segment = segmentOfAgent(def);
    const segmentAgents = c.engine.workflow.agents.filter(
      (candidate) => segmentOfAgent(candidate) === segment,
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
    if (trigger === 'gate') {
      // The return counters are listed once below, inside the gate section.
      lines.push(`Gate consultation: ${call} for trigger agent "${triggerAgentId}"`);
    } else {
      lines.push(`Coordinator call: ${call} of ${coordinatorMaxCalls(coordinator)} for trigger agent "${triggerAgentId}"`);
    }
    lines.push('');
    lines.push('## Coordinator instructions');
    lines.push('');
    lines.push(coordinator.prompt.trim());
    lines.push('');
    const manifests = await this.readAgentAttemptManifests(triggerAgentId);
    if (trigger === 'gate') {
      lines.push('## Gate consultation (node completed — this is NOT a failure)');
      lines.push('');
      lines.push(`- Agent: ${agent.agent_id} — ${def.title}`);
      lines.push(`- Round: ${agent.round} · Attempt: ${agent.ai.attempt}`);
      lines.push("- Completion statement (the agent's summary):");
      const latestWithSummary =
        manifests.find(
          (manifest) =>
            manifest.status === 'succeeded' &&
            typeof manifest.summary === 'string' &&
            String(manifest.summary).trim().length > 0,
        ) ??
        manifests.find(
          (manifest) =>
            typeof manifest.summary === 'string' &&
            String(manifest.summary).trim().length > 0,
        );
      const summaryText = latestWithSummary
        ? String(latestWithSummary.summary)
        : '(no summary recorded)';
      const boundedSummary =
        summaryText.length > 4000 ? `${summaryText.slice(0, 3999)}…` : summaryText;
      for (const line of boundedSummary.split('\n')) lines.push(`  ${line}`);
      lines.push('- Declared outputs:');
      if (def.outputs.length === 0) {
        lines.push('  - (none declared)');
      } else {
        for (const output of def.outputs) {
          lines.push(`  - \`${output.path}\` — ${this.outputStatus(output.path)}`);
        }
      }
      const gateReturns = gateReturnsForAgent(loop, triggerAgentId);
      const gateMax = gateMaxReturns(coordinator, triggerAgentId, loop);
      lines.push(
        `- Gate returns used by this triggering agent ("${triggerAgentId}"): ${gateReturns} of ${gateMax}`,
      );
      lines.push(
        '- Return quotas are per triggering agent: other agents in this segment keep their own returns.',
      );
      if (gateReturns >= gateMax) {
        lines.push('- No returns remain: retry will not be applied; choose proceed or noop.');
      }
      lines.push(
        `- Gate consultations in this segment so far: ${loop?.gate_consultations ?? call}`,
      );
      if (loop && loop.count > 1) {
        lines.push(`- Workflow loop: iteration ${loop.iteration} of ${loop.count}`);
      }
    } else {
      lines.push('## Triggering failure');
      lines.push('');
      lines.push(`- Agent: ${agent.agent_id} — ${def.title}`);
      lines.push(`- Round: ${agent.round}`);
      lines.push(`- Failure reason: ${agent.failure_reason ?? '(unknown)'}`);
      lines.push(`- Coordinator calls used for this failure: ${agent.coordinator.calls}`);
      if (coordinatorTokenLimit(coordinator) !== undefined) {
        lines.push(
          `- Coordinator tokens used for this failure: ${agent.coordinator.tokens} of ${coordinatorTokenLimit(coordinator)}`,
        );
      }
    }
    if (manifests.length > 0) {
      lines.push('');
      lines.push('### Recent attempts for the triggering agent');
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
    lines.push('Raw agent definitions and initial prompts (placeholders are not expanded):');
    lines.push('');
    for (const candidate of segmentAgents) {
      const state = c.draft.agents.get(candidate.id);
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
    const answeredQuestions = (c.draft.questions.get(triggerAgentId) ?? [])
      .filter((question) => question.status === 'answered' && question.answer !== null)
      .slice(-5);
    if (answeredQuestions.length > 0) {
      lines.push('');
      lines.push('### Recent answered questions for the triggering agent');
      lines.push('');
      for (const question of answeredQuestions) {
        lines.push(`- Q: ${question.question}`);
        lines.push(`  A: ${question.answer}`);
      }
    }
    lines.push('');
    lines.push('### Segment edges');
    lines.push('');
    const segmentAgentIds = new Set(segmentAgents.map((candidate) => candidate.id));
    const edges = c.engine.workflow.edges.filter(
      (edge) => segmentAgentIds.has(edge.from) && segmentAgentIds.has(edge.to),
    );
    if (edges.length === 0) {
      lines.push('(none recorded in the workflow definition)');
    } else {
      for (const edge of edges) lines.push(`- ${edge.from} -> ${edge.to}`);
    }
    lines.push('');
    lines.push('### Current states');
    lines.push('');
    for (const candidate of segmentAgents) {
      const state = c.draft.agents.get(candidate.id);
      if (!state) continue;
      lines.push(
        `- ${candidate.id} — ${state.status}, round ${state.round}${
          state.phase ? `, phase ${state.phase}` : ''
        }${state.failure_reason ? `, failure ${state.failure_reason}` : ''}`,
      );
    }
    if (agent.coordinator.last_decision) {
      lines.push('');
      lines.push('### Previous coordinator decision for this trigger');
      lines.push('');
      lines.push(
        `- ${agent.coordinator.last_decision.action}${
          agent.coordinator.last_decision.target_agent_id
            ? ` ${agent.coordinator.last_decision.target_agent_id}`
            : ''
        } — ${agent.coordinator.last_decision.reason}`,
      );
    }
    const eligible = segmentAgents
      .filter((candidate) => {
        const state = c.draft.agents.get(candidate.id);
        if (!state || (state.status !== 'passed' && state.status !== 'failed')) return false;
        if (trigger === 'gate') {
          if (candidate.id === triggerAgentId) return false;
          const ancestors = c.engine.graph.ancestors.get(triggerAgentId) ?? [];
          if (!ancestors.includes(candidate.id)) return false;
          if (!candidate.ai) return false;
        }
        return (
          coordinatorRetryBlockedBy(c.engine.graph, c.draft.agents, candidate.id) === null
        );
      })
      .map((candidate) => candidate.id);
    lines.push('');
    lines.push('## Eligible retry targets');
    lines.push('');
    if (trigger === 'gate') {
      lines.push(eligible.length > 0 ? eligible.join(', ') : '(none — choose proceed or noop)');
    } else {
      lines.push(
        eligible.length > 0
          ? eligible.join(', ')
          : '(none — take no action or ask the owner to resolve the failure)',
      );
    }
    lines.push('');
    lines.push('## Decision rules');
    lines.push('');
    if (trigger === 'gate') {
      const maxReturns = gateMaxReturns(coordinator, triggerAgentId, loop);
      const returns = gateReturnsForAgent(loop, triggerAgentId);
      lines.push(
        '- This node has COMPLETED. Decide whether the workflow may continue to its downstream agents.',
      );
      lines.push(
        '- {"action":"proceed","reason":"..."} lets this node pass and unlocks its downstream agents.',
      );
      lines.push(
        '- {"action":"retry","target_agent_id":"<id>","reason":"..."} sends an upstream agent back: it resets that agent and every reachable downstream agent (including the node asking now) and re-executes them; your reason is injected into the target\'s next prompt.',
      );
      lines.push(
        `- This triggering agent ("${triggerAgentId}") has its own return quota: ${returns} of ${maxReturns} used. Each agent that triggers a return has a separate quota. When this agent's limit is reached a retry is not applied and the owner decides.`,
      );
      lines.push(
        '- {"action":"noop","reason":"..."} hands the decision to the owner; the node stays waiting.',
      );
      lines.push(
        '- A retry target must be an upstream (ancestor) agent of the asking node in this segment that has already run, has an AI worker, is not running now, and is not blocked by a human Reject/Stop/Cancel lock.',
      );
      lines.push(
        '- You may read workspace files, but you must not create, modify, or delete workspace files, workflow definitions, prompts, or parameters.',
      );
      lines.push(
        '- Submit exactly one decision with the workflow_coordinator_decide tool: {"action":"proceed","reason":"..."}, {"action":"retry","target_agent_id":"<id>","reason":"..."} or {"action":"noop","reason":"..."}.',
      );
    } else {
      lines.push(
        '- Retrying a target resets that target and every reachable downstream agent (including passed review gates) and re-executes them in dependency order.',
      );
      lines.push(
        '- A target must be an agent in this workflow segment that has already run and is not running.',
      );
      lines.push(
        '- A target is ineligible when it, or any descendant that would be rerun with it, has a human Reject/Stop/Cancel lock. Those locks must be cleared by an owner retry.',
      );
      lines.push(
        '- The retry reason is injected into the target agent prompt for its next attempt. It does not modify the workflow definition.',
      );
      lines.push(
        '- You may read workspace files, but you must not create, modify, or delete workspace files, workflow definitions, prompts, or parameters.',
      );
      lines.push(
        '- Submit exactly one decision with the workflow_coordinator_decide tool: {"action":"retry","target_agent_id":"<id>","reason":"..."} or {"action":"noop","reason":"..."}.',
      );
      lines.push('');
      lines.push(
        'Choose "noop" when the failure cannot be addressed by rerunning an agent in this segment.',
      );
    }
    if (trigger === 'gate') {
      lines.push('');
      lines.push(
        'Choose "noop" when the decision needs the owner; the node stays waiting until the owner acts.',
      );
    }
    const prompt = lines.join('\n');
    return {
      role: 'coordinator',
      projectId: c.draft.meta.id,
      projectName: c.draft.meta.name,
      agentId: triggerAgentId,
      agentTitle: def.title,
      round: agent.round,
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
        'Do not change workflow definitions, agent prompts, parameters, or libraries.',
        'Use only workflow_coordinator_decide to submit a decision, exactly once.',
        'A retry may target only an agent in this workflow segment that has run and is not running.',
        'Do not retry a human Reject/Stop/Cancel locked agent, or an ancestor that would rerun it.',
      ],
    };
  }

  async prepareCoordinatorAttempt(
    triggerAgentId: string,
    trigger: CoordinatorTrigger = 'failure',
  ): Promise<AttemptJob | null> {
    return this.runCommand(
      async (c) => {
        const agent = c.draft.agents.get(triggerAgentId);
        if (!agent) return null;
        if (trigger === 'gate') {
          if (agent.status !== 'running' || agent.phase !== 'awaiting_gate') return null;
          if (agent.gate?.blocked_reason) return null;
        } else if (agent.status !== 'failed') {
          return null;
        }
        if (agent.coordinator.active_attempt_id) return null;
        const def = agentDef(c.engine, triggerAgentId);
        const coordinator = coordinatorForAgent(c.engine.workflow, def);
        if (!coordinator) {
          if (trigger === 'gate') {
            blockGate(c.engine, agent, 'coordinator_unavailable', {
              detail: 'coordinator_missing',
            });
          }
          return null;
        }
        if (trigger === 'gate' && coordinator.gate?.enabled !== true) return null;
        const loop = c.draft.loops.get(segmentOfAgent(def));
        if (loop?.status === 'failed') {
          if (trigger === 'gate') {
            blockGate(c.engine, agent, 'coordinator_unavailable', { detail: 'loop_stopped' });
          }
          return null;
        }
        const budgetExhausted =
          (loop?.budget?.max_calls !== undefined &&
            loop.coordinator_calls >= loop.budget.max_calls) ||
          (loop?.budget?.max_tokens !== undefined &&
            loop.coordinator_tokens >= loop.budget.max_tokens);
        if (budgetExhausted) {
          if (trigger === 'gate') {
            blockGate(c.engine, agent, 'coordinator_unavailable', {
              detail: 'loop_budget_exhausted',
            });
          }
          return null;
        }
        const maxCalls = coordinatorMaxCalls(coordinator);
        let call: number;
        if (trigger === 'gate') {
          call = (loop?.gate_consultations ?? 0) + 1;
        } else {
          if (agent.coordinator.calls >= maxCalls) return null;
          const maxTokens = coordinatorTokenLimit(coordinator);
          if (maxTokens !== undefined && agent.coordinator.tokens >= maxTokens) return null;
          call = agent.coordinator.calls + 1;
        }
        const attemptId = randomId('att');
        const coordinatorAi: AiSpec = {
          agent: coordinator.agent,
          prompt: coordinator.prompt,
          skills: [],
          mcp: [],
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
          if (trigger === 'gate') {
            if (loop) {
              loop.gate_consultations += 1;
              loop.coordinator_calls += 1;
              loop.updated_at = c.now;
            }
          } else {
            agent.coordinator.calls = call;
            if (loop) {
              loop.coordinator_calls += 1;
              loop.updated_at = c.now;
            }
          }
          const message = String((err as Error).message ?? err);
          agent.coordinator.last_error = {
            code: 'agent_unavailable',
            message,
            at: c.now,
            attempt_id: attemptId,
          };
          c.emit(
            'coordinator.failed',
            agent.agent_id,
            {
              trigger_agent_id: agent.agent_id,
              attempt_id: attemptId,
              call,
              code: 'agent_unavailable',
              message,
              ...(trigger === 'gate' ? { trigger: 'gate' as const } : {}),
            },
            agent.round,
          );
          if (trigger === 'gate') {
            blockGate(c.engine, agent, 'coordinator_unavailable', {
              detail: 'coordinator_unavailable',
            });
          }
          return null;
        }
        const attemptDir = path.join(this.progressDir, 'runtime', 'attempts', attemptId);
        const materials = await createAttemptMaterials({
          attemptDir,
          workspaceDir: this.workspaceDir,
        });
        if (trigger === 'gate') {
          if (loop) {
            loop.gate_consultations += 1;
            loop.coordinator_calls += 1;
            loop.updated_at = c.now;
          }
        } else {
          agent.coordinator.calls = call;
          if (loop) {
            loop.coordinator_calls += 1;
            loop.updated_at = c.now;
          }
        }
        const task = await this.buildCoordinatorTask(
          c,
          triggerAgentId,
          agent,
          def,
          coordinator,
          call,
          trigger,
        );
        agent.coordinator.active_attempt_id = attemptId;
        this.coordinatorTriggers.set(attemptId, trigger);
        const modelRoute: Record<string, unknown> = {};
        for (const key of ['provider', 'model', 'reasoningEffort', 'maxTokens']) {
          if (profile.options[key] !== undefined) modelRoute[key] = profile.options[key];
        }
        const manifest = {
          schema: 'attempt-manifest/v1',
          role: 'coordinator',
          attempt_id: attemptId,
          project_id: c.draft.meta.id,
          agent_id: agent.agent_id,
          trigger_agent_id: agent.agent_id,
          coordinator_segment: segmentOfAgent(def),
          round: agent.round,
          attempt: call,
          runtime_id: profile.runtimeId,
          profile_id: profile.id,
          adapter_version: profile.adapterVersion ?? null,
          model_route: modelRoute,
          call,
          max_calls: maxCalls,
          ...(trigger === 'gate'
            ? {
                trigger: 'gate' as const,
                gate_consultations: loop?.gate_consultations ?? call,
                returns: gateReturnsForAgent(loop, agent.agent_id),
                max_returns: gateMaxReturns(coordinator, agent.agent_id, loop),
              }
            : {}),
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
          ...(this.options.workspaceId ? { workspaceId: this.options.workspaceId } : {}),
          agentId: triggerAgentId,
          round: agent.round,
          ...(trigger === 'gate' ? { coordinatorTrigger: 'gate' as const } : {}),
          token,
          tools,
          active: true,
          createdAt: c.now,
        });
        c.emit(
          'coordinator.started',
          agent.agent_id,
          {
            trigger_agent_id: agent.agent_id,
            attempt_id: attemptId,
            coordinator_segment: segmentOfAgent(def),
            call,
            max_calls: maxCalls,
            runtime_id: profile.runtimeId,
            profile_id: profile.id,
            ...(trigger === 'gate'
              ? {
                  trigger: 'gate' as const,
                  returns: gateReturnsForAgent(loop, agent.agent_id),
                  max_returns: gateMaxReturns(coordinator, agent.agent_id, loop),
                }
              : {}),
          },
          agent.round,
        );
        const runtimeDir = path.join(this.progressDir, 'runtime', profile.runtimeId);
        return {
          role: 'coordinator',
          attemptId,
          projectId: c.draft.meta.id,
          agentId: triggerAgentId,
          round: agent.round,
          token,
          request: {
            attemptId,
            projectId: c.draft.meta.id,
            agentId: triggerAgentId,
            round: agent.round,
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
      agentAttemptIds: string[];
      coordinatorAttemptIds: string[];
      closedQuestions: Array<{ id: string; reason: string | null }>;
    } | null = null;
    try {
      outcome = await this.runCommand(
        async (c) => {
          const agent = [...c.draft.agents.values()].find(
            (candidate) => candidate.coordinator.active_attempt_id === attemptId,
          );
          if (!agent) return null;
          const trigger = this.coordinatorTriggers.get(attemptId) ?? 'failure';
          agent.coordinator.active_attempt_id = null;
          const def = agentDef(c.engine, agent.agent_id);
          const loop = c.draft.loops.get(segmentOfAgent(def));
          const usage = result.usage;
          if (usage) {
            const total =
              usage.totalTokens ??
              (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
            if (total > 0) {
              if (trigger !== 'gate') agent.coordinator.tokens += total;
              if (loop) {
                loop.coordinator_tokens += total;
                loop.updated_at = c.now;
              }
            }
          }
          const decision = this.coordinatorDecisions.get(attemptId);
          if (trigger === 'gate') {
            // A pause or a stopped loop can remove the gate while the
            // coordinator attempt is in flight: never write gate state then.
            if (agent.status !== 'running' || agent.phase !== 'awaiting_gate') {
              if (result.status === 'failed' || result.status === 'aborted') {
                agent.coordinator.last_error = {
                  code:
                    result.status === 'failed'
                      ? result.code || 'coordinator_failed'
                      : 'aborted',
                  message:
                    result.message ??
                    (result.status === 'failed'
                      ? 'coordinator attempt failed'
                      : 'coordinator attempt was aborted'),
                  at: c.now,
                  attempt_id: attemptId,
                };
              }
              return null;
            }
            const gateCoordinator = coordinatorForAgent(c.engine.workflow, def);
            const maxReturns = gateCoordinator
              ? gateMaxReturns(gateCoordinator, agent.agent_id, loop)
              : agent.gate?.max_returns ?? 0;
            const returns = gateReturnsForAgent(loop, agent.agent_id);
            const recordGateFailure = (code: string, message: string) => {
              agent.coordinator.last_error = {
                code,
                message,
                at: c.now,
                attempt_id: attemptId,
              };
              c.emit(
                'coordinator.failed',
                agent.agent_id,
                {
                  trigger_agent_id: agent.agent_id,
                  attempt_id: attemptId,
                  call: loop?.gate_consultations ?? 0,
                  trigger: 'gate' as const,
                  code,
                  message,
                  ...(result.status === 'failed' && result.code
                    ? { attempt_code: result.code }
                    : {}),
                },
                agent.round,
              );
            };
            if (!decision) {
              if (result.status === 'succeeded') {
                recordGateFailure(
                  'no_decision',
                  'coordinator attempt finished without a decision',
                );
                blockGate(c.engine, agent, 'coordinator_no_decision');
              } else {
                const message =
                  result.status === 'failed'
                    ? result.message
                    : result.message ?? 'coordinator attempt was aborted';
                recordGateFailure(result.status === 'failed' ? result.code : 'aborted', message);
                blockGate(c.engine, agent, 'coordinator_unavailable');
              }
              return null;
            }
            if (decision.action === 'noop') {
              agent.coordinator.last_decision = {
                action: 'noop',
                target_agent_id: null,
                reason: decision.reason,
                at: c.now,
                attempt_id: attemptId,
              };
              agent.coordinator.last_error = null;
              c.emit(
                'coordinator.decided',
                agent.agent_id,
                {
                  trigger_agent_id: agent.agent_id,
                  attempt_id: attemptId,
                  call: loop?.gate_consultations ?? 0,
                  trigger: 'gate' as const,
                  action: 'noop',
                  reason: decision.reason,
                  applied: false,
                  returns,
                  max_returns: maxReturns,
                },
                agent.round,
              );
              blockGate(c.engine, agent, 'coordinator_noop');
              return null;
            }
            if (decision.action === 'proceed') {
              agent.coordinator.last_decision = {
                action: 'proceed',
                target_agent_id: null,
                reason: decision.reason,
                at: c.now,
                attempt_id: attemptId,
              };
              agent.coordinator.last_error = null;
              const excerpt = this.reasonExcerpt(decision.reason);
              c.emit(
                'coordinator.decided',
                agent.agent_id,
                {
                  trigger_agent_id: agent.agent_id,
                  attempt_id: attemptId,
                  call: loop?.gate_consultations ?? 0,
                  trigger: 'gate' as const,
                  action: 'proceed',
                  reason: decision.reason,
                  applied: true,
                  returns,
                  max_returns: maxReturns,
                },
                agent.round,
              );
              c.emit(
                'agent.gate.proceeded',
                agent.agent_id,
                {
                  by: 'coordinator',
                  returns,
                  max_returns: maxReturns,
                  reason_excerpt: excerpt,
                },
                agent.round,
              );
              passAgent(c.engine, agent, 'gate', {
                gate: 'coordinator',
                reason_excerpt: excerpt,
              });
              return null;
            }
            const targetId = decision.target_agent_id;
            const target = c.draft.agents.get(targetId);
            const targetDef = c.engine.workflow.agents.find(
              (candidate) => candidate.id === targetId,
            );
            const invalidTarget = (code: string, message: string) => {
              recordGateFailure(code, message);
              blockGate(c.engine, agent, 'invalid_target', { detail: code });
              return null;
            };
            if (!target || !targetDef) {
              return invalidTarget('target_missing', `retry target not found: ${targetId}`);
            }
            if (segmentOfAgent(targetDef) !== segmentOfAgent(def)) {
              return invalidTarget(
                'target_outside_segment',
                `retry target ${targetId} is outside this coordinator's workflow segment`,
              );
            }
            if (target.status === 'not_run' || target.status === 'running') {
              return invalidTarget(
                'target_not_retryable',
                `retry target ${targetId} is ${target.status}; only passed or failed agents can be retried`,
              );
            }
            const ancestors = c.engine.graph.ancestors.get(agent.agent_id) ?? [];
            if (targetId === agent.agent_id || !ancestors.includes(targetId)) {
              return invalidTarget(
                'target_not_ancestor',
                `retry target ${targetId} is not an upstream agent of ${agent.agent_id}`,
              );
            }
            if (!targetDef.ai) {
              return invalidTarget(
                'target_not_ai',
                `retry target ${targetId} has no AI worker to receive the reason`,
              );
            }
            const blockedBy = coordinatorRetryBlockedBy(
              c.engine.graph,
              c.draft.agents,
              targetId,
            );
            if (blockedBy) {
              return invalidTarget(
                'target_blocked_by_human_decision',
                `retry target ${targetId} would rerun human-locked agent ${blockedBy}`,
              );
            }
            if (returns >= maxReturns) {
              agent.coordinator.last_decision = {
                action: 'retry',
                target_agent_id: targetId,
                reason: decision.reason,
                at: c.now,
                attempt_id: attemptId,
                applied: false,
              };
              agent.coordinator.last_error = null;
              c.emit(
                'coordinator.decided',
                agent.agent_id,
                {
                  trigger_agent_id: agent.agent_id,
                  attempt_id: attemptId,
                  call: loop?.gate_consultations ?? 0,
                  trigger: 'gate' as const,
                  action: 'retry',
                  target_agent_id: targetId,
                  reason: decision.reason,
                  applied: false,
                  returns,
                  max_returns: maxReturns,
                },
                agent.round,
              );
              blockGate(c.engine, agent, 'max_returns_reached');
              return null;
            }
            const nextReturns = returns + 1;
            if (loop) {
              loop.gate_returns = {
                ...loop.gate_returns,
                [agent.agent_id]: nextReturns,
              };
              loop.updated_at = c.now;
            }
            agent.coordinator.last_decision = {
              action: 'retry',
              target_agent_id: targetId,
              reason: decision.reason,
              at: c.now,
              attempt_id: attemptId,
              applied: true,
            };
            agent.coordinator.last_error = null;
            const excerpt = this.reasonExcerpt(decision.reason);
            c.emit(
              'coordinator.decided',
              agent.agent_id,
              {
                trigger_agent_id: agent.agent_id,
                attempt_id: attemptId,
                call: loop?.gate_consultations ?? 0,
                trigger: 'gate' as const,
                action: 'retry',
                target_agent_id: targetId,
                reason: decision.reason,
                applied: true,
                returns: nextReturns,
                max_returns: maxReturns,
              },
              agent.round,
            );
            c.emit(
              'agent.gate.returned',
              agent.agent_id,
              {
                requester: agent.agent_id,
                target: targetId,
                returns: nextReturns,
                max_returns: maxReturns,
                reason_excerpt: excerpt,
              },
              agent.round,
            );
            const affected = c.engine.graph.downstream.get(targetId) ?? [targetId];
            const abort = this.detachRetryAttempts(c, affected);
            applyRetry(c.engine, targetId, {
              by: 'coordinator',
              note: decision.reason,
              resetCoordinatorBudget: false,
              gateReturn: {
                requesterId: agent.agent_id,
                returns: nextReturns,
                maxReturns,
              },
            });
            return abort;
          }
          const recordFailure = (code: string, message: string) => {
            agent.coordinator.last_error = {
              code,
              message,
              at: c.now,
              attempt_id: attemptId,
            };
            c.emit(
              'coordinator.failed',
              agent.agent_id,
              {
                trigger_agent_id: agent.agent_id,
                attempt_id: attemptId,
                call: agent.coordinator.calls,
                code,
                message,
                ...(result.status === 'failed' && result.code
                  ? { attempt_code: result.code }
                  : {}),
              },
              agent.round,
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
            agent.coordinator.last_decision = {
              action: 'noop',
              target_agent_id: null,
              reason: decision.reason,
              at: c.now,
              attempt_id: attemptId,
            };
            agent.coordinator.last_error = null;
            c.emit(
              'coordinator.decided',
              agent.agent_id,
              {
                trigger_agent_id: agent.agent_id,
                attempt_id: attemptId,
                call: agent.coordinator.calls,
                action: 'noop',
                reason: decision.reason,
              },
              agent.round,
            );
            return null;
          }
          if (decision.action !== 'retry') {
            return recordFailure(
              'invalid_decision',
              `action "${decision.action}" is only valid in a gate consultation`,
            );
          }
          const targetId = decision.target_agent_id;
          const target = c.draft.agents.get(targetId);
          const targetDef = c.engine.workflow.agents.find(
            (candidate) => candidate.id === targetId,
          );
          if (!target || !targetDef) {
            return recordFailure('target_missing', `retry target not found: ${targetId}`);
          }
          if (segmentOfAgent(targetDef) !== segmentOfAgent(def)) {
            return recordFailure(
              'target_outside_segment',
              `retry target ${targetId} is outside this coordinator's workflow segment`,
            );
          }
          if (target.status === 'not_run' || target.status === 'running') {
            return recordFailure(
              'target_not_retryable',
              `retry target ${targetId} is ${target.status}; only passed or failed agents can be retried`,
            );
          }
          const blockedBy = coordinatorRetryBlockedBy(
            c.engine.graph,
            c.draft.agents,
            targetId,
          );
          if (blockedBy) {
            return recordFailure(
              'target_blocked_by_human_decision',
              `retry target ${targetId} would rerun human-locked agent ${blockedBy}`,
            );
          }
          const maxCalls = (() => {
            const coordinator = coordinatorForAgent(c.engine.workflow, def);
            return coordinator ? coordinatorMaxCalls(coordinator) : 0;
          })();
          agent.coordinator.last_decision = {
            action: 'retry',
            target_agent_id: targetId,
            reason: decision.reason,
            at: c.now,
            attempt_id: attemptId,
          };
          agent.coordinator.last_error = null;
          c.emit(
            'coordinator.decided',
            agent.agent_id,
            {
              trigger_agent_id: agent.agent_id,
              attempt_id: attemptId,
              call: agent.coordinator.calls,
              max_calls: maxCalls,
              action: 'retry',
              target_agent_id: targetId,
              reason: decision.reason,
            },
            agent.round,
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
      this.coordinatorTriggers.delete(attemptId);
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
          const agent = [...c.draft.agents.values()].find(
            (n) => n.ai.active_attempt_id === attemptId,
          );
          if (!agent) return [];
          const def = agentDef(c.engine, agent.agent_id);
          const attemptNumber = agent.ai.attempt;
          agent.ai.active_attempt_id = null;
          const sessionRef = result.sessionRef ?? null;
          if (result.status === 'aborted' && result.message === PAUSED_ABORT_MESSAGE) {
            // Interrupted by a project pause: keep the agent resumable instead
            // of failing it. The runtime session (when reported) lets the
            // resumed attempt continue where this one was interrupted.
            if (sessionRef) agent.resume_session_ref = sessionRef;
            if (agent.status === 'paused' && agent.paused) {
              agent.paused = {
                ...agent.paused,
                interrupted_attempt: true,
                session_ref: sessionRef ?? agent.paused.session_ref,
              };
            }
            const closed = this.closeOpenQuestions(
              c,
              agent.agent_id,
              'paused_by_owner',
              (question) => question.attempt_id === attemptId,
            );
            c.emit(
              'agent.ai.attempt_finished',
              agent.agent_id,
              {
                attempt: attemptNumber,
                status: 'aborted',
                code: 'paused_by_project',
                attempt_id: attemptId,
                ...(sessionRef ? { session_ref: sessionRef } : {}),
              },
              agent.round,
            );
            return closed.map((question) => ({
              id: question.id,
              reason: question.close_reason,
            }));
          }
          if (
            agent.status !== 'running' ||
            (agent.phase !== 'ai_drafting' && agent.phase !== 'awaiting_answer')
          ) {
            const closed = this.closeOpenQuestions(
              c,
              agent.agent_id,
              'attempt_aborted',
              (question) => question.attempt_id === attemptId,
            );
            c.emit(
              'agent.ai.attempt_finished',
              agent.agent_id,
              {
                attempt: attemptNumber,
                status: 'failed',
                code: 'attempt_abandoned',
                attempt_id: attemptId,
              },
              agent.round,
            );
            return closed.map((question) => ({
              id: question.id,
              reason: question.close_reason,
            }));
          }
          const closeReason = this.questionCloseReasonForResult(result);
          const closed = this.closeOpenQuestions(
            c,
            agent.agent_id,
            closeReason,
            (question) => question.attempt_id === attemptId,
          );
          if (agent.phase === 'awaiting_answer') {
            setAgentPhase(c.engine, agent, 'ai_drafting', null);
          }
          let failure: { code: string; detail?: string } | null = null;
          if (result.status === 'succeeded') {
            agent.ai.completed_round = agent.round;
            agent.resume_session_ref = null;
            c.emit(
              'agent.ai.attempt_finished',
              agent.agent_id,
              {
                attempt: attemptNumber,
                status: 'succeeded',
                attempt_id: attemptId,
                ...(result.summary ? { summary: result.summary } : {}),
                ...(result.sessionRef ? { session_ref: result.sessionRef } : {}),
              },
              agent.round,
            );
            if (def.pass_method === 'ai_ready') {
              const gate = gateForAgent(c.engine.workflow, def);
              if (gate?.enabled && hasAutomatedWorker(def)) {
                enterGate(
                  c.engine,
                  agent,
                  gateMaxReturns(
                    gate.coordinator,
                    agent.agent_id,
                    c.draft.loops.get(segmentOfAgent(def)),
                  ),
                  { attempt: attemptNumber },
                );
              } else {
                passAgent(c.engine, agent, 'ai_ready', { attempt: attemptNumber });
              }
            } else if (def.pass_method === 'review') {
              setAgentPhase(c.engine, agent, 'awaiting_review', null);
            } else {
              setAgentPhase(c.engine, agent, 'human_work', null);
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
              'agent.ai.attempt_finished',
              agent.agent_id,
              {
                attempt: attemptNumber,
                status: 'failed',
                code: failure.code,
                ...(failure.detail ? { detail: failure.detail } : {}),
                attempt_id: attemptId,
              },
              agent.round,
            );
            if (failure.code === 'missing_inputs') {
              failAgent(c.engine, agent, 'missing_inputs');
            } else if (failure.code === 'missing_outputs') {
              failAgent(c.engine, agent, 'missing_outputs');
            } else if (failure.code === 'session_missing' && agent.resume_session_ref) {
              // The interrupted runtime session no longer exists: continue the
              // same round from a fresh session rather than failing the agent.
              agent.resume_session_ref = null;
            } else {
              failAgent(c.engine, agent, 'agent_failed');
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
    if (result.sessionRef) manifest.session_ref = result.sessionRef;
    if (result.status === 'succeeded') {
      if (result.summary) manifest.summary = result.summary;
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
