import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AttemptRequest,
  ConversationTurnHost,
  ConversationTurnRequest,
} from '@brook/agent-runtime';
import { CodexAgentRuntime } from '../src/index.js';
import { withUserMcpServers } from '../src/mcp/user.js';

const fakeCodexSource = `#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('codex-cli 0.179.0-fake\\n');
  process.exit(0);
}
const cdIndex = args.indexOf('--cd');
const cwd = cdIndex >= 0 ? args[cdIndex + 1] : process.cwd();
let input = '';
try { input = readFileSync(0, 'utf8'); } catch { input = ''; }
const env = {};
for (const [key, value] of Object.entries(process.env)) {
  if (key.startsWith('BROOK_') || key === 'GITHUB_TOKEN') env[key] = value;
}
if (process.env.TEST_CAPTURE_FILE) writeFileSync(process.env.TEST_CAPTURE_FILE, JSON.stringify({ args, cwd, input, env }));
const rel = process.env.TEST_OUTPUT_PATH;
if (rel && process.env.TEST_SKIP_WRITE !== '1') {
  const destination = path.join(cwd, rel);
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, process.env.TEST_OUTPUT_CONTENT ?? '# Draft\\n');
}
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
emit({ type: 'thread.started', thread_id: 'thread_fake_1' });
emit({ type: 'turn.started' });
if (process.env.TEST_CODEX_PHASE === '1') {
  emit({ type: 'item.completed', item: { id: 'msg_final', type: 'agent_message', phase: 'final_answer', text: 'Codex final answer.' } });
  emit({ type: 'item.completed', item: { id: 'msg_commentary', type: 'agent_message', phase: 'commentary', text: 'Commentary after the final answer.' } });
} else {
  emit({ type: 'item.completed', item: { id: 'msg_1', type: 'agent_message', text: 'Codex finished the draft.' } });
}
emit({
  type: 'turn.completed',
  usage: {
    input_tokens: 1,
    cached_input_tokens: 0,
    cache_write_input_tokens: 0,
    output_tokens: 1,
    reasoning_output_tokens: 0,
  },
});
`;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup().catch(() => undefined);
  }
});

async function setup(
  extraEnv: Record<string, string> = {},
  extraOptions: Partial<CodexAgentRuntimeOptions> = {},
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-codex-test-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const codexPath = path.join(dir, 'fake-codex.mjs');
  await writeFile(codexPath, fakeCodexSource);
  await chmod(codexPath, 0o755);
  const attemptDir = path.join(dir, 'progress', 'runtime', 'attempts', 'att_codex_1');
  const inputsDir = path.join(attemptDir, 'inputs');
  const currentDir = path.join(attemptDir, 'current');
  const stagingDir = path.join(attemptDir, 'staging');
  await mkdir(path.join(inputsDir, 'inputs'), { recursive: true });
  await mkdir(currentDir, { recursive: true });
  await mkdir(stagingDir, { recursive: true });
  await writeFile(path.join(inputsDir, 'inputs', 'notes.md'), '# Notes\nShip it.\n');
  const workspaceDir = path.join(dir, 'workspace');
  await mkdir(workspaceDir, { recursive: true });
  const captureFile = path.join(dir, 'capture.json');
  const runtime = new CodexAgentRuntime(
    {
      ...extraOptions,
      env: {
        TEST_OUTPUT_PATH: 'artifacts/draft.md',
        TEST_OUTPUT_CONTENT: '# Draft\nCodex SDK output.\n',
        TEST_CAPTURE_FILE: captureFile,
        ...extraEnv,
      },
    },
    () => codexPath,
  );
  const request: AttemptRequest = {
    attemptId: 'att_codex_1',
    projectId: 'prj_test',
    agentId: 'prd-draft',
    round: 1,
    attempt: 1,
    profile: {
      id: 'codex-writer',
      runtimeId: 'codex',
      options: { model: 'gpt-5-codex' },
    },
    task: {
      projectId: 'prj_test',
      projectName: 'Payments PRD',
      agentId: 'prd-draft',
      agentTitle: 'PRD Draft',
      round: 1,
      attempt: 1,
      passMethod: 'ai_ready',
      prompt: 'Draft the PRD from the notes and write artifacts/draft.md.',
      inputs: [{ path: 'inputs/notes.md', required: true }],
      openComments: [],
      askUserLevel: 'off',
      questionLimit: 0,
      questionsUsed: 0,
      answeredQuestions: [],
      rules: [],
    },
    materials: {
      attemptDir,
      inputsDir,
      currentDir,
      stagingDir,
      workspaceDir,
    },
    timeoutMs: 5000,
  };
  return { dir, runtime, request, captureFile, attemptDir };
}

