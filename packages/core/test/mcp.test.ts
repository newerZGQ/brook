import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentLibrary } from '../src/agent-library.js';
import { validateAgent } from '../src/agent-definition.js';
import { McpServerLibrary, validateMcpServer } from '../src/mcp-server-library.js';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function setupLibrary() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-mcp-library-'));
  dirs.push(dir);
  const library = new McpServerLibrary({ dir });
  await library.init();
  return library;
}

const stdioServer = {
  schema: 'mcp-server/v1',
  id: 'github',
  name: 'GitHub',
  revision: 1,
  transport: 'stdio',
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-github'],
  env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'GITHUB_TOKEN' },
};

const httpServer = {
  schema: 'mcp-server/v1',
  id: 'docs',
  name: 'Docs',
  revision: 1,
  transport: 'streamable-http',
  url: 'https://mcp.example.test/mcp',
  headers: { 'X-Client': 'brook' },
  credentials: {
    Authorization: { env: 'DOCS_TOKEN', prefix: 'Bearer ' },
  },
};

describe('MCP server definitions', () => {
  it('validates secret boundaries and transport fields', () => {
    expect(validateMcpServer(stdioServer).result.valid).toBe(true);
    expect(validateMcpServer(httpServer).result.valid).toBe(true);

    const reserved = validateMcpServer({ ...stdioServer, id: 'brook-ask' });
    expect(reserved.result.valid).toBe(false);
    expect(reserved.result.errors.map((error) => error.code)).toContain('reserved_mcp_id');

    const secretHeader = validateMcpServer({
      ...httpServer,
      headers: { Authorization: 'Bearer literal-token' },
    });
    expect(secretHeader.result.valid).toBe(false);
    expect(secretHeader.result.errors.map((error) => error.code)).toContain(
      'credential_header_literal',
    );

    const overlap = validateMcpServer({
      ...httpServer,
      headers: { Authorization: 'static' },
      credentials: { Authorization: { env: 'DOCS_TOKEN' } },
    });
    expect(overlap.result.valid).toBe(false);

    const plainHttp = validateMcpServer({
      ...httpServer,
      url: 'http://mcp.example.test/mcp',
    });
    expect(plainHttp.result.valid).toBe(true);
    expect(plainHttp.result.warnings.map((warning) => warning.code)).toContain(
      'insecure_mcp_url',
    );

    const reservedEnv = validateMcpServer({
      ...stdioServer,
      env: { TOKEN: 'BROOK_ATTEMPT_TOKEN' },
    });
    expect(reservedEnv.result.valid).toBe(false);
    expect(reservedEnv.result.errors.map((error) => error.code)).toContain(
      'reserved_mcp_env',
    );
  });

  it('creates, updates, duplicates and deletes library entries', async () => {
    const library = await setupLibrary();
    const created = await library.create({
      ...stdioServer,
      id: undefined,
      name: 'Long GitHub connection name',
    });
    expect(created.id.length).toBeLessThanOrEqual(32);
    expect(created.id).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    expect(created.revision).toBe(1);
    expect(created.name).toBe('Long GitHub connection name');

    const updated = await library.update(
      created.id,
      { ...created, name: 'GitHub', env: { TOKEN: 'GITHUB_TOKEN' } },
      1,
    );
    expect(updated.revision).toBe(2);
    expect(updated.transport === 'stdio' && updated.env.TOKEN).toBe('GITHUB_TOKEN');
    await expect(library.update(created.id, updated, 1)).rejects.toMatchObject({
      code: 'revision_conflict',
    });

    const copy = await library.duplicate(created.id);
    expect(copy.id).not.toBe(created.id);
    expect(copy.name).toContain('(copy)');
    expect(copy.revision).toBe(1);

    await library.delete(copy.id);
    await expect(library.get(copy.id)).rejects.toMatchObject({ code: 'not_found' });
    expect((await library.list()).map((server) => server.id)).toContain(created.id);
  });

  it('rejects duplicate names and duplicate credential headers after normalization', () => {
    const duplicate = validateMcpServer({
      ...httpServer,
      headers: { 'x-client': 'brook' },
      credentials: { 'X-Client': { env: 'TOKEN' } },
    });
    expect(duplicate.result.valid).toBe(false);
  });
});

describe('Agent MCP bindings', () => {
  const agent = {
    schema: 'agent/v1',
    id: 'draft',
    name: 'Draft',
    pass_method: 'ai_ready',
    inputs: [],
    ai: {
      agent: 'dsh',
      prompt: 'Draft the PRD.',
      mcp: [{ server: 'github', tools: ['search_issues'] }],
    },
  };

  it('validates referenced servers, duplicate grants and runtime support', () => {
    expect(
      validateAgent(agent, {
        mcpServerIds: ['github'],
        mcpSupport: () => true,
      }).result.valid,
    ).toBe(true);

    const missing = validateAgent(
      { ...agent, ai: { ...agent.ai, mcp: [{ server: 'missing', tools: 'all' }] } },
      { mcpServerIds: ['github'], mcpSupport: () => true },
    );
    expect(missing.result.errors.map((error) => error.code)).toContain('unknown_mcp_server');

    const duplicateServer = validateAgent(
      {
        ...agent,
        ai: {
          ...agent.ai,
          mcp: [
            { server: 'github', tools: ['a'] },
            { server: 'github', tools: ['b'] },
          ],
        },
      },
      { mcpServerIds: ['github'], mcpSupport: () => true },
    );
    expect(duplicateServer.result.errors.map((error) => error.code)).toContain(
      'duplicate_mcp_server',
    );

    const duplicateTool = validateAgent(
      {
        ...agent,
        ai: { ...agent.ai, mcp: [{ server: 'github', tools: ['a', 'a'] }] },
      },
      { mcpServerIds: ['github'], mcpSupport: () => true },
    );
    expect(duplicateTool.result.errors.map((error) => error.code)).toContain(
      'duplicate_mcp_tool',
    );

    const unsupported = validateAgent(agent, {
      mcpServerIds: ['github'],
      mcpSupport: () => false,
    });
    expect(unsupported.result.errors.map((error) => error.code)).toContain(
      'mcp_unsupported_runtime',
    );
  });

  it('keeps MCP grants when an Agent is loaded by the library', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-mcp-agent-'));
    dirs.push(dir);
    const mcp = await setupLibrary();
    await mcp.create(stdioServer);
    const library = new AgentLibrary({
      dir,
      runtimeIds: () => ['dsh'],
      mcpServerIds: () => ['github'],
      mcpSupport: () => true,
    });
    await library.init();
    const created = await library.create({
      ...agent,
      name: 'GitHub Drafter',
      ai: { ...agent.ai, mcp: [{ server: 'github', tools: ['search_issues'] }] },
    });
    expect(created.ai?.mcp).toEqual([{ server: 'github', tools: ['search_issues'] }]);
  });
});
