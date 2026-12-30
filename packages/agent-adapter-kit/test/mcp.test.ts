import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { TaskMcpServer } from '@brook/agent-runtime';
import { preflightMcpServers, probeMcpServer } from '../src/mcp.js';

const fixture = fileURLToPath(new URL('./fixtures/mcp-stdio-server.mjs', import.meta.url));

function stdioTask(tools: TaskMcpServer['tools'] = 'all'): TaskMcpServer {
  return {
    id: 'github',
    name: 'GitHub',
    revision: 1,
    sha256: 'x',
    transport: 'stdio',
    command: process.execPath,
    args: [fixture],
    env: { MCP_TEST_TOKEN: 'GITHUB_TOKEN' },
    tools,
  };
}

describe('MCP probing and preflight', () => {
  it('discovers tools without calling them', async () => {
    const result = await probeMcpServer(stdioTask(), { GITHUB_TOKEN: 'secret-token' });
    expect(result.serverInfo).toEqual({ name: 'brook-test-mcp', version: '1.0.0' });
    expect(result.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['echo', 'second_tool', 'secret_ok']),
    );
  });

  it('does not inherit unrelated process credentials', async () => {
    process.env.MCP_TEST_FORBIDDEN = 'must-not-leak';
    try {
      const result = await probeMcpServer(stdioTask(), { GITHUB_TOKEN: 'secret-token' });
      expect(result.tools.map((tool) => tool.name)).not.toContain('forbidden_env_visible');
    } finally {
      delete process.env.MCP_TEST_FORBIDDEN;
    }
  });

  it('fails on missing environment variables and missing selected tools', async () => {
    await expect(probeMcpServer(stdioTask(), {})).rejects.toMatchObject({
      code: 'mcp_credentials_missing',
    });
    await expect(
      preflightMcpServers([stdioTask(['secret_ok'])], { GITHUB_TOKEN: 'secret-token' }),
    ).resolves.toBeUndefined();
    await expect(
      preflightMcpServers([stdioTask(['not_a_real_tool'])], {
        GITHUB_TOKEN: 'secret-token',
      }),
    ).rejects.toMatchObject({ code: 'mcp_tool_missing' });
  });

  it('reports failed launches as unavailable without leaking the token', async () => {
    const missingCommand: TaskMcpServer = {
      ...stdioTask(),
      command: path.join('/definitely/missing', 'mcp-command'),
    };
    await expect(
      probeMcpServer(missingCommand, { GITHUB_TOKEN: 'secret-token' }),
    ).rejects.toMatchObject({ code: 'mcp_server_unavailable' });
    try {
      await probeMcpServer(missingCommand, { GITHUB_TOKEN: 'secret-token' });
    } catch (error) {
      expect((error as Error).message).not.toContain('secret-token');
    }
  });
});
