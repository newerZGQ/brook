import { promises as fs, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type {
  AgentQuestion,
  AskUserLevel,
  ChangeRequest,
  Comment,
  WorkflowNode,
  NodeState,
} from '@brook/contracts';
import { askUserLevelLimit } from '@brook/contracts';
import {
  AppError,
  analyzeGraph,
  automatedWorker,
  FsWorkspaceProbe,
  hasAutomatedWorker,
  workerRetries,
  type ProjectSnapshot,
} from '@brook/core';

export interface IoAvailability {
  path: string;
  required: boolean;
  kind: 'file' | 'directory';
  description?: string;
  reworkCarry?: boolean;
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
  outputs: IoAvailability[];
  comments: Comment[];
  changeRequests: ChangeRequest[];
  questions: AgentQuestion[];
  openChangeRequestsForTarget: ChangeRequest[];
  reworkTarget: string | null;
  availableActions: string[];
  recordFile: { path: string; exists: boolean };
  ai: {
    configured: boolean;
    workerKind: 'none' | 'ai' | 'script' | 'push' | 'pull';
    profileId: string | null;
    agentId: string | null;
    model: string | null;
    maxAttempts: number;
    askUserLevel: AskUserLevel;
    questionLimit: number;
    questionsUsedThisRound: number;
    attempt: number;
    completedRound: number;
    activeAttemptId: string | null;
  };
  attempts: AttemptSummary[];
  outputsLocked: boolean;
}

function ioKind(p: string): 'file' | 'directory' {
  return p.endsWith('/') ? 'directory' : 'file';
}

function ioStatus(
  workspaceDir: string,
  io: { path: string; required: boolean; description?: string; rework_carry?: boolean },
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
    ...(io.rework_carry ? { reworkCarry: true } : {}),
    exists,
    nonEmpty,
  };
}

function availableActions(
  def: WorkflowNode,
  node: NodeState,
  probe: FsWorkspaceProbe,
  hasAncestors: boolean,
): string[] {
  const actions: string[] = [];
  if (node.status === 'failed') {
    actions.push('retry');
  }
  if (node.status !== 'not_run' && hasAncestors) {
    actions.push('rework');
  }
  if (node.status === 'passed') {
    actions.push('reopen');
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
      node.phase !== 'waiting_for_human' &&
      probe.inputsSatisfied(def) &&
      probe.requiredOutputsNonEmpty(def)
    ) {
      actions.push('submit');
    }
  }
  if (node.status === 'running' && def.pass_method === 'review' && node.phase === 'awaiting_review') {
    actions.push('reject');
    actions.push('request-changes');
    if (probe.inputsSatisfied(def) && probe.requiredOutputsExist(def)) {
      actions.push('approve');
    }
  }
  return actions;
}

async function readAttempts(projectDir: string, nodeId: string): Promise<AttemptSummary[]> {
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
  const graph = analyzeGraph(
    snapshot.workflow.nodes.map((node) => node.id),
    snapshot.workflow.edges,
  );
  const hasAncestors = (graph?.ancestors.get(nodeId) ?? []).some((id) => id !== nodeId);
  const recordRel = `records/${nodeId}.md`;
  const recordExists = statSync(path.join(workspaceDir, recordRel), { throwIfNoEntry: false })?.isFile() ?? false;
  const comments = snapshot.comments[nodeId] ?? [];
  const changeRequests = snapshot.changeRequests
    .filter((cr) => cr.sourceNode === nodeId || cr.targetNode === nodeId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const worker = automatedWorker(def);
  const maxAttempts = hasAutomatedWorker(def) ? workerRetries(def) + 1 : 0;
  const questions = [...(snapshot.questions[nodeId] ?? [])].sort((a, b) => a.seq - b.seq);
  const askUserLevel = def.ai?.ask_user_level ?? 'off';
  const questionLimit = askUserLevelLimit(askUserLevel);
  const questionsUsedThisRound = questions.filter((q) => q.round === state.round).length;
  return {
    projectId: snapshot.project.id,
    nodeId,
    definition: def,
    state,
    inputs: def.inputs.map((io) => ioStatus(workspaceDir, io)),
    outputs: def.outputs.map((io) => ioStatus(workspaceDir, io)),
    comments,
    changeRequests,
    questions,
    openChangeRequestsForTarget: changeRequests.filter(
      (cr) => cr.targetNode === nodeId && cr.status === 'open',
    ),
    reworkTarget: snapshot.workflow.rework[nodeId] ?? null,
    availableActions: availableActions(def, state, probe, hasAncestors),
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
      maxAttempts,
      askUserLevel,
      questionLimit,
      questionsUsedThisRound,
      attempt: state.ai.attempt,
      completedRound: state.ai.completed_round,
      activeAttemptId: state.ai.active_attempt_id,
    },
    attempts: await readAttempts(projectDir, nodeId),
    outputsLocked:
      state.status === 'running' &&
      (state.phase === 'ai_drafting' ||
        state.phase === 'awaiting_answer' ||
        state.phase === 'waiting_for_worker'),
  };
}
