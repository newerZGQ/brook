import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AttemptHost, AttemptRequest, WorkerToolset } from '@brook/agent-runtime';
import { DshAgentRuntime } from '../src/index.js';

const fakeDshSource = `#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('0.3.0-fake\\n');
  process.exit(0);
}
const patchIndex = args.indexOf('--patch');
const patchPath = patchIndex >= 0 ? args[patchIndex + 1] : '';
const patchText = patchPath ? readFileSync(patchPath, 'utf8') : '';
const match = patchText.match(/root:\\s*"([^"]+)"/);
const sessionsRoot = match ? match[1] : '';
if (sessionsRoot) mkdirSync(sessionsRoot, { recursive: true });
if (process.env.TEST_CAPTURE_PATH) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('BROOK_') || key === 'DSH_HOME' || key === 'TEST_CAPTURE_PATH' || key === 'SECRET_LEAK_TEST' || key === 'TEST_HANG') env[key] = value;
  }
  writeFileSync(process.env.TEST_CAPTURE_PATH, JSON.stringify({ args, cwd: process.cwd(), env }));
}
if (process.env.TEST_PID_FILE) writeFileSync(process.env.TEST_PID_FILE, String(process.pid));
if (sessionsRoot) writeFileSync(path.join(sessionsRoot, 'session-test.jsonl'), '{"type":"header"}\\n');
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
  if (msg.method === 'initialize') {
    if (process.env.TEST_INIT_ERROR === '1') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'initialize failed' } }) + '\\n');
      return;
    }
    reply({ serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.3.0-fake' } });
  } else if (msg.method === 'session/prompt') {
    const text = msg.params.contentBlocks.map((block) => block.text).join('\\n');
    if (process.env.TEST_CAPTURE_PATH) writeFileSync(process.env.TEST_CAPTURE_PATH + '.prompt.txt', text);
    reply({ messageId: 'msg_1' });
  } else if (msg.method === 'session/wait') {
    if (process.env.TEST_HANG === '1') return;
    reply({});
  } else if (msg.method === 'shutdown') {
    reply({});
    setTimeout(() => process.exit(0), 5);
  }
});
`;

const toolset: WorkerToolset = {
  async listInputs() {
    return [];
  },
  async readInput() {
    throw new Error('not used');
  },
  async readArtifact() {
    throw new Error('not used');
  },
  async writeArtifact() {
    throw new Error('not used');
  },
};

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup().catch(() => undefined);
  }
  delete process.env.SECRET_LEAK_TEST;
});

async function setupProfile(home: string): Promise<void> {
  const profileDir = path.join(home, 'profiles', 'workflow-worker');
  await mkdir(path.join(profileDir, 'node_modules', '@brook', 'dsh-worker-plugin'), { recursive: true });
  await writeFile(
    path.join(profileDir, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-workflow-worker', private: true, dsh: { profile: { bundles: ['@deepseek-ai/dsh-sdk-minimal'] } } }, null, 2),
  );
  await writeFile(
    path.join(profileDir, 'node_modules', '@brook', 'dsh-worker-plugin', 'package.json'),
    JSON.stringify({ name: '@brook/dsh-worker-plugin', main: 'index.js' }),
  );
  await writeFile(
    path.join(profileDir, 'cordis.patch.yml'),
    '- insert:\n    - id: brook-workflow-tools\n      name: "@brook/dsh-worker-plugin"\n',
  );
}

async function setup(): Promise<{
  dir: string;
  home: string;
  executable: string;
  runtime: DshAgentRuntime;
  request: AttemptRequest;
  attemptDir: string;
}> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-dsh-test-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'dsh-home');
  await setupProfile(home);
  const executable = path.join(dir, 'fake-dsh.mjs');
  await writeFile(executable, fakeDshSource);
  await chmod(executable, 0o755);
  const attemptDir = path.join(dir, 'progress', 'runtime', 'attempts', 'att_test_1');
  await mkdir(path.join(attemptDir, 'inputs'), { recursive: true });
  await mkdir(path.join(attemptDir, 'current'), { recursive: true });
  await mkdir(path.join(attemptDir, 'staging'), { recursive: true });
  const workspaceDir = path.join(dir, 'workspace');
  await mkdir(workspaceDir, { recursive: true });
  const runtime = new DshAgentRuntime({
    executable,
    home,
    workerProfile: 'workflow-worker',
    env: {},
    terminationGraceMs: 500,
    shutdownGraceMs: 500,
  });
  const request: AttemptRequest = {
    attemptId: 'att_test_1',
    projectId: 'prj_test',
    nodeId: 'prd-draft',
    round: 1,
    attempt: 1,
    profile: {
      id: 'product-writer',
      runtimeId: 'dsh',
      options: { provider: 'deepseek-official', model: 'deepseek-flash' },
    },
    task: {
      projectId: 'prj_test',
      projectName: 'Payments PRD',
      nodeId: 'prd-draft',
      nodeTitle: 'PRD Draft',
      round: 1,
      attempt: 1,
      passMethod: 'ai_ready',
      prompt: 'Draft the PRD from the requirement brief.',
      variables: {},
      inputs: [{ path: 'artifacts/requirement-brief.md', required: true }],
      outputs: [{ path: 'artifacts/prd.md', required: true }],
      reworkDocuments: [],
      openChangeRequests: [
        { id: 'cr_1', sourceNode: 'prd-review', comment: 'Make metrics measurable.' },
      ],
      openComments: [{ id: 'cmt_1', body: 'Clarify rollout.' }],
      askUserLevel: 'off',
      questionLimit: 0,
      questionsUsed: 0,
      answeredQuestions: [],
      rules: ['Write every required output.', 'Do not change workflow state.'],
    },
    materials: {
      attemptDir,
      inputsDir: path.join(attemptDir, 'inputs'),
      currentDir: path.join(attemptDir, 'current'),
      stagingDir: path.join(attemptDir, 'staging'),
      workspaceDir,
    },
    timeoutMs: 5000,
  };
  return { dir, home, executable, runtime, request, attemptDir };
}

