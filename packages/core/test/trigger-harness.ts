import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ProjectStatus, Trigger } from '@brook/contracts';
import { TriggerActivityStore } from '../src/trigger-activity.js';
import { TriggerKindRegistry, githubKind, scheduleKind } from '../src/trigger-kinds.js';
import { TriggerLibrary, type TriggerWriteInput } from '../src/trigger-library.js';
import { TriggerRunner } from '../src/trigger-runner.js';
import { TriggerScheduler } from '../src/trigger-scheduler.js';

export interface HarnessProject {
  id: string;
  revision: number;
  status: ProjectStatus;
  name: string;
}

export interface TriggerHarness {
  root: string;
  library: TriggerLibrary;
  activity: TriggerActivityStore;
  kinds: TriggerKindRegistry;
  runner: TriggerRunner;
  scheduler: TriggerScheduler;
  projects: Map<string, HarnessProject>;
  files: Map<string, string>;
  logs: Array<{ message: string; details?: Record<string, unknown> }>;
  clock: { now: string };
  setNow: (iso: string) => void;
  seed: (input: TriggerWriteInput) => Promise<Trigger>;
  createShouldFail: { value: string | null };
  startShouldFail: { value: string | null };
  targetNames: Map<string, string>;
  close: () => Promise<void>;
}

export async function createTriggerHarness(options: {
  tickIntervalMs?: number;
  missedGraceMs?: number;
  now?: string;
  activity?: Partial<ConstructorParameters<typeof TriggerActivityStore>[0]>;
} = {}): Promise<TriggerHarness> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brook-trigger-harness-'));
  const clock = { now: options.now ?? '2026-01-01T00:00:00.000Z' };
  const logs: Array<{ message: string; details?: Record<string, unknown> }> = [];
  const log = (message: string, details?: Record<string, unknown>) => {
    logs.push({ message, ...(details ? { details } : {}) });
  };
  const library = new TriggerLibrary({ dir: path.join(root, 'triggers'), now: () => clock.now, log });
  await library.init();
  const activity = new TriggerActivityStore({
    dir: path.join(root, 'triggers-activity'),
    lockDir: path.join(root, 'locks'),
    now: () => clock.now,
    log,
    ...options.activity,
  });
  await activity.init();
  const kinds = new TriggerKindRegistry();
  kinds.register(scheduleKind);
  kinds.register(githubKind);

  const projects = new Map<string, HarnessProject>();
  const files = new Map<string, string>();
  const targetNames = new Map<string, string>([
    ['workflow:requirements-development', 'Payments PRD'],
    ['blueprint:q1-release', 'Q1 release'],
  ]);
  const createShouldFail: { value: string | null } = { value: null };
  const startShouldFail: { value: string | null } = { value: null };
  let projectCounter = 0;

  const projectStatus = (projectId: string): ProjectStatus | null =>
    projects.get(projectId)?.status ?? null;

  const runner = new TriggerRunner({
    activity,
    createProject: async (input) => {
      if (createShouldFail.value) throw new Error(createShouldFail.value);
      projectCounter += 1;
      const id = `prj_${projectCounter}`;
      projects.set(id, { id, revision: 0, status: 'not_run', name: input.name });
      return {
        project: { id, revision: 0, status: 'not_run' },
      };
    },
    startProject: async (projectId, expectedRevision) => {
      if (startShouldFail.value) throw new Error(startShouldFail.value);
      const project = projects.get(projectId);
      if (!project) throw new Error(`project not found: ${projectId}`);
      if (project.revision !== expectedRevision) throw new Error('project revision mismatch');
      project.status = 'running';
      project.revision += 1;
      return project;
    },
    projectStatus,
    writeProjectFile: async (projectId, relPath, content) => {
      files.set(`${projectId}/${relPath}`, content);
    },
    targetName: async (target) => targetNames.get(`${target.type}:${target.id}`) ?? null,
    now: () => clock.now,
    log,
  });

  const scheduler = new TriggerScheduler({
    library,
    activity,
    runner,
    lockDir: path.join(root, 'locks'),
    projectStatus,
    ...(options.tickIntervalMs !== undefined ? { tickIntervalMs: options.tickIntervalMs } : {}),
    ...(options.missedGraceMs !== undefined ? { missedGraceMs: options.missedGraceMs } : {}),
    now: () => clock.now,
    log,
  });

  const seed = async (input: TriggerWriteInput): Promise<Trigger> => library.create(input);

  return {
    root,
    library,
    activity,
    kinds,
    runner,
    scheduler,
    projects,
    files,
    logs,
    clock,
    setNow: (iso: string) => {
      clock.now = iso;
    },
    seed,
    createShouldFail,
    startShouldFail,
    targetNames,
    close: async () => {
      await scheduler.stop().catch(() => undefined);
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

export const dailyScheduleInput: TriggerWriteInput = {
  name: 'Daily review',
  description: '',
  kind: 'schedule',
  kind_config: {
    schedule: {
      preset: 'daily',
      time: '09:00',
      timezone: 'Asia/Shanghai',
      overlap: 'skip',
      max_runs_per_hour: null,
    },
  },
  target: { type: 'workflow', id: 'requirements-development' },
};

export const githubInput: TriggerWriteInput = {
  name: 'PR review',
  description: '',
  kind: 'github',
  kind_config: {
    github: {
      repository: 'acme/payments',
      event: 'pull_request',
      action: null,
      filters: [],
      overlap: 'skip',
      max_runs_per_hour: null,
    },
  },
  target: { type: 'workflow', id: 'requirements-development' },
};
