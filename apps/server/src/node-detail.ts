import { promises as fs, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type {
  AgentQuestion,
  AskUserLevel,
  Comment,
  CoordinatorDecisionRecord,
  WorkflowNode,
  NodeState,
} from '@brook/contracts';
import { askUserLevelLimit } from '@brook/contracts';
import {
  AppError,
  automatedWorker,
  coordinatorForNode,
  coordinatorMaxCalls,
  coordinatorTokenLimit,
  FsWorkspaceProbe,
  hasAutomatedWorker,
  isHumanLocked,
  segmentOfNode,
  type ProjectSnapshot,
} from '@brook/core';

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
  definition: WorkflowNode;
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
    lastError: NodeState['coordinator']['last_error'];
  } | null;
  retryNote: string | null;
}

function ioKind(p: string): 'file' | 'directory' {
  return p.endsWith('/') ? 'directory' : 'file';
}

function ioStatus(
  workspaceDir: string,
  io: { path: string; required: boolean; description?: string },
): IoAvailability {
  const abs = path.join(workspaceDir, io.path);
  const kind = ioKind(io.path);
  let exists = false;
  let nonEmpty = false;
  try {
    const st = statSync(abs);
    if (kind === 'directory') {
      exists = st.isDirectory();
      if (exists) nonEmpty = readdirSync(abs).length > 0;
    } else {
      exists = st.isFile();
      if (exists) nonEmpty = st.size > 0;
    }
  } catch {
    exists = false;
  }
  return {
    path: io.path,
    required: io.required,
    kind,
    ...(io.description ? { description: io.description } : {}),
    exists,
    nonEmpty,
  };
}

function availableActions(
  def: WorkflowNode,
  node: NodeState,
  probe: FsWorkspaceProbe,
  coordinatorCanRun: boolean,
): string[] {
  const actions: string[] = [];
  if (node.status === 'passed' || node.status === 'failed') {
    actions.push('retry');
  }
  if (node.status === 'failed' && coordinatorCanRun) {
    actions.push('trigger-coordinator');
  }
  if (node.status === 'running' && node.phase === 'awaiting_answer') {
    actions.push('stop-agent');
  }
  if (node.status === 'running' && node.phase === 'waiting_for_worker') {
    actions.push('cancel-waiting');
  }
  if (node.status === 'running' && def.pass_method === 'owner_submit') {
    if (
      node.phase !== 'ai_drafting' &&
      node.phase !== 'awaiting_answer' &&
      node.phase !== 'waiting_for_worker' &&
      probe.inputsSatisfied(def)
    ) {
      actions.push('submit');
    }
  }
  if (node.status === 'running' && def.pass_method === 'review' && node.phase === 'awaiting_review') {
    actions.push('reject');
    if (probe.inputsSatisfied(def)) {
      actions.push('approve');
    }
  }
  return actions;
}

async function readAttempts(
  projectDir: string,
  nodeId: string,
  role: 'node' | 'coordinator',
): Promise<AttemptSummary[]> {
  const attemptsDir = path.join(projectDir, 'progress', 'runtime', 'attempts');
  let names: string[];
  try {
    names = await fs.readdir(attemptsDir);
  } catch {
    return [];
  }
  const out: AttemptSummary[] = [];
  for (const name of names) {
    try {
      const raw = await fs.readFile(path.join(attemptsDir, name, 'manifest.json'), 'utf8');
      const manifest = JSON.parse(raw) as Record<string, unknown>;
      if (manifest.node_id !== nodeId) continue;
      const manifestRole = manifest.role === 'coordinator' ? 'coordinator' : 'node';
      if (manifestRole !== role) continue;
      out.push({
        attemptId: String(manifest.attempt_id ?? name),
        ...(typeof manifest.round === 'number' ? { round: manifest.round } : {}),
        ...(typeof manifest.attempt === 'number' ? { attempt: manifest.attempt } : {}),
        ...(typeof manifest.status === 'string' ? { status: manifest.status } : {}),
        ...(typeof manifest.started_at === 'string' ? { startedAt: manifest.started_at } : {}),
        ...(typeof manifest.finished_at === 'string' ? { finishedAt: manifest.finished_at } : {}),
        ...(typeof manifest.runtime_id === 'string' ? { runtimeId: manifest.runtime_id } : {}),
        ...(typeof manifest.profile_id === 'string' ? { profileId: manifest.profile_id } : {}),
        ...(typeof manifest.failure_code === 'string' ? { failureCode: manifest.failure_code } : {}),
        ...(typeof manifest.failure_message === 'string' ? { failureMessage: manifest.failure_message } : {}),
        ...(typeof manifest.session_ref === 'string' ? { sessionRef: manifest.session_ref } : {}),
        ...(typeof manifest.summary === 'string' ? { summary: manifest.summary } : {}),
        ...(manifest.model_route && typeof manifest.model_route === 'object' && !Array.isArray(manifest.model_route)
          ? { modelRoute: manifest.model_route as Record<string, unknown> }
          : {}),
      });
    } catch {
      // Ignore incomplete attempt directories.
    }
  }
  out.sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
  return out.slice(0, 10);
}