function hostFor(
  request: AttemptRequest,
  runtimeDir: string,
  controller: AbortController,
  token = 'tok_secret',
): AttemptHost {
  return {
    signal: controller.signal,
    tools: toolset,
    runtimeDir,
    toolBridge: {
      baseUrl: 'http://127.0.0.1:9',
      attemptId: request.attemptId,
      token,
      protocolVersion: 1,
    },
  };
}

describe('DshAgentRuntime', () => {
  it('reports health only when the worker profile and plugin are installed', async () => {
    const { runtime, request } = await setup();
    const health = await runtime.health(request.profile);
    expect(health.ok).toBe(true);
    expect(health.version).toContain('0.3.0-fake');

    const broken = new DshAgentRuntime({
      executable: 'does-not-exist-dsh',
      home: '/nonexistent-dsh-home',
    });
    const badHealth = await broken.health(request.profile);
    expect(badHealth.ok).toBe(false);
  });

  it('auto-provisions the worker profile and works without explicit provider/model options', async () => {
    const { request, dir, executable } = await setup();
    const deploymentHome = path.join(dir, 'deployment-dsh-home');
    const profileHome = path.join(dir, 'brook-dsh-home');
    await mkdir(deploymentHome, { recursive: true });
    await writeFile(path.join(deploymentHome, '.credentials.yaml'), 'version: 1\n');
    const pluginDir = path.join(dir, 'fake-worker-plugin');
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      path.join(pluginDir, 'package.json'),
      JSON.stringify({ name: '@brook/dsh-worker-plugin', main: 'index.js' }),
    );
    const runtime = new DshAgentRuntime({
      executable,
      home: deploymentHome,
      profileHome,
      workerProfile: 'workflow-worker',
      workerPluginDir: pluginDir,
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const emptyProfile = { ...request.profile, options: {} };

    const health = await runtime.health(emptyProfile);
    expect(health.ok).toBe(true);
    const profileDir = path.join(profileHome, 'profiles', 'workflow-worker');
    expect(existsSync(path.join(profileDir, 'package.json'))).toBe(true);
    const patch = await readFile(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
    expect(patch).toContain('@brook/dsh-worker-plugin');
    expect(patch).toContain(path.join(deploymentHome, '.credentials.yaml'));
    expect(readlinkSync(path.join(profileDir, 'node_modules', '@brook', 'dsh-worker-plugin'))).toBe(
      pluginDir,
    );

    const emptyRequest: AttemptRequest = { ...request, profile: emptyProfile };
    const result = await runtime.start(
      emptyRequest,
      hostFor(emptyRequest, path.join(dir, 'runtime-empty'), new AbortController(), 'tok'),
    );
    expect(result.status).toBe('succeeded');
  });

  it('drives the stdio SDK protocol, keeps sessions in the project, and isolates env/token', async () => {
    const { runtime: baseRuntime, request, dir, attemptDir, executable, home } = await setup();
    const capturePath = path.join(dir, 'capture.json');
    const runtime = new DshAgentRuntime({
      executable,
      home,
      workerProfile: 'workflow-worker',
      env: { TEST_CAPTURE_PATH: capturePath },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    void baseRuntime;
    process.env.SECRET_LEAK_TEST = 'must-not-leak';
    const runtimeDir = path.join(dir, 'progress', 'runtime', 'dsh');
    const controller = new AbortController();
    const host = hostFor(request, runtimeDir, controller, 'tok_secret');
    const result = await runtime.start(request, host);
    expect(result.status).toBe('succeeded');
    expect(result.status === 'succeeded' && result.sessionRef).toBe(request.attemptId);

    const capture = JSON.parse(await readFile(capturePath, 'utf8')) as {
      args: string[];
      cwd: string;
      env: Record<string, string>;
    };
    expect(capture.args).toContain('--profile');
    expect(capture.args).toContain('workflow-worker');
    expect(capture.args).toContain('--patch');
    expect(capture.cwd).toBe(request.materials.workspaceDir);
    expect(capture.env.DSH_HOME).toBe(path.join(dir, 'dsh-home'));
    expect(capture.env.BROOK_ATTEMPT_TOKEN).toBe('tok_secret');
    expect(capture.env.BROOK_ATTEMPT_ID).toBe(request.attemptId);
    expect(capture.env.BROOK_TOOL_API_BASE).toBe('http://127.0.0.1:9');
    expect(capture.env.BROOK_PROTOCOL_VERSION).toBe('1');
    expect(capture.env.BROOK_ASK_USER_LEVEL).toBe('off');
    expect(capture.env.SECRET_LEAK_TEST).toBeUndefined();

    const prompt = await readFile(`${capturePath}.prompt.txt`, 'utf8');
    expect(prompt).toContain('Draft the PRD from the requirement brief.');
    expect(prompt).toContain('Make metrics measurable.');
    expect(prompt).toContain('Clarify rollout.');
    expect(prompt).toContain('artifacts/prd.md');

    const sessionFiles = await readdir(path.join(runtimeDir, 'sessions'));
    expect(sessionFiles).toContain('session-test.jsonl');

    const attemptEntries = await readdir(attemptDir);
    expect(attemptEntries).toContain('dsh-launch.patch.yml');
    const launchPatch = await readFile(path.join(attemptDir, 'dsh-launch.patch.yml'), 'utf8');
    expect(launchPatch).toContain(path.join(runtimeDir, 'sessions'));
    for (const entry of attemptEntries) {
      if (entry === 'dsh-launch.patch.yml' || entry.endsWith('.patch.yml')) {
        const text = await readFile(path.join(attemptDir, entry), 'utf8');
        expect(text).not.toContain('tok_secret');
      }
    }
  });

  it('injects the question policy, question tool name, and prior answers into the prompt', async () => {
    const { request, dir, attemptDir, executable, home } = await setup();
    const capturePath = path.join(dir, 'capture-medium.json');
    const runtime = new DshAgentRuntime({
      executable,
      home,
      workerProfile: 'workflow-worker',
      env: { TEST_CAPTURE_PATH: capturePath },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const askRequest: AttemptRequest = {
      ...request,
      task: {
        ...request.task,
        askUserLevel: 'medium',
        questionLimit: 3,
        questionsUsed: 1,
        answeredQuestions: [
          {
            round: 1,
            attempt: 1,
            question: 'Should offline mode be included?',
            answer: 'Yes, include offline cache.',
          },
        ],
      },
    };
    const runtimeDir = path.join(dir, 'progress', 'runtime', 'dsh-medium');
    const controller = new AbortController();
    const result = await runtime.start(
      askRequest,
      hostFor(askRequest, runtimeDir, controller, 'tok_medium'),
    );
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(await readFile(capturePath, 'utf8')) as {
      env: Record<string, string>;
    };
    expect(capture.env.BROOK_ASK_USER_LEVEL).toBe('medium');
    const prompt = await readFile(`${capturePath}.prompt.txt`, 'utf8');
    expect(prompt).toContain('Question policy: medium');
    expect(prompt).toContain('workflow_ask_user');
    expect(prompt).toContain('Previously answered owner questions');
    expect(prompt).toContain('Should offline mode be included?');
    expect(prompt).toContain('Yes, include offline cache.');
  });

  it('returns a failed result on JSON-RPC errors', async () => {
    const { request, dir, executable, home } = await setup();
    const runtime = new DshAgentRuntime({
      executable,
      home,
      workerProfile: 'workflow-worker',
      env: { TEST_INIT_ERROR: '1' },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const controller = new AbortController();
    const result = await runtime.start(
      request,
      hostFor(request, path.join(dir, 'progress', 'runtime', 'dsh'), controller),
    );
    expect(result.status).toBe('failed');
    expect(result.status === 'failed' && result.code).toBe('agent_error');
    expect(result.status === 'failed' && result.message).toContain('initialize failed');
  });

  it('aborts a hanging worker on signal and terminates its process', async () => {
    const { request, dir, executable, home } = await setup();
    const pidFile = path.join(dir, 'worker.pid');
    const runtime = new DshAgentRuntime({
      executable,
      home,
      workerProfile: 'workflow-worker',
      env: { TEST_HANG: '1', TEST_PID_FILE: pidFile },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const controller = new AbortController();
    const host = hostFor(request, path.join(dir, 'progress', 'runtime', 'dsh'), controller);
    const started = runtime.start(request, host);
    // Wait until the fake worker is running.
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try {
        await readFile(pidFile, 'utf8');
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    const pid = Number(await readFile(pidFile, 'utf8'));
    expect(pid).toBeGreaterThan(0);
    controller.abort();
    const result = await started;
    expect(result.status).toBe('aborted');

    const exited = await (async () => {
      const end = Date.now() + 2000;
      while (Date.now() < end) {
        try {
          process.kill(pid, 0);
          await new Promise((resolve) => setTimeout(resolve, 25));
        } catch {
          return true;
        }
      }
      return false;
    })();
    expect(exited).toBe(true);
  });
});
