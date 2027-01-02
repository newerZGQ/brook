import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_PROTOCOL_VERSION } from '@brook/agent-runtime';
import type { AttemptHost, AttemptRequest } from '@brook/agent-runtime';
import {
  OWNER_REQUEST_MESSAGE_MAX,
  OWNER_REQUEST_TITLE_MAX,
  normalizeOwnerRequestText,
  ownerRequestSchema,
  safeHttpUrl,
} from '@brook/contracts';
import { createAttemptMaterials } from '../src/attempt-materials.js';
import { SCRIPT_RUNTIME_ID, ScriptRuntime } from '../src/script-runtime.js';

const tempDirs: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-owner-request-'));
  tempDirs.push(dir);
  return dir;
}

interface CapturedCall {
  url: string;
  authorization: string;
  protocol: string;
  body: { tool: string; args: Record<string, unknown> };
}

async function startToolServer(
  responder: (call: { tool: string; args: Record<string, unknown> }) => {
    status?: number;
    payload: unknown;
  } = (call) => ({
    payload: {
      ok: true,
      result: call.tool === 'notifyOwner' ? { id: call.args.id ?? 'or_generated' } : { id: call.args.id },
    },
  }),
): Promise<{ baseUrl: string; calls: CapturedCall[] }> {
  const calls: CapturedCall[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        tool: string;
        args: Record<string, unknown>;
      };
      calls.push({
        url: req.url ?? '',
        authorization: String(req.headers.authorization ?? ''),
        protocol: String(req.headers['x-agent-protocol-version'] ?? ''),
        body,
      });
      const answer = responder(body);
      res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer.payload));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no server address');
  return { baseUrl: `http://127.0.0.1:${address.port}`, calls };
}

async function runScript(options: {
  source: string;
  toolBridge?: AttemptHost['toolBridge'];
  configuredEnv?: Record<string, string>;
}): Promise<{ status: string; detail: string; artifact: Record<string, unknown> | null }> {
  const dir = await tempDir();
  const workspaceDir = path.join(dir, 'workspace');
  const attemptDir = path.join(dir, 'attempt');
  await mkdir(workspaceDir, { recursive: true });
  const materials = await createAttemptMaterials({ attemptDir, workspaceDir });
  const request = {
    attemptId: 'att_1',
    projectId: 'prj1',
    agentId: 'mr-create',
    round: 1,
    attempt: 1,
    profile: {
      id: 'stage-script',
      runtimeId: SCRIPT_RUNTIME_ID,
      options: {
        source: options.source,
        env: options.configuredEnv ?? {},
      },
    },
    task: {
      projectName: 'Demo Project',
      agentTitle: 'Create MR',
      passMethod: 'ai_ready',
      inputs: [],
    },
    materials,
    timeoutMs: 20_000,
  } as unknown as AttemptRequest;
  const host: AttemptHost = {
    signal: new AbortController().signal,
    tools: {} as never,
    runtimeDir: path.join(dir, 'runtime'),
    ...(options.toolBridge ? { toolBridge: options.toolBridge } : {}),
  };
  const result = await new ScriptRuntime().start(request, host);
  let artifact: Record<string, unknown> | null = null;
  try {
    const raw = await readFile(path.join(workspaceDir, 'artifacts/result.json'), 'utf8');
    artifact = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    artifact = null;
  }
  const detail =
    result.status === 'failed' ? `${result.code}: ${result.message}` : result.status;
  return { status: result.status, detail, artifact };
}

describe('owner request contracts', () => {
  it('AC-5: accepts only http/https URLs without userinfo', () => {
    expect(safeHttpUrl('https://github.com/owner/repo/pull/11')).toBe(
      'https://github.com/owner/repo/pull/11',
    );
    expect(safeHttpUrl('  http://example.com/a?b=1  ')).toBe('http://example.com/a?b=1');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('file:///etc/passwd')).toBeNull();
    expect(safeHttpUrl('ftp://example.com/x')).toBeNull();
    expect(safeHttpUrl('https://user:pass@example.com/x')).toBeNull();
    expect(safeHttpUrl('https://user@example.com/x')).toBeNull();
    expect(safeHttpUrl('https://example.com/a b')).toBeNull();
    expect(safeHttpUrl('not a url')).toBeNull();
    expect(safeHttpUrl(`https://example.com/${'a'.repeat(2000)}`)).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });

  it('AC-5: normalizes free text to a single bounded line', () => {
    expect(normalizeOwnerRequestText('  MR   #11\n\n等待你合并\tMR  ', 200)).toBe(
      'MR #11 等待你合并 MR',
    );
    const long = normalizeOwnerRequestText('T'.repeat(OWNER_REQUEST_TITLE_MAX + 50), OWNER_REQUEST_TITLE_MAX);
    expect(long.length).toBe(OWNER_REQUEST_TITLE_MAX);
    expect(long.endsWith('…')).toBe(true);
    const longMessage = normalizeOwnerRequestText(
      'M'.repeat(OWNER_REQUEST_MESSAGE_MAX + 50),
      OWNER_REQUEST_MESSAGE_MAX,
    );
    expect(longMessage.length).toBe(OWNER_REQUEST_MESSAGE_MAX);
  });

  it('parses a persisted owner-request/v1 record and rejects invalid ones', () => {
    const parsed = ownerRequestSchema.parse({
      schema: 'owner-request/v1',
      id: 'mr:owner/repo#11',
      agent_id: 'mr-create',
      round: 1,
      attempt_id: 'att_1',
      title: 'MR #11 等待你审查合并',
      message: '等待你在 GitHub 上审查并合并。',
      url: 'https://github.com/owner/repo/pull/11',
      created_at: '2027-01-01T00:00:00.000Z',
      status: 'open',
    });
    expect(parsed.resolved_at).toBeNull();
    expect(parsed.resolved_by).toBeNull();
    expect(() =>
      ownerRequestSchema.parse({ ...parsed, title: '' }),
    ).toThrow();
    expect(() =>
      ownerRequestSchema.parse({ ...parsed, status: 'unknown' }),
    ).toThrow();
  });
});

