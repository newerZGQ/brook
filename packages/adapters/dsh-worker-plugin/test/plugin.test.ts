import { afterEach, describe, expect, it, vi } from 'vitest';
import { apply } from '../src/index.js';

type RegisteredTool = {
  name: string;
  description: string;
  execute(
    args: Record<string, unknown>,
    exec?: { signal?: AbortSignal },
  ): Promise<unknown>;
};

function createContext() {
  const tools = new Map<string, RegisteredTool>();
  const guards: Array<(execution: { name: string }) => string | undefined> = [];
  const ctx = {
    tools: {
      register(tool: RegisteredTool) {
        tools.set(tool.name, tool);
        return tool;
      },
      guard(guard: (execution: { name: string }) => string | undefined) {
        guards.push(guard);
        return guard;
      },
    },
    on() {
      return undefined;
    },
  };
  return { ctx, tools, guards };
}

const originalEnv = { ...process.env };

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
});

describe('Brook DSH worker plugin owner questions', () => {
  it('enforces explicit MCP tool grants and all-tools server namespaces', () => {
    process.env.BROOK_ASK_USER_LEVEL = 'off';
    process.env.BROOK_MCP_POLICY = JSON.stringify({
      allowAllServers: ['docs'],
      allowedTools: ['mcp__github__search_issues'],
    });
    const { ctx, guards } = createContext();
    apply(ctx as never);
    expect(guards).toHaveLength(1);
    const check = guards[0]!;
    expect(check({ name: 'mcp__github__search_issues' })).toBeUndefined();
    expect(check({ name: 'mcp__docs__anything' })).toBeUndefined();
    expect(check({ name: 'mcp__github__create_issue' })).toContain('not authorized');
    expect(check({ name: 'mcp__other__search_issues' })).toContain('not authorized');
    expect(check({ name: 'bash' })).toBeUndefined();
  });

  it('fails closed when an MCP policy is present but tools.guard is unavailable', () => {
    process.env.BROOK_MCP_POLICY = JSON.stringify({ allowAllServers: [], allowedTools: [] });
    const ctx = {
      tools: {
        register() {
          return undefined;
        },
      },
      on() {
        return undefined;
      },
    };
    expect(() => apply(ctx as never)).toThrow('tools.guard');
  });

  it('registers the question tool only when the attempt allows questions', () => {
    process.env.BROOK_ASK_USER_LEVEL = 'off';
    const off = createContext();
    apply(off.ctx as never);
    expect(off.tools.has('workflow_ask_user')).toBe(false);
    expect(off.tools.has('workflow_write_artifact')).toBe(true);

    process.env.BROOK_ASK_USER_LEVEL = 'medium';
    const medium = createContext();
    apply(medium.ctx as never);
    expect(medium.tools.has('workflow_ask_user')).toBe(true);
  });

  it('forwards the question to the Worker Tool API and returns the answer text', async () => {
    process.env.BROOK_ASK_USER_LEVEL = 'medium';
    process.env.BROOK_TOOL_API_BASE = 'http://127.0.0.1:9';
    process.env.BROOK_ATTEMPT_ID = 'att_test';
    process.env.BROOK_ATTEMPT_TOKEN = 'tok_test';
    process.env.BROOK_PROTOCOL_VERSION = '1';
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true, result: 'Owner answer' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { ctx, tools } = createContext();
    apply(ctx as never);
    const result = await tools.get('workflow_ask_user')!.execute(
      { question: 'Are we ready?' },
      { signal: new AbortController().signal },
    );
    expect(result).toEqual({ text: 'Owner answer' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { method: string; headers: Record<string, string>; body: string },
    ];
    expect(url).toBe('http://127.0.0.1:9/internal/attempts/att_test/tool');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer tok_test');
    expect(init.headers['X-Agent-Protocol-Version']).toBe('1');
    expect(JSON.parse(init.body)).toEqual({
      tool: 'askUser',
      args: { question: 'Are we ready?' },
    });
  });

  it('registers the coordinator decision tool and hides workspace writes in coordinator mode', async () => {
    process.env.BROOK_ASK_USER_LEVEL = 'off';
    process.env.BROOK_COORDINATOR = '1';
    process.env.BROOK_TOOL_API_BASE = 'http://127.0.0.1:9';
    process.env.BROOK_ATTEMPT_ID = 'att_coord';
    process.env.BROOK_ATTEMPT_TOKEN = 'tok_coord';
    process.env.BROOK_PROTOCOL_VERSION = '1';
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true, result: { recorded: true } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { ctx, tools } = createContext();
    apply(ctx as never);
    expect(tools.has('workflow_coordinator_decide')).toBe(true);
    expect(tools.has('workflow_write_artifact')).toBe(false);
    const result = await tools.get('workflow_coordinator_decide')!.execute(
      { action: 'retry', target_agent_id: 'draft', reason: 'Retry the failed draft.' },
      { signal: new AbortController().signal },
    );
    expect(result).toEqual({ text: JSON.stringify({ recorded: true }) });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { method: string; headers: Record<string, string>; body: string },
    ];
    expect(url).toBe('http://127.0.0.1:9/internal/attempts/att_coord/tool');
    expect(init.headers.Authorization).toBe('Bearer tok_coord');
    expect(JSON.parse(init.body)).toEqual({
      tool: 'coordinatorDecide',
      args: { action: 'retry', target_agent_id: 'draft', reason: 'Retry the failed draft.' },
    });
  });
});

