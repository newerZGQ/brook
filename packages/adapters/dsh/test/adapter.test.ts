import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readlinkSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AttemptHost,
  AttemptRequest,
  ConversationTurnHost,
  ConversationTurnRequest,
  WorkerToolset,
} from '@brook/agent-runtime';
import {
  DshAgentRuntime,
  ensureChatProfile,
  resolveConversationWritableRoots,
  workerProfilePatch,
} from '../src/index.js';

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
    if (key.startsWith('BROOK_') || key === 'DSH_HOME' || key === 'DSH_SYSTEM_PROMPT' || key === 'TEST_CAPTURE_PATH' || key === 'SECRET_LEAK_TEST' || key === 'TEST_HANG' || key === 'TEST_CONVERSATION_NOTIFY') env[key] = value;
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
    if (process.env.TEST_CAPTURE_PATH) {
      writeFileSync(process.env.TEST_CAPTURE_PATH + '.initialize.json', JSON.stringify(msg.params ?? {}));
    }
    if (process.env.TEST_INIT_ERROR === '1') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'initialize failed' } }) + '\\n');
      return;
    }
    reply({ serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.3.0-fake' } });
  } else if (msg.method === 'session/resume') {
    reply({});
  } else if (msg.method === 'session/prompt') {
    if (process.env.TEST_PROMPT_ERROR === '1') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'prompt rejected' } }) + '\\n');
      return;
    }
    const text = msg.params.contentBlocks.map((block) => block.text).join('\\n');
    if (process.env.TEST_CAPTURE_PATH) writeFileSync(process.env.TEST_CAPTURE_PATH + '.prompt.txt', text);
    if (process.env.TEST_USAGE === '1') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session.event',
        params: {
          sessionId: msg.params.sessionId,
          event: {
            type: 'assistant/message',
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          },
        },
      }) + '\\n');
    }
    reply({ messageId: 'msg_1' });
    if (process.env.TEST_CONVERSATION_NOTIFY === '1') {
      const event = process.env.TEST_CONVERSATION_ERROR === '1'
        ? { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'Conversation provider error' } } } }
        : { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Conversation fake reply' }] } } };
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session.event',
        params: { sessionId: msg.params.sessionId, event },
      }) + '\\n');
    }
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
    agentId: 'prd-draft',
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
      agentId: 'prd-draft',
      agentTitle: 'PRD Draft',
      round: 1,
      attempt: 1,
      passMethod: 'ai_ready',
      prompt: 'Draft the PRD from the requirement brief and write artifacts/prd.md.',
      inputs: [{ path: 'artifacts/requirement-brief.md', required: true }],
      openComments: [{ id: 'cmt_1', body: 'Clarify rollout.' }],
      askUserLevel: 'off',
      questionLimit: 0,
      questionsUsed: 0,
      answeredQuestions: [],
      rules: ['Work only inside the workspace.', 'Do not change workflow state.'],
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
    expect(patch).toContain('@deepseek-ai/dsh-fs-sandbox');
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

  it('applies configured default provider/model when an agent or conversation leaves them blank', async () => {
    const { request, dir, executable, home } = await setup();
    const capturePath = path.join(dir, 'defaults-capture.json');
    const runtime = new DshAgentRuntime({
      executable,
      home,
      workerProfile: 'workflow-worker',
      env: { TEST_CAPTURE_PATH: capturePath },
      defaultProvider: 'opencode-go',
      defaultModel: 'deepseek-v4.1-flash',
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const emptyRequest: AttemptRequest = {
      ...request,
      profile: { ...request.profile, options: {} },
    };
    const result = await runtime.start(
      emptyRequest,
      hostFor(emptyRequest, path.join(dir, 'runtime-defaults'), new AbortController(), 'tok'),
    );
    expect(result.status).toBe('succeeded');
    const initialized = JSON.parse(await readFile(`${capturePath}.initialize.json`, 'utf8')) as {
      provider?: string;
      model?: string;
    };
    expect(initialized.provider).toBe('opencode-go');
    expect(initialized.model).toBe('deepseek-v4.1-flash');
  });

  it('applies configured defaults to conversations without a provider/model', async () => {
    const { dir, executable, home, request } = await setup();
    const capturePath = path.join(dir, 'conversation-defaults-capture.json');
    const runtime = new DshAgentRuntime({
      executable,
      home,
      env: {
        TEST_CAPTURE_PATH: capturePath,
        TEST_CONVERSATION_NOTIFY: '1',
      },
      defaultProvider: 'opencode-go',
      defaultModel: 'deepseek-v4.1-flash',
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const workspaceDir = path.join(dir, 'conversation-defaults-workspace');
    await mkdir(workspaceDir, { recursive: true });
    const result = await runtime.startConversationTurn(
      {
        conversationId: 'conv-defaults',
        turnId: 'turn_defaults',
        profile: { ...request.profile, options: {} },
        prompt: 'Hello',
        systemPrompt: 'Use Brook tools.',
        workspaceDir,
        runtimeDir: path.join(dir, 'conversation-defaults-runtime'),
        tools: {
          command: process.execPath,
          args: [path.join(dir, 'mcp.mjs')],
          env: { BROOK_TOOL_API_BASE: 'http://127.0.0.1:9' },
        },
      },
      { signal: new AbortController().signal, setSessionRef: () => undefined },
    );
    expect(result.status).toBe('succeeded');
    const initialized = JSON.parse(await readFile(`${capturePath}.initialize.json`, 'utf8')) as {
      provider?: string;
      model?: string;
    };
    expect(initialized.provider).toBe('opencode-go');
    expect(initialized.model).toBe('deepseek-v4.1-flash');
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
    expect(capture.cwd).toBe(realpathSync(request.materials.workspaceDir));
    expect(capture.env.DSH_HOME).toBe(path.join(dir, 'dsh-home'));
    expect(capture.env.BROOK_ATTEMPT_TOKEN).toBe('tok_secret');
    expect(capture.env.BROOK_ATTEMPT_ID).toBe(request.attemptId);
    expect(capture.env.BROOK_TOOL_API_BASE).toBe('http://127.0.0.1:9');
    expect(capture.env.BROOK_PROTOCOL_VERSION).toBe('1');
    expect(capture.env.BROOK_ASK_USER_LEVEL).toBe('off');
    expect(capture.env.SECRET_LEAK_TEST).toBeUndefined();

    const prompt = await readFile(`${capturePath}.prompt.txt`, 'utf8');
    expect(prompt).toContain(
      'Draft the PRD from the requirement brief and write artifacts/prd.md.',
    );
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

  it('reports token usage from session notifications', async () => {
    const { request, dir, executable, home } = await setup();
    const runtime = new DshAgentRuntime({
      executable,
      home,
      workerProfile: 'workflow-worker',
      env: { TEST_USAGE: '1' },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const result = await runtime.start(
      request,
      hostFor(
        request,
        path.join(dir, 'progress', 'runtime', 'dsh-usage'),
        new AbortController(),
        'tok_usage',
      ),
    );
    expect(result.status).toBe('succeeded');
    expect(result.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });
  });

  it('sets coordinator mode, exposes the decision tool, and patches the workspace to read-only', async () => {
    const { request, dir, attemptDir, executable, home } = await setup();
    const capturePath = path.join(dir, 'capture-coordinator.json');
    const runtime = new DshAgentRuntime({
      executable,
      home,
      workerProfile: 'workflow-worker',
      env: { TEST_CAPTURE_PATH: capturePath },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const coordinatorRequest: AttemptRequest = {
      ...request,
      task: {
        ...request.task,
        role: 'coordinator',
        agentTitle: 'Draft failure',
        passMethod: 'coordinator',
        prompt: 'Diagnose the failed draft and decide whether to retry it.',
        inputs: [],
        openComments: [],
        askUserLevel: 'off',
        questionLimit: 0,
        questionsUsed: 0,
        answeredQuestions: [],
        skills: [],
        rules: ['Read only.'],
      },
    };
    const result = await runtime.start(
      coordinatorRequest,
      hostFor(
        coordinatorRequest,
        path.join(dir, 'progress', 'runtime', 'dsh-coordinator'),
        new AbortController(),
        'tok_coordinator',
      ),
    );
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(await readFile(capturePath, 'utf8')) as {
      env: Record<string, string>;
    };
    expect(capture.env.BROOK_COORDINATOR).toBe('1');
    expect(capture.env.BROOK_ASK_USER_LEVEL).toBe('off');
    const prompt = await readFile(`${capturePath}.prompt.txt`, 'utf8');
    expect(prompt).toContain('You are the workflow coordinator for Brook.');
    expect(prompt).toContain('workflow_coordinator_decide');
    expect(prompt).not.toContain('You are executing one workflow agent attempt');
    const launchPatch = await readFile(
      path.join(attemptDir, 'dsh-launch.patch.yml'),
      'utf8',
    );
    expect(launchPatch).toContain('mode: read-only');
    expect(launchPatch).toContain('write: false');
  });

  it('adds agent writable roots to the sandbox patch and prompt', async () => {
    const { request, dir, attemptDir, executable, home } = await setup();
    const root = path.join(dir, 'external-repo');
    await mkdir(root, { recursive: true });
    const capturePath = path.join(dir, 'capture-roots.json');
    const runtime = new DshAgentRuntime({
      executable,
      home,
      workerProfile: 'workflow-worker',
      env: { TEST_CAPTURE_PATH: capturePath },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const rootsRequest: AttemptRequest = {
      ...request,
      contextPaths: [{ path: root, desc: 'External repository', access: 'write' }],
    };
    const result = await runtime.start(
      rootsRequest,
      hostFor(
        rootsRequest,
        path.join(dir, 'progress', 'runtime', 'dsh-roots'),
        new AbortController(),
        'tok_roots',
      ),
    );
    expect(result.status).toBe('succeeded');
    const launchPatch = await readFile(
      path.join(attemptDir, 'dsh-launch.patch.yml'),
      'utf8',
    );
    expect(launchPatch).toContain('mode: workspace-write');
    expect(launchPatch).toContain('additionalWritableRoots:');
    expect(launchPatch).toContain(JSON.stringify(root));
    const prompt = await readFile(`${capturePath}.prompt.txt`, 'utf8');
    expect(prompt).toContain('Additional paths available through the shared agent Context');
    expect(prompt).toContain(root);
    expect(prompt).toContain('External repository');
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

  it('runs and resumes a conversation through the restricted chat profile and MCP patch', async () => {
    const { dir, executable, home, request: attemptRequest } = await setup();
    const capturePath = path.join(dir, 'conversation-capture.json');
    const runtime = new DshAgentRuntime({
      executable,
      home,
      env: { TEST_CAPTURE_PATH: capturePath, TEST_CONVERSATION_NOTIFY: '1' },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const conversationId = 'conv-test-dsh';
    const workspaceDir = path.join(dir, 'conversations', conversationId, 'workspace');
    const runtimeDir = path.join(dir, 'conversations', conversationId, 'runtime');
    const mcpPath = path.join(dir, 'fake-conversation-mcp.mjs');
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(runtimeDir, { recursive: true });
    const tools = {
      command: process.execPath,
      args: [mcpPath],
      env: {
        BROOK_TOOL_API_BASE: 'http://127.0.0.1:9',
        BROOK_CONVERSATION_ID: conversationId,
        BROOK_TURN_ID: 'turn_test_1',
        BROOK_CONVERSATION_TOKEN: 'conversation-secret-token',
        BROOK_PROTOCOL_VERSION: '1',
      },
    };
    const refs: string[] = [];
    const makeHost = (): ConversationTurnHost => ({
      signal: new AbortController().signal,
      setSessionRef: (ref) => refs.push(ref),
    });
    const makeRequest = (turnId: string, sessionRef?: string): ConversationTurnRequest => ({
      conversationId,
      turnId,
      profile: { ...attemptRequest.profile, options: { provider: 'deepseek-official', model: 'deepseek-flash' } },
      prompt: 'Change the Skill',
      systemPrompt: '# Brook core\nUse only Brook tools.',
      ...(sessionRef ? { sessionRef } : {}),
      workspaceDir,
      runtimeDir,
      tools,
    });

    const first = await runtime.startConversationTurn(makeRequest('turn_test_1'), makeHost());
    expect(first.status).toBe('succeeded');
    if (first.status === 'succeeded') {
      expect(first.text).toBe('Conversation fake reply');
      expect(first.sessionRef).toMatch(/^session-/);
    }
    const sessionRef = first.status === 'succeeded' ? first.sessionRef : undefined;
    expect(sessionRef).toBeTruthy();
    expect(refs).toContain(sessionRef);

    const patchPath = path.join(runtimeDir, 'patches', 'turn_test_1.patch.yml');
    const patch = await readFile(patchPath, 'utf8');
    expect(patch).toContain('@deepseek-ai/dsh-mcp-client');
    expect(patch).toContain('serverName: brook');
    expect(patch).toContain('BROOK_CONVERSATION_TOKEN: !!js process.env.BROOK_CONVERSATION_TOKEN');
    expect(patch).toContain('root:');
    expect(patch).not.toContain('conversation-secret-token');

    const capture = JSON.parse(await readFile(capturePath, 'utf8')) as {
      args: string[];
      cwd: string;
      env: Record<string, string>;
    };
    expect(capture.args).toContain('brook-agent');
    expect(capture.cwd).toBe(realpathSync(workspaceDir));
    expect(capture.env.DSH_SYSTEM_PROMPT).toContain('Use only Brook tools');
    expect(capture.env.BROOK_CONVERSATION_TOKEN).toBe('conversation-secret-token');
    expect(capture.env.SECRET_LEAK_TEST).toBeUndefined();

    const profilePatch = await readFile(
      path.join(home, 'profiles', 'brook-agent', 'cordis.patch.yml'),
      'utf8',
    );
    expect(profilePatch).toContain('id: persistent-bash');
    expect(profilePatch).toContain('disabled: true');
    expect(profilePatch).toContain('read: false');
    expect(profilePatch).toContain('mode: read-only');

    const second = await runtime.startConversationTurn(
      makeRequest('turn_test_2', sessionRef),
      makeHost(),
    );
    expect(second.status).toBe('succeeded');
    if (second.status === 'succeeded') {
      expect(second.sessionRef).toBe(sessionRef);
      expect(second.text).toBe('Conversation fake reply');
    }
    const secondPatch = await readFile(path.join(runtimeDir, 'patches', 'turn_test_2.patch.yml'), 'utf8');
    expect(secondPatch).toContain('@deepseek-ai/dsh-mcp-client');
    expect(await readFile(`${capturePath}.prompt.txt`, 'utf8')).toBe('Change the Skill');
  });


  it('maps a DSH turn/end error notification to a failed conversation turn', async () => {
    const { dir, executable, home, request: attemptRequest } = await setup();
    const runtime = new DshAgentRuntime({
      executable,
      home,
      env: { TEST_CONVERSATION_NOTIFY: '1', TEST_CONVERSATION_ERROR: '1' },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const workspaceDir = path.join(dir, 'conversation-error-workspace');
    await mkdir(workspaceDir, { recursive: true });
    const result = await runtime.startConversationTurn(
      {
        conversationId: 'conv-test-error',
        turnId: 'turn_error',
        profile: { ...attemptRequest.profile, options: {} },
        prompt: 'Hello',
        systemPrompt: 'Use Brook tools.',
        workspaceDir,
        runtimeDir: path.join(dir, 'conversation-error-runtime'),
        tools: {
          command: process.execPath,
          args: [path.join(dir, 'mcp.mjs')],
          env: { BROOK_TOOL_API_BASE: 'http://127.0.0.1:9' },
        },
      },
      { signal: new AbortController().signal, setSessionRef: () => undefined },
    );
    expect(result.status).toBe('failed');
    if (result.status === 'failed') {
      expect(result.code).toBe('agent_error');
      expect(result.message).toContain('Conversation provider error');
    }
  });


  it('does not hand a generated DSH session id to the host when the first prompt is rejected', async () => {
    const { dir, executable, home, request: attemptRequest } = await setup();
    const runtime = new DshAgentRuntime({
      executable,
      home,
      env: { TEST_PROMPT_ERROR: '1' },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const refs: string[] = [];
    const workspaceDir = path.join(dir, 'rejected-prompt-workspace');
    await mkdir(workspaceDir, { recursive: true });
    const result = await runtime.startConversationTurn(
      {
        conversationId: 'conv-rejected',
        turnId: 'turn_rejected',
        profile: { ...attemptRequest.profile, options: {} },
        prompt: 'Hello',
        systemPrompt: 'Use Brook tools.',
        workspaceDir,
        runtimeDir: path.join(dir, 'rejected-prompt-runtime'),
        tools: {
          command: process.execPath,
          args: [path.join(dir, 'mcp.mjs')],
          env: { BROOK_TOOL_API_BASE: 'http://127.0.0.1:9' },
        },
      },
      {
        signal: new AbortController().signal,
        setSessionRef: (ref) => refs.push(ref),
      },
    );
    expect(result.status).toBe('failed');
    if (result.status === 'failed') expect(result.sessionRef).toBeUndefined();
    expect(refs).toEqual([]);
  });


  it('enables workspace-write file and shell tools only when conversation writable roots are configured', async () => {
    const { dir, home } = await setup();
    const allowed = path.join(dir, 'allowed');
    const second = path.join(dir, 'allowed-two');
    await mkdir(allowed, { recursive: true });
    await mkdir(second, { recursive: true });

    ensureChatProfile({ home, profileHome: home });
    const patchPath = path.join(home, 'profiles', 'brook-agent', 'cordis.patch.yml');
    const readOnlyPatch = await readFile(patchPath, 'utf8');
    expect(readOnlyPatch).toContain('mode: read-only');
    expect(readOnlyPatch).toContain('disabled: true');
    expect(readOnlyPatch).not.toContain('additionalWritableRoots');

    ensureChatProfile({ home, profileHome: home }, [allowed, second]);
    const writablePatch = await readFile(patchPath, 'utf8');
    expect(writablePatch).toContain('@deepseek-ai/dsh-fs-sandbox');
    expect(writablePatch).toContain('mode: workspace-write');
    expect(writablePatch).toContain('additionalWritableRoots:');
    expect(writablePatch).toContain(`- ${JSON.stringify(realpathSync(allowed))}`);
    expect(writablePatch).toContain(`- ${JSON.stringify(realpathSync(second))}`);
    expect(writablePatch).toContain('read: true');
    expect(writablePatch).toContain('write: true');
    expect(writablePatch).toContain('edit: true');
    expect(writablePatch).toContain('- id: filesystem\n  disabled: true');
    expect(writablePatch).not.toContain('- id: persistent-bash\n  disabled: true');
    expect(writablePatch).not.toContain('- id: persistent-pwsh\n  disabled: true');
    expect(writablePatch).toContain("disabled: !!js process.platform === 'win32'");

    expect(resolveConversationWritableRoots([allowed])).toEqual([realpathSync(allowed)]);
    expect(() => resolveConversationWritableRoots(['relative/path'])).toThrow('must be absolute');
    await expect(
      (async () => {
        ensureChatProfile({ home, profileHome: home }, [path.join(dir, 'missing')]);
      })(),
    ).rejects.toThrow('does not exist');
  });

  it('uses shared Context read/write paths for conversation profile roots', async () => {
    const { dir, executable, home, request: attemptRequest } = await setup();
    const writable = path.join(dir, 'context-writable');
    const readOnly = path.join(dir, 'context-read-only');
    await mkdir(writable, { recursive: true });
    await mkdir(readOnly, { recursive: true });
    const runtime = new DshAgentRuntime({
      executable,
      home,
      env: {},
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const workspaceDir = path.join(dir, 'context-path-workspace');
    const runtimeDir = path.join(dir, 'context-path-runtime');
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(runtimeDir, { recursive: true });
    const result = await runtime.startConversationTurn(
      {
        conversationId: 'conv-context-paths',
        turnId: 'turn_context_paths',
        profile: { ...attemptRequest.profile, options: {} },
        prompt: 'Hello',
        systemPrompt: 'Use Brook tools.',
        contextPaths: [
          { path: writable, desc: 'Writable repo', access: 'write' },
          { path: readOnly, desc: 'Read-only notes', access: 'read' },
        ],
        workspaceDir,
        runtimeDir,
        tools: {
          command: process.execPath,
          args: [path.join(dir, 'mcp.mjs')],
          env: { BROOK_TOOL_API_BASE: 'http://127.0.0.1:9' },
        },
      },
      {
        signal: new AbortController().signal,
        setSessionRef: () => undefined,
      },
    );
    expect(result.status).toBe('succeeded');
    const profilePatch = await readFile(
      path.join(home, 'profiles', 'brook-agent', 'cordis.patch.yml'),
      'utf8',
    );
    expect(profilePatch).toContain('mode: workspace-write');
    expect(profilePatch).toContain('additionalWritableRoots:');
    expect(profilePatch).toContain(`- ${JSON.stringify(realpathSync(writable))}`);
    expect(profilePatch).not.toContain(JSON.stringify(realpathSync(readOnly)));
  });

  it('enables read-only file tools when only Context read-only paths are configured', async () => {
    const { home } = await setup();
    ensureChatProfile({ home, profileHome: home }, [], true);
    const profilePatch = await readFile(
      path.join(home, 'profiles', 'brook-agent', 'cordis.patch.yml'),
      'utf8',
    );
    expect(profilePatch).toContain('mode: read-only');
    expect(profilePatch).toContain('read: true');
    expect(profilePatch).toContain('write: false');
    expect(profilePatch).toContain('edit: false');
    expect(profilePatch).toContain('@deepseek-ai/dsh-fs-sandbox');
    expect(profilePatch).toContain('- id: persistent-bash\n  disabled: true');
    expect(profilePatch).not.toContain('additionalWritableRoots');
  });

  it('mounts configured pi-ai provider routes in conversation and worker profiles', async () => {
    const { home } = await setup();
    const providerRoutes = {
      'opencode-go': {
        apiKeyEnv: 'OPENCODE_API_KEY',
        baseURL: 'https://opencode.ai/inference/go/openai/v1',
      },
    };

    ensureChatProfile({ home, profileHome: home, providerRoutes });
    const chatPatch = await readFile(
      path.join(home, 'profiles', 'brook-agent', 'cordis.patch.yml'),
      'utf8',
    );
    expect(chatPatch).toContain('@deepseek-ai/dsh-llm-pi-ai');
    expect(chatPatch).toContain('@deepseek-ai/dsh-llm-pi-ai/provider');
    expect(chatPatch).toContain('"provider":"opencode-go"');
    expect(chatPatch).toContain('"apiKeyEnv":"OPENCODE_API_KEY"');
    expect(chatPatch).toContain('"baseURL":"https://opencode.ai/inference/go/openai/v1"');

    const workerPatch = workerProfilePatch(undefined, providerRoutes);
    expect(workerPatch).toContain('@deepseek-ai/dsh-llm-pi-ai');
    expect(workerPatch).toContain('@deepseek-ai/dsh-llm-pi-ai/provider');
    expect(workerPatch).toContain('"provider":"opencode-go"');

    expect(() =>
      workerProfilePatch(undefined, { 'bad provider': { apiKeyEnv: 'X' } }),
    ).toThrow('providerRoutes key');
    expect(() =>
      workerProfilePatch(undefined, { opencode: [] as unknown as Record<string, unknown> }),
    ).toThrow('must be a mapping');
  });

  it('injects selected user MCP servers, preflights tools, and never writes secret values to the patch', async () => {
    const { request, dir, executable, home } = await setup();
    const captureFile = path.join(dir, 'capture-mcp.json');
    const runtime = new DshAgentRuntime({
      executable,
      home,
      workerProfile: 'workflow-worker',
      env: { TEST_CAPTURE_PATH: captureFile },
      terminationGraceMs: 500,
      shutdownGraceMs: 500,
    });
    const fixture = fileURLToPath(
      new URL('../../../agent-adapter-kit/test/fixtures/mcp-stdio-server.mjs', import.meta.url),
    );
    request.task.mcp = [
      {
        id: 'github',
        name: 'GitHub',
        revision: 1,
        sha256: 'sha',
        transport: 'stdio',
        command: process.execPath,
        args: [fixture],
        env: { MCP_TEST_TOKEN: 'GITHUB_TOKEN' },
        tools: ['secret_ok'],
      },
    ];
    request.mcpEnvironment = { GITHUB_TOKEN: 'secret-token' };
    const controller = new AbortController();
    const result = await runtime.start(
      request,
      hostFor(request, path.join(dir, 'runtime'), controller),
    );
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      env: Record<string, string>;
    };
    const policy = JSON.parse(capture.env.BROOK_MCP_POLICY ?? '{}') as {
      allowedTools?: string[];
    };
    expect(policy.allowedTools).toContain('mcp__github__secret_ok');
    const patch = await readFile(
      path.join(request.materials.attemptDir, 'dsh-launch.patch.yml'),
      'utf8',
    );
    expect(patch).toContain('@deepseek-ai/dsh-mcp-client');
    expect(patch).toContain('serverName: "github"');
    expect(patch).toContain("MCP_TEST_TOKEN: !!js 'process.env[\"GITHUB_TOKEN\"]'");
    expect(patch).toContain('failOnStartupError: true');
    expect(patch).not.toContain('secret-token');

    const missingTool = structuredClone(request);
    missingTool.task.mcp![0]!.tools = ['not_a_real_tool'];
    const failed = await runtime.start(
      missingTool,
      hostFor(missingTool, path.join(dir, 'runtime-missing'), new AbortController()),
    );
    expect(failed.status).toBe('failed');
    if (failed.status === 'failed') expect(failed.code).toBe('mcp_tool_missing');
  });

});