export async function buildNodeDetail(
  snapshot: ProjectSnapshot,
  workspaceDir: string,
  projectDir: string,
  nodeId: string,
): Promise<NodeDetail> {
  const def = snapshot.workflow.nodes.find((n) => n.id === nodeId);
  if (!def) throw new AppError('not_found', `node not found: ${nodeId}`, undefined, 404);
  const state = snapshot.nodes[nodeId];
  if (!state) throw new AppError('not_found', `node state not found: ${nodeId}`, undefined, 404);
  const probe = new FsWorkspaceProbe(workspaceDir);
  const recordRel = `records/${nodeId}.md`;
  const recordExists = statSync(path.join(workspaceDir, recordRel), { throwIfNoEntry: false })?.isFile() ?? false;
  const comments = snapshot.comments[nodeId] ?? [];
  const worker = automatedWorker(def);
  const questions = [...(snapshot.questions[nodeId] ?? [])].sort((a, b) => a.seq - b.seq);
  const askUserLevel = def.ai?.ask_user_level ?? 'off';
  const questionLimit = askUserLevelLimit(askUserLevel);
  const questionsUsedThisRound = questions.filter((q) => q.round === state.round).length;
  const coordinator = coordinatorForNode(snapshot.workflow, def);
  const coordinatorMax = coordinator ? coordinatorMaxCalls(coordinator) : 0;
  const coordinatorMaxTokens = coordinator ? coordinatorTokenLimit(coordinator) ?? null : null;
  const segment = segmentOfNode(def);
  const loop = snapshot.loops.find((item) => item.segment === segment);
  const loopAllowsCoordinator =
    !loop ||
    (loop.status !== 'failed' &&
      (loop.budget?.max_calls === undefined ||
        loop.coordinator_calls < loop.budget.max_calls) &&
      (loop.budget?.max_tokens === undefined ||
        loop.coordinator_tokens < loop.budget.max_tokens));
  const coordinatorCanRun =
    Boolean(coordinator) &&
    state.status === 'failed' &&
    loopAllowsCoordinator &&
    !state.coordinator.active_attempt_id &&
    state.coordinator.calls < coordinatorMax &&
    (coordinatorMaxTokens === null || state.coordinator.tokens < coordinatorMaxTokens);
  return {
    projectId: snapshot.project.id,
    nodeId,
    definition: def,
    state,
    inputs: def.inputs.map((io) => ioStatus(workspaceDir, io)),
    comments,
    questions,
    availableActions: availableActions(def, state, probe, coordinatorCanRun),
    recordFile: { path: recordRel, exists: recordExists },
    ai: {
      configured: hasAutomatedWorker(def),
      workerKind: worker?.kind ?? 'none',
      profileId:
        def.ai?.agent ??
        (def.script ? 'script' : def.push ? 'push' : def.pull ? 'pull' : null),
      agentId:
        def.ai?.agent ??
        (def.script ? 'script' : def.push ? 'push' : def.pull ? 'pull' : null),
      model: def.ai?.model ?? null,
      askUserLevel,
      questionLimit,
      questionsUsedThisRound,
      attempt: state.ai.attempt,
      completedRound: state.ai.completed_round,
      activeAttemptId: state.ai.active_attempt_id,
    },
    attempts: await readAttempts(projectDir, nodeId, 'node'),
    coordinatorAttempts: await readAttempts(projectDir, nodeId, 'coordinator'),
    coordinator: coordinator
      ? {
          available: true,
          calls: state.coordinator.calls,
          maxCalls: coordinatorMax,
          tokens: state.coordinator.tokens,
          maxTokens: coordinatorMaxTokens,
          active: Boolean(state.coordinator.active_attempt_id),
          locked: isHumanLocked(state),
          lastDecision: state.coordinator.last_decision ?? null,
          lastError: state.coordinator.last_error ?? null,
        }
      : null,
    retryNote: state.retry_note ?? null,
  };
}
