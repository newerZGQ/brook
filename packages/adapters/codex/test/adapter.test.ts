import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AttemptRequest } from '@brook/agent-runtime';
import { CodexAgentRuntime } from '../src/index.js';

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
if (process.env.TEST_CAPTURE_FILE) writeFileSync(process.env.TEST_CAPTURE_FILE, JSON.stringify({ args, cwd, input }));
const rel = process.env.TEST_OUTPUT_PATH;
if (rel && process.env.TEST_SKIP_WRITE !== '1') {
  const destination = path.join(cwd, rel);
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, process.env.TEST_OUTPUT_CONTENT ?? '# Draft\\n');
}
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
emit({ type: 'thread.started', thread_id: 'thread_fake_1' });
emit({ type: 'turn.started' });
emit({ type: 'item.completed', item: { id: 'msg_1', type: 'agent_message', text: 'Codex finished the draft.' } });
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

async function setup(extraEnv: Record<string, string> = {}) {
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
  const runtime = new CodexAgentRuntime({
    codexPath,
    env: {
      TEST_OUTPUT_PATH: 'artifacts/draft.md',
      TEST_OUTPUT_CONTENT: '# Draft\nCodex SDK output.\n',
      TEST_CAPTURE_FILE: captureFile,
      ...extraEnv,
    },
  });
  const request: AttemptRequest = {
    attemptId: 'att_codex_1',
    projectId: 'prj_test',
    nodeId: 'prd-draft',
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
      nodeId: 'prd-draft',
      nodeTitle: 'PRD Draft',
      round: 1,
      attempt: 1,
      passMethod: 'ai_ready',
      prompt: 'Draft the PRD from the notes.',
      inputs: [{ path: 'inputs/notes.md', required: true }],
      outputs: [{ path: 'artifacts/draft.md', required: true }],
      openChangeRequests: [],
      openComments: [],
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

describe('CodexAgentRuntime', () => {
  it('reports health from the Codex CLI', async () => {
    const { runtime, request } = await setup();
    const health = await runtime.health(request.profile);
    expect(health.ok).toBe(true);
    expect(health.version).toContain('0.179.0-fake');
  });

  it('runs a Codex SDK thread in an isolated workspace and commits declared outputs', async () => {
    const { runtime, request, captureFile, attemptDir } = await setup();
    const written: Array<{ path: string; content: string }> = [];
    const result = await runtime.start(request, {
      signal: new AbortController().signal,
      runtimeDir: path.join(attemptDir, 'runtime'),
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
    }
    expect(written).toEqual([
      { path: 'artifacts/draft.md', content: '# Draft\nCodex SDK output.\n' },
    ]);
    const capture = JSON.parse(await (await import('node:fs/promises')).readFile(captureFile, 'utf8')) as {
      args: string[];
      cwd: string;
      input: string;
    };
    expect(capture.args).toContain('exec');
    expect(capture.args).toContain('--skip-git-repo-check');
    expect(capture.cwd).toBe(path.join(attemptDir, 'codex-workspace'));
    expect(capture.input).toContain('Draft the PRD from the notes.');
  });

  it('does not rewrite an existing output that the agent left unchanged', async () => {
    const { runtime, request } = await setup({ TEST_SKIP_WRITE: '1' });
    const existing = path.join(request.materials.currentDir, 'artifacts', 'draft.md');
    await mkdir(path.dirname(existing), { recursive: true });
    await writeFile(existing, '# Draft\nCodex SDK output.\n');
    const written: string[] = [];
    const result = await runtime.start(request, {
      signal: new AbortController().signal,
      runtimeDir: path.join(request.materials.attemptDir, 'runtime'),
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
        async writeArtifact(p) {
          written.push(p);
        },
      },
    });
    expect(result.status).toBe('succeeded');
    expect(written).toEqual([]);
  });
});