function testToolBridge(attemptId: string, token = 'tok_test') {
  return { baseUrl: 'http://127.0.0.1:9', attemptId, token, protocolVersion: 1 };
}

function enabledToolsFromArgs(args: string[]): string[] | undefined {
  const prefix = 'mcp_servers.brook_ask.enabled_tools=';
  const flag = args.find((arg) => arg.startsWith(prefix));
  return flag ? (JSON.parse(flag.slice(prefix.length)) as string[]) : undefined;
}

describe('CodexAgentRuntime', () => {
  it('reports health from the Codex CLI', async () => {
    const { runtime, request } = await setup();
    const health = await runtime.health(request.profile);
    expect(health.ok).toBe(true);
    expect(health.version).toContain('0.179.0-fake');
  });

  it('uses defaultModel when the profile leaves model blank', async () => {
    const { runtime, request, captureFile } = await setup({}, { defaultModel: 'gpt-6.2-sol' });
    const result = await runtime.start(
      { ...request, profile: { ...request.profile, options: {} } },
      {
        signal: new AbortController().signal,
        runtimeDir: path.join(request.materials.attemptDir, 'runtime-default-model'),
        toolBridge: testToolBridge(request.attemptId),
        tools: {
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
            // The fake CLI writes the output directly into the sandbox.
          },
        },
      },
    );
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(await readFile(captureFile, 'utf8')) as { args: string[] };
    const modelIndex = capture.args.indexOf('--model');
    expect(modelIndex).toBeGreaterThanOrEqual(0);
    expect(capture.args[modelIndex + 1]).toBe('gpt-6.2-sol');
  });

  it('runs a Codex SDK thread in the project workspace and writes workspace files directly', async () => {
    const { runtime, request, captureFile } = await setup();
    const written: Array<{ path: string; content: string }> = [];
    const result = await runtime.start(request, {
      signal: new AbortController().signal,
      runtimeDir: path.join(request.materials.attemptDir, 'runtime'),
      toolBridge: testToolBridge(request.attemptId),
      tools: {
        async listInputs() {
          return [];
        },
        async readInput() {
          throw new Error('not used');
        },
        async readArtifact() {
          throw new Error('not used');
        },
        async writeArtifact(p, content) {
          written.push({ path: p, content });
        },
      },
    });
    expect(result.status).toBe('succeeded');
    if (result.status === 'succeeded') {
      expect(result.sessionRef).toBe('thread_fake_1');
      expect(result.summary).toContain('Codex finished the draft.');
      expect(result.usage).toEqual({
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
      });
    }
    expect(written).toEqual([]);
    await expect(
      readFile(path.join(request.materials.workspaceDir, 'artifacts', 'draft.md'), 'utf8'),
    ).resolves.toBe('# Draft\nCodex SDK output.\n');
    const capture = JSON.parse(await (await import('node:fs/promises')).readFile(captureFile, 'utf8')) as {
      args: string[];
      cwd: string;
      input: string;
    };
    expect(capture.args).toContain('exec');
    expect(capture.args).toContain('--skip-git-repo-check');
    expect(capture.cwd).toBe(request.materials.workspaceDir);
    expect(capture.input).toContain('Draft the PRD from the notes and write artifacts/draft.md.');
    // Agent attempts always mount the Brook MCP server so they can notify the
    // owner; with ask_user_level off only workflow_notify_owner is enabled.
    expect(enabledToolsFromArgs(capture.args)).toEqual(['workflow_notify_owner']);
  });

  it('never copies directory inputs and points Codex at the project workspace', async () => {
    const { runtime, request, captureFile, attemptDir } = await setup();
    const repoDir = path.join(request.materials.workspaceDir, 'repo');
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    await writeFile(path.join(repoDir, 'src', 'a.ts'), 'export const a = 1;');
    const directoryRequest: AttemptRequest = {
      ...request,
      task: {
        ...request.task,
        inputs: [...request.task.inputs, { path: 'repo/', required: true }],
      },
    };
    const result = await runtime.start(directoryRequest, {
      signal: new AbortController().signal,
      runtimeDir: path.join(attemptDir, 'runtime'),
      toolBridge: testToolBridge(directoryRequest.attemptId),
      tools: {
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
          // The fake CLI writes the output directly into the sandbox.
        },
      },
    });
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(await (await import('node:fs/promises')).readFile(captureFile, 'utf8')) as {
      input: string;
    };
    expect(capture.input).toContain(
      `You are working in the project workspace: ${request.materials.workspaceDir}`,
    );
    expect(capture.input).toContain('repo/');
    await expect(stat(path.join(repoDir, 'src', 'a.ts'))).resolves.toBeTruthy();
    await expect(stat(path.join(attemptDir, 'codex-workspace'))).rejects.toThrow();
  });

  it('passes agent writable roots to Codex as additional directories', async () => {
    const { runtime, request, captureFile, attemptDir, dir } = await setup();
    const root = path.join(dir, 'external-repo');
    await mkdir(root, { recursive: true });
    const rootsRequest: AttemptRequest = {
      ...request,
      contextPaths: [{ path: root, desc: 'External repository', access: 'write' }],
    };
    const result = await runtime.start(rootsRequest, {
      signal: new AbortController().signal,
      runtimeDir: path.join(attemptDir, 'runtime'),
      toolBridge: testToolBridge(rootsRequest.attemptId),
      tools: {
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
          // The fake CLI writes the output directly into the sandbox.
        },
      },
    });
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(
      await (await import('node:fs/promises')).readFile(captureFile, 'utf8'),
    ) as { args: string[]; input: string };
    const addDirIndex = capture.args.indexOf('--add-dir');
    expect(addDirIndex).toBeGreaterThanOrEqual(0);
    expect(capture.args[addDirIndex + 1]).toBe(root);
    expect(capture.input).toContain('Additional paths available through the shared agent Context');
    expect(capture.input).toContain(root);
    expect(capture.input).toContain('External repository');
    expect(capture.input).toContain(
      'Work inside the project workspace or the additional writable directories',
    );
  });

  it('configures workflow_ask_user and workflow_notify_owner when the agent allows questions', async () => {
    const { runtime, request, captureFile, attemptDir } = await setup();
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
    const result = await runtime.start(askRequest, {
      signal: new AbortController().signal,
      runtimeDir: path.join(attemptDir, 'runtime'),
      toolBridge: {
        baseUrl: 'http://127.0.0.1:9',
        attemptId: askRequest.attemptId,
        token: 'tok_secret',
        protocolVersion: 1,
      },
      tools: {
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
          // The fake CLI writes the output directly into the sandbox.
        },
      },
    });
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(await (await import('node:fs/promises')).readFile(captureFile, 'utf8')) as {
      args: string[];
      input: string;
      env: Record<string, string>;
    };
    expect(capture.args.some((arg) => arg.includes('mcp_servers.brook_ask.command'))).toBe(true);
    expect(capture.args.some((arg) => arg.includes('mcp_servers.brook_ask.enabled_tools'))).toBe(true);
    expect(enabledToolsFromArgs(capture.args)).toEqual([
      'workflow_ask_user',
      'workflow_notify_owner',
    ]);
    expect(capture.input).toContain('Question policy: medium');
    expect(capture.input).toContain('workflow_ask_user');
    expect(capture.input).toContain('Should offline mode be included?');
    expect(capture.env.BROOK_ATTEMPT_TOKEN).toBe('tok_secret');
    expect(capture.env.BROOK_ASK_USER_LEVEL).toBe('medium');
  });

  it('serves workflow_ask_user over the stdio MCP protocol', async () => {
    const requests: Array<{
      url?: string;
      authorization?: string;
      protocol?: string;
      body: { tool?: string; args?: Record<string, unknown> };
    }> = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += String(chunk);
      });
      req.on('end', () => {
        requests.push({
          url: req.url,
          authorization: req.headers.authorization,
          protocol: String(req.headers['x-agent-protocol-version'] ?? ''),
          body: JSON.parse(raw) as { tool?: string; args?: Record<string, unknown> },
        });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, result: 'Owner says hello.' }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no server address');
    const base = `http://127.0.0.1:${address.port}`;
    const script = fileURLToPath(new URL('../src/mcp/ask-brook.ts', import.meta.url));
    const child = spawn(process.execPath, [script], {
      env: {
        ...process.env,
        BROOK_TOOL_API_BASE: base,
        BROOK_ATTEMPT_ID: 'att_mcp',
        BROOK_ATTEMPT_TOKEN: 'tok_mcp',
        BROOK_PROTOCOL_VERSION: '1',
        BROOK_ASK_USER_LEVEL: 'medium',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    cleanups.push(async () => {
      child.kill();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const lines = createInterface({ input: child.stdout });
    const pending = new Map<number, (message: { result?: Record<string, unknown> }) => void>();
    lines.on('line', (line) => {
      if (!line.trim()) return;
      const message = JSON.parse(line) as { id?: unknown; result?: Record<string, unknown> };
      if (typeof message.id === 'number') {
        const resolve = pending.get(message.id);
        pending.delete(message.id);
        resolve?.(message);
      }
    });
    const rpc = (message: { id: number; [key: string]: unknown }) =>
      new Promise<{ result?: Record<string, unknown> }>((resolve, reject) => {
        pending.set(message.id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
        setTimeout(() => {
          if (pending.delete(message.id)) reject(new Error('MCP response timed out'));
        }, 5000);
      });

    const init = await rpc({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    expect(init.result?.protocolVersion).toBe('2024-11-05');
    expect(init.result?.capabilities).toEqual({ tools: {} });
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    );
    const listed = await rpc({ id: 2, method: 'tools/list' });
    const tools = listed.result?.tools as Array<{ name: string }>;
    expect(tools.map((tool) => tool.name)).toContain('workflow_ask_user');
    const called = await rpc({
      id: 3,
      method: 'tools/call',
      params: { name: 'workflow_ask_user', arguments: { question: 'Are we ready?' } },
    });
    const content = called.result?.content as Array<{ type: string; text: string }>;
    expect(content).toEqual([{ type: 'text', text: 'Owner says hello.' }]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/internal/attempts/att_mcp/tool');
    expect(requests[0]?.authorization).toBe('Bearer tok_mcp');
    expect(requests[0]?.protocol).toBe('1');
    expect(requests[0]?.body).toEqual({
      tool: 'askUser',
      args: { question: 'Are we ready?' },
    });
  });

  it('serves the coordinator decision tool over the stdio MCP protocol', async () => {
    const requests: Array<{
      url?: string;
      authorization?: string;
      body: { tool?: string; args?: Record<string, unknown> };
    }> = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += String(chunk);
      });
      req.on('end', () => {
        requests.push({
          url: req.url,
          authorization: req.headers.authorization,
          body: JSON.parse(raw) as { tool?: string; args?: Record<string, unknown> },
        });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, result: { recorded: true } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no server address');
    const base = `http://127.0.0.1:${address.port}`;
    const script = fileURLToPath(new URL('../src/mcp/ask-brook.ts', import.meta.url));
    const child = spawn(process.execPath, [script], {
      env: {
        ...process.env,
        BROOK_TOOL_API_BASE: base,
        BROOK_ATTEMPT_ID: 'att_coord_mcp',
        BROOK_ATTEMPT_TOKEN: 'tok_coord',
        BROOK_PROTOCOL_VERSION: '1',
        BROOK_ASK_USER_LEVEL: 'off',
        BROOK_COORDINATOR: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    cleanups.push(async () => {
      child.kill();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const lines = createInterface({ input: child.stdout });
    const pending = new Map<number, (message: { result?: Record<string, unknown> }) => void>();
    lines.on('line', (line) => {
      if (!line.trim()) return;
      const message = JSON.parse(line) as { id?: unknown; result?: Record<string, unknown> };
      if (typeof message.id === 'number') {
        const resolve = pending.get(message.id);
        pending.delete(message.id);
        resolve?.(message);
      }
    });
    const rpc = (message: { id: number; [key: string]: unknown }) =>
      new Promise<{ result?: Record<string, unknown> }>((resolve, reject) => {
        pending.set(message.id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
        setTimeout(() => {
          if (pending.delete(message.id)) reject(new Error('MCP response timed out'));
        }, 5000);
      });

    const init = await rpc({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    expect(init.result?.protocolVersion).toBe('2024-11-05');
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    );
    const listed = await rpc({ id: 2, method: 'tools/list' });
    const tools = listed.result?.tools as Array<{ name: string }>;
    expect(tools.map((tool) => tool.name)).toContain('workflow_coordinator_decide');
    expect(tools.map((tool) => tool.name)).not.toContain('workflow_ask_user');
    const called = await rpc({
      id: 3,
      method: 'tools/call',
      params: {
        name: 'workflow_coordinator_decide',
        arguments: {
          action: 'retry',
          target_agent_id: 'draft',
          reason: 'Retry through MCP.',
        },
      },
    });
    const content = called.result?.content as Array<{ type: string; text: string }>;
    expect(content).toEqual([{ type: 'text', text: '{"recorded":true}' }]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/internal/attempts/att_coord_mcp/tool');
    expect(requests[0]?.authorization).toBe('Bearer tok_coord');
    expect(requests[0]?.body).toEqual({
      tool: 'coordinatorDecide',
      args: { action: 'retry', target_agent_id: 'draft', reason: 'Retry through MCP.' },
    });

    const proceeded = await rpc({
      id: 4,
      method: 'tools/call',
      params: {
        name: 'workflow_coordinator_decide',
        arguments: { action: 'proceed', reason: 'Review passed.' },
      },
    });
    const proceedContent = proceeded.result?.content as Array<{ type: string; text: string }>;
    expect(proceedContent).toEqual([{ type: 'text', text: '{"recorded":true}' }]);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.body).toEqual({
      tool: 'coordinatorDecide',
      args: { action: 'proceed', reason: 'Review passed.' },
    });

    const rejected = await rpc({
      id: 5,
      method: 'tools/call',
      params: {
        name: 'workflow_coordinator_decide',
        arguments: { action: 'accept', reason: 'Not a valid action.' },
      },
    });
    const rejectedContent = rejected.result?.content as Array<{ text: string }>;
    expect(rejectedContent[0]?.text).toBe('"action" must be "retry", "noop" or "proceed"');
    expect(requests).toHaveLength(2);
  });

  it('runs and resumes a conversation with the Brook MCP tool server and operator guide', async () => {
    const { runtime, dir, captureFile } = await setup();
    const sharedPath = path.join(dir, 'shared-context');
    await mkdir(sharedPath, { recursive: true });
    const conversationId = 'conv-codex-test';
    const workspaceDir = path.join(dir, 'conversations', conversationId, 'workspace');
    const runtimeDir = path.join(dir, 'conversations', conversationId, 'runtime');
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(runtimeDir, { recursive: true });
    const tools = {
      command: process.execPath,
      args: [path.join(dir, 'fake-mcp.mjs')],
      env: {
        BROOK_TOOL_API_BASE: 'http://127.0.0.1:9',
        BROOK_CONVERSATION_ID: conversationId,
        BROOK_TURN_ID: 'turn_codex_1',
        BROOK_CONVERSATION_TOKEN: 'codex-conversation-token',
        BROOK_PROTOCOL_VERSION: '1',
      },
    };
    const refs: string[] = [];
    const host = (): ConversationTurnHost => ({
      signal: new AbortController().signal,
      setSessionRef: (ref) => refs.push(ref),
    });
    const request = (turnId: string, prompt: string, sessionRef?: string): ConversationTurnRequest => ({
      conversationId,
      turnId,
      profile: { id: conversationId, runtimeId: 'codex', options: { model: 'gpt-5-codex' } },
      prompt,
      systemPrompt: '# Brook core\nUse only Brook tools.',
      ...(sessionRef ? { sessionRef } : {}),
      contextPaths: [{ path: sharedPath, desc: 'Shared docs', access: 'read' }],
      workspaceDir,
      runtimeDir,
      tools,
    });

    const first = await runtime.startConversationTurn(request('turn_codex_1', 'Change a Skill'), host());
    expect(first.status).toBe('succeeded');
    if (first.status === 'succeeded') {
      expect(first.text).toBe('Codex finished the draft.');
      expect(first.sessionRef).toBe('thread_fake_1');
    }
    expect(refs).toContain('thread_fake_1');
    const capture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      args: string[];
      cwd: string;
      input: string;
      env: Record<string, string>;
    };
    expect(capture.args).toContain('--sandbox');
    expect(capture.args).toContain('read-only');
    expect(capture.args).toContain('--skip-git-repo-check');
    expect(capture.cwd).toBe(workspaceDir);
    const addDirIndex = capture.args.indexOf('--add-dir');
    expect(addDirIndex).toBeGreaterThanOrEqual(0);
    expect(capture.args[addDirIndex + 1]).toBe(sharedPath);
    expect(capture.args.some((arg) => arg.includes('mcp_servers.brook.command'))).toBe(true);
    expect(capture.args.some((arg) => arg.includes('mcp_servers.brook.env_vars'))).toBe(true);
    expect(capture.args.some((arg) => arg.includes('features.shell_tool=false'))).toBe(true);
    expect(capture.args.some((arg) => arg.includes('features.unified_exec=false'))).toBe(true);
    expect(capture.input).toContain('# Brook core');
    expect(capture.input).toContain('Change a Skill');
    expect(capture.env.BROOK_CONVERSATION_TOKEN).toBe('codex-conversation-token');

    const second = await runtime.startConversationTurn(
      request('turn_codex_2', 'Continue with the change', 'thread_fake_1'),
      host(),
    );
    expect(second.status).toBe('succeeded');
    const resumed = JSON.parse(await readFile(captureFile, 'utf8')) as {
      args: string[];
      input: string;
    };
    expect(resumed.args).toContain('resume');
    expect(resumed.args).toContain('thread_fake_1');
    expect(resumed.input).toBe('Continue with the change');
  });


  it('prefers a Codex final_answer message over trailing commentary', async () => {
    const { runtime, dir } = await setup({ TEST_CODEX_PHASE: '1' });
    const workspaceDir = path.join(dir, 'phase-workspace');
    await mkdir(workspaceDir, { recursive: true });
    const result = await runtime.startConversationTurn(
      {
        conversationId: 'conv-phase-test',
        turnId: 'turn_phase',
        profile: { id: 'phase', runtimeId: 'codex', options: {} },
        prompt: 'Produce the final answer',
        systemPrompt: 'Use Brook tools.',
        workspaceDir,
        runtimeDir: path.join(dir, 'phase-runtime'),
        tools: {
          command: process.execPath,
          args: [path.join(dir, 'mcp.mjs')],
          env: {
            BROOK_TOOL_API_BASE: 'http://127.0.0.1:9',
            BROOK_CONVERSATION_ID: 'conv-phase-test',
            BROOK_TURN_ID: 'turn_phase',
            BROOK_CONVERSATION_TOKEN: 'phase-token',
            BROOK_PROTOCOL_VERSION: '1',
          },
        },
      },
      { signal: new AbortController().signal, setSessionRef: () => undefined },
    );
    expect(result.status).toBe('succeeded');
    if (result.status === 'succeeded') expect(result.text).toBe('Codex final answer.');
  });

  it('adds env-backed HTTP credential headers without storing secret values', () => {
    const result = withUserMcpServers(
      { mcp_servers: { existing: { command: 'existing' } } },
      [
        {
          id: 'docs',
          name: 'Docs',
          revision: 1,
          sha256: 'sha',
          transport: 'streamable-http',
          url: 'https://mcp.example.test/mcp',
          headers: { 'X-Client': 'brook' },
          credentials: {
            Authorization: { env: 'DOCS_TOKEN', prefix: 'Bearer ' },
          },
          tools: ['search'],
        },
      ],
      { DOCS_TOKEN: 'secret-token' },
    );
    const servers = result.config?.mcp_servers as Record<string, unknown>;
    expect(servers.existing).toBeDefined();
    const docs = servers.docs as Record<string, unknown>;
    expect(docs.env_http_headers).toEqual({
      Authorization: 'BROOK_MCP_HEADER_0',
    });
    expect(docs.enabled_tools).toEqual(['search']);
    expect(result.env.BROOK_MCP_HEADER_0).toBe('Bearer secret-token');
    expect(JSON.stringify(result.config)).not.toContain('secret-token');
  });

  it('injects user MCP servers through a scrubbed launcher and fails preflight on missing tools', async () => {
    const { runtime, request, captureFile, dir } = await setup();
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
    const unusedTools = {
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
    const result = await runtime.start(request, {
      signal: new AbortController().signal,
      runtimeDir: path.join(request.materials.attemptDir, 'runtime'),
      toolBridge: testToolBridge(request.attemptId),
      tools: unusedTools,
    });
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      args: string[];
      env: Record<string, string>;
    };
    expect(capture.args.some((arg) => arg.includes('mcp_servers.github.command'))).toBe(true);
    expect(capture.args.some((arg) => arg.includes('mcp_servers.github.enabled_tools'))).toBe(
      true,
    );
    expect(capture.args.join('\n')).not.toContain('secret-token');
    expect(capture.args.some((arg) => arg.includes('stdio-wrapper.js'))).toBe(true);
    expect(capture.args.some((arg) => arg.includes('BROOK_MCP_CWD'))).toBe(true);
    expect(capture.env.GITHUB_TOKEN).toBe('secret-token');

    const missingTool = structuredClone(request);
    missingTool.task.mcp![0]!.tools = ['missing_tool'];
    const failed = await runtime.start(missingTool, {
      signal: new AbortController().signal,
      runtimeDir: path.join(dir, 'runtime-missing'),
      toolBridge: testToolBridge(missingTool.attemptId),
      tools: unusedTools,
    });
    expect(failed.status).toBe('failed');
    if (failed.status === 'failed') expect(failed.code).toBe('mcp_tool_missing');
  });

});

describe('CodexAgentRuntime Brook MCP wiring (AC-2)', () => {
  const unusedTools = {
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
      // The fake CLI writes the output directly into the sandbox.
    },
  };

  it('mounts brook_ask with workflow_notify_owner when ask_user_level is off', async () => {
    const { runtime, request, captureFile, attemptDir } = await setup();
    const result = await runtime.start(
      { ...request, task: { ...request.task, askUserLevel: 'off' } },
      {
        signal: new AbortController().signal,
        runtimeDir: path.join(attemptDir, 'runtime-notify-off'),
        toolBridge: testToolBridge(request.attemptId, 'tok_notify_off'),
        tools: unusedTools,
      },
    );
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      args: string[];
      env: Record<string, string>;
    };
    expect(capture.args.some((arg) => arg.includes('mcp_servers.brook_ask.command'))).toBe(true);
    expect(enabledToolsFromArgs(capture.args)).toEqual(['workflow_notify_owner']);
    expect(enabledToolsFromArgs(capture.args)).not.toContain('workflow_ask_user');
    expect(capture.env.BROOK_TOOL_API_BASE).toBe('http://127.0.0.1:9');
    expect(capture.env.BROOK_ATTEMPT_ID).toBe(request.attemptId);
    expect(capture.env.BROOK_ATTEMPT_TOKEN).toBe('tok_notify_off');
    expect(capture.env.BROOK_PROTOCOL_VERSION).toBe('1');
    expect(capture.env.BROOK_ASK_USER_LEVEL).toBe('off');
    expect(capture.env.BROOK_COORDINATOR).toBeUndefined();
  });

  it('mounts brook_ask with both workflow_ask_user and workflow_notify_owner when questions are on', async () => {
    const { runtime, request, captureFile, attemptDir } = await setup();
    const result = await runtime.start(
      {
        ...request,
        task: { ...request.task, askUserLevel: 'medium', questionLimit: 3, questionsUsed: 1 },
      },
      {
        signal: new AbortController().signal,
        runtimeDir: path.join(attemptDir, 'runtime-notify-medium'),
        toolBridge: testToolBridge(request.attemptId, 'tok_notify_medium'),
        tools: unusedTools,
      },
    );
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      args: string[];
      env: Record<string, string>;
    };
    expect(enabledToolsFromArgs(capture.args)).toEqual([
      'workflow_ask_user',
      'workflow_notify_owner',
    ]);
    expect(capture.env.BROOK_ATTEMPT_TOKEN).toBe('tok_notify_medium');
    expect(capture.env.BROOK_ASK_USER_LEVEL).toBe('medium');
  });

  it('does not expose workflow_notify_owner to coordinator attempts', async () => {
    const { runtime, request, captureFile, attemptDir } = await setup();
    const result = await runtime.start(
      {
        ...request,
        task: {
          ...request.task,
          role: 'coordinator',
          askUserLevel: 'off',
          prompt: 'Diagnose the failed agent and choose a decision.',
        },
      },
      {
        signal: new AbortController().signal,
        runtimeDir: path.join(attemptDir, 'runtime-notify-coordinator'),
        toolBridge: testToolBridge(request.attemptId, 'tok_notify_coordinator'),
        tools: unusedTools,
      },
    );
    expect(result.status).toBe('succeeded');
    const capture = JSON.parse(await readFile(captureFile, 'utf8')) as {
      args: string[];
      env: Record<string, string>;
    };
    expect(enabledToolsFromArgs(capture.args)).toEqual(['workflow_coordinator_decide']);
    expect(capture.env.BROOK_COORDINATOR).toBe('1');
    expect(capture.env.BROOK_ATTEMPT_TOKEN).toBe('tok_notify_coordinator');
  });

  it('fails cleanly before starting Codex when the Worker Tool bridge is missing', async () => {
    const { runtime, request, attemptDir } = await setup();
    const result = await runtime.start(
      { ...request, task: { ...request.task, askUserLevel: 'off' } },
      {
        signal: new AbortController().signal,
        runtimeDir: path.join(attemptDir, 'runtime-no-bridge'),
        tools: unusedTools,
      },
    );
    expect(result.status).toBe('failed');
    if (result.status === 'failed') {
      expect(result.code).toBe('adapter_error');
      expect(result.message).toContain('Worker Tool bridge');
    }
  });
});

describe('Codex MCP workflow_notify_owner', () => {
  it('AC-2: serves workflow_notify_owner over the stdio MCP protocol and forwards notifyOwner', async () => {
    const requests: Array<{
      url?: string;
      authorization?: string;
      body: { tool?: string; args?: Record<string, unknown> };
    }> = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += String(chunk);
      });
      req.on('end', () => {
        requests.push({
          url: req.url,
          authorization: req.headers.authorization,
          body: JSON.parse(raw) as { tool?: string; args?: Record<string, unknown> },
        });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, result: { id: 'mr:owner/repo#11' } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no server address');
    const base = `http://127.0.0.1:${address.port}`;
    const script = fileURLToPath(new URL('../src/mcp/ask-brook.ts', import.meta.url));
    const child = spawn(process.execPath, [script], {
      env: {
        ...process.env,
        BROOK_TOOL_API_BASE: base,
        BROOK_ATTEMPT_ID: 'att_notify_mcp',
        BROOK_ATTEMPT_TOKEN: 'tok_notify_mcp',
        BROOK_PROTOCOL_VERSION: '1',
        BROOK_ASK_USER_LEVEL: 'off',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    cleanups.push(async () => {
      child.kill();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const lines = createInterface({ input: child.stdout });
    const pending = new Map<number, (message: { result?: Record<string, unknown> }) => void>();
    lines.on('line', (line) => {
      if (!line.trim()) return;
      const message = JSON.parse(line) as { id?: unknown; result?: Record<string, unknown> };
      if (typeof message.id === 'number') {
        const resolve = pending.get(message.id);
        pending.delete(message.id);
        resolve?.(message);
      }
    });
    const rpc = (message: { id: number; [key: string]: unknown }) =>
      new Promise<{ result?: Record<string, unknown> }>((resolve, reject) => {
        pending.set(message.id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
        setTimeout(() => {
          if (pending.delete(message.id)) reject(new Error('MCP response timed out'));
        }, 5000);
      });

    const init = await rpc({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    expect(init.result?.protocolVersion).toBe('2024-11-05');
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    );
    const listed = await rpc({ id: 2, method: 'tools/list' });
    const tools = listed.result?.tools as Array<{ name: string }>;
    expect(tools.map((tool) => tool.name)).toContain('workflow_notify_owner');
    expect(tools.map((tool) => tool.name)).not.toContain('workflow_ask_user');
    const called = await rpc({
      id: 3,
      method: 'tools/call',
      params: {
        name: 'workflow_notify_owner',
        arguments: {
          id: 'mr:owner/repo#11',
          title: 'MR #11 等待你审查合并',
          message: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
          url: 'https://github.com/owner/repo/pull/11',
        },
      },
    });
    const content = called.result?.content as Array<{ type: string; text: string }>;
    expect(content).toEqual([{ type: 'text', text: JSON.stringify({ id: 'mr:owner/repo#11' }) }]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/internal/attempts/att_notify_mcp/tool');
    expect(requests[0]?.authorization).toBe('Bearer tok_notify_mcp');
    expect(requests[0]?.body).toEqual({
      tool: 'notifyOwner',
      args: {
        title: 'MR #11 等待你审查合并',
        message: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
        id: 'mr:owner/repo#11',
        url: 'https://github.com/owner/repo/pull/11',
      },
    });
  });
});