describe('Brook DSH worker plugin coordinator gate decisions', () => {
  it('accepts proceed and still rejects unknown actions', async () => {
    process.env.BROOK_ASK_USER_LEVEL = 'off';
    process.env.BROOK_COORDINATOR = '1';
    process.env.BROOK_TOOL_API_BASE = 'http://127.0.0.1:9';
    process.env.BROOK_ATTEMPT_ID = 'att_gate';
    process.env.BROOK_ATTEMPT_TOKEN = 'tok_gate';
    process.env.BROOK_PROTOCOL_VERSION = '1';
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true, result: { recorded: true } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { ctx, tools } = createContext();
    apply(ctx as never);
    const tool = tools.get('workflow_coordinator_decide')!;
    const result = await tool.execute(
      { action: 'proceed', reason: 'Review passed.' },
      { signal: new AbortController().signal },
    );
    expect(result).toEqual({ text: JSON.stringify({ recorded: true }) });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { body: string },
    ];
    expect(url).toBe('http://127.0.0.1:9/internal/attempts/att_gate/tool');
    expect(JSON.parse(init.body)).toEqual({
      tool: 'coordinatorDecide',
      args: { action: 'proceed', reason: 'Review passed.' },
    });
    await expect(
      tool.execute({ action: 'accept', reason: 'Not a valid action.' }),
    ).rejects.toThrow('"action" must be "retry", "noop" or "proceed"');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('Brook DSH worker plugin owner action notifications', () => {
  it('AC-2: registers workflow_notify_owner regardless of the question level and forwards notifyOwner without blocking', async () => {
    process.env.BROOK_ASK_USER_LEVEL = 'off';
    process.env.BROOK_TOOL_API_BASE = 'http://127.0.0.1:9';
    process.env.BROOK_ATTEMPT_ID = 'att_notify';
    process.env.BROOK_ATTEMPT_TOKEN = 'tok_notify';
    process.env.BROOK_PROTOCOL_VERSION = '1';
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({ ok: true, result: { id: 'mr:owner/repo#11', status: 'open' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const { ctx, tools } = createContext();
    apply(ctx as never);
    expect(tools.has('workflow_ask_user')).toBe(false);
    const tool = tools.get('workflow_notify_owner')!;
    expect(tool).toBeTruthy();
    const result = await tool.execute(
      {
        id: 'mr:owner/repo#11',
        title: 'MR #11 等待你审查合并',
        message: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
        url: 'https://github.com/owner/repo/pull/11',
      },
      { signal: new AbortController().signal },
    );
    expect(result).toEqual({
      text: JSON.stringify({ id: 'mr:owner/repo#11', status: 'open' }),
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { method: string; headers: Record<string, string>; body: string },
    ];
    expect(url).toBe('http://127.0.0.1:9/internal/attempts/att_notify/tool');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer tok_notify');
    expect(init.headers['X-Agent-Protocol-Version']).toBe('1');
    expect(JSON.parse(init.body)).toEqual({
      tool: 'notifyOwner',
      args: {
        title: 'MR #11 等待你审查合并',
        message: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
        id: 'mr:owner/repo#11',
        url: 'https://github.com/owner/repo/pull/11',
      },
    });
  });

  it('AC-2: coordinator attempts do not get workflow_notify_owner', () => {
    process.env.BROOK_ASK_USER_LEVEL = 'off';
    process.env.BROOK_COORDINATOR = '1';
    const { ctx, tools } = createContext();
    apply(ctx as never);
    expect(tools.has('workflow_notify_owner')).toBe(false);
  });
});