describe('ScriptRuntime owner action channel', () => {
  it('AC-1/AC-5: ctx.requestOwnerAction and ctx.resolveOwnerAction call the attempt tool API', async () => {
    const server = await startToolServer();
    const source = [
      'export default async function (ctx) {',
      "  const requested = await ctx.requestOwnerAction({ id: 'mr:owner/repo#11', title: 'MR #11 等待你审查合并', message: 'MR #11 已创建，等待你在 GitHub 上审查并合并。', url: 'https://github.com/owner/repo/pull/11' });",
      "  const resolved = await ctx.resolveOwnerAction('mr:owner/repo#11');",
      '  await ctx.writeArtifact(',
      "    'artifacts/result.json',",
      '    JSON.stringify({ requested, resolved, base: process.env.BROOK_TOOL_API_BASE, attemptId: process.env.BROOK_ATTEMPT_ID, token: process.env.BROOK_ATTEMPT_TOKEN }),',
      '  );',
      '}',
    ].join('\n');
    const { status, detail, artifact } = await runScript({
      source,
      toolBridge: {
        baseUrl: server.baseUrl,
        attemptId: 'att_1',
        token: 'tok_secret',
        protocolVersion: AGENT_PROTOCOL_VERSION,
      },
      // Configured env must not be able to spoof the bridge credentials.
      configuredEnv: {
        BROOK_TOOL_API_BASE: 'http://127.0.0.1:1',
        BROOK_ATTEMPT_TOKEN: 'spoofed',
      },
    });
    expect(status, detail).toBe('succeeded');
    expect(artifact).toMatchObject({
      requested: { ok: true, id: 'mr:owner/repo#11' },
      resolved: { ok: true },
      base: server.baseUrl,
      attemptId: 'att_1',
      token: 'tok_secret',
    });
    expect(server.calls).toHaveLength(2);
    expect(server.calls[0]).toEqual({
      url: '/internal/attempts/att_1/tool',
      authorization: 'Bearer tok_secret',
      protocol: String(AGENT_PROTOCOL_VERSION),
      body: {
        tool: 'notifyOwner',
        args: {
          id: 'mr:owner/repo#11',
          title: 'MR #11 等待你审查合并',
          message: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
          url: 'https://github.com/owner/repo/pull/11',
        },
      },
    });
    expect(server.calls[1]!.body).toEqual({
      tool: 'resolveOwnerAction',
      args: { id: 'mr:owner/repo#11' },
    });
  });

  it('AC-5: a failing or missing bridge never fails the script stage', async () => {
    const source = [
      'export default async function (ctx) {',
      "  const requested = await ctx.requestOwnerAction({ title: 't', message: 'm', url: 'javascript:alert(1)' });",
      "  await ctx.writeArtifact('artifacts/result.json', JSON.stringify({ requested }));",
      '}',
    ].join('\n');

    const notConfigured = await runScript({ source });
    expect(notConfigured.status, notConfigured.detail).toBe('succeeded');
    expect(notConfigured.artifact).toMatchObject({ requested: { ok: false } });

    const failing = await startToolServer(() => ({
      status: 403,
      payload: { ok: false, error: { code: 'attempt_inactive', message: 'attempt credentials are no longer valid' } },
    }));
    const rejected = await runScript({
      source,
      toolBridge: {
        baseUrl: failing.baseUrl,
        attemptId: 'att_1',
        token: 'tok_secret',
        protocolVersion: AGENT_PROTOCOL_VERSION,
      },
    });
    expect(rejected.status, rejected.detail).toBe('succeeded');
    expect(rejected.artifact).toMatchObject({
      requested: { ok: false, error: expect.stringContaining('attempt_inactive') },
    });
  });
});
