import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { McpProbeResult, McpServer, McpServerSummary } from '@brook/contracts';
import type { AgentRuntime, AgentRuntimeRegistry, AttemptRequest } from '@brook/agent-runtime';
import { loadAppConfig, type ProductService } from '@brook/core';
import { buildApp } from '../src/app.js';
import { createService } from '../src/bootstrap.js';
import { SseHub } from '../src/sse.js';
import { ConversationToolbox } from '../src/conversation-tools.js';

interface Harness {
  app: FastifyInstance;
  service: ProductService;
  runtimes: AgentRuntimeRegistry;
  appDataDir: string;
  close: () => Promise<void>;
}

const harnesses: Harness[] = [];
const fixture = fileURLToPath(
  new URL('../../../packages/agent-adapter-kit/test/fixtures/mcp-stdio-server.mjs', import.meta.url),
);

async function setup(): Promise<Harness> {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), 'brook-mcp-test-'));
  const config = await loadAppConfig(appDataDir);
  const hub = new SseHub();
  const { service, conversations, runtimes } = await createService({
    appDataDir,
    config,
    hub,
    toolApiBase: 'http://127.0.0.1:1',
    log: () => undefined,
  });
  const { app } = await buildApp({ service, hub, conversations });
  const harness: Harness = {
    app,
    service,
    runtimes,
    appDataDir,
    close: async () => {
      await conversations.shutdown().catch(() => undefined);
      await app.close();
      await service.shutdown();
      await rm(appDataDir, { recursive: true, force: true });
    },
  };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.close().catch(() => undefined);
  }
});

const coordinator = {
  agent: 'fake',
  prompt: 'Decide whether to retry.',
  timeout_seconds: 30,
};

describe('MCP server management', () => {
  it('creates, probes, binds, snapshots and protects MCP servers', async () => {
    const { app, service } = await setup();
    await service.updateContext({ env: { GITHUB_TOKEN: 'secret-token' } });

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/mcp-servers',
      payload: {
        server: {
          schema: 'mcp-server/v1',
          id: 'github',
          name: 'GitHub',
          description: 'Test MCP server',
          revision: 1,
          transport: 'stdio',
          command: process.execPath,
          args: [fixture],
          env: { MCP_TEST_TOKEN: 'GITHUB_TOKEN' },
        },
      },
    });
    expect(createRes.statusCode).toBe(200);
    const server = createRes.json() as McpServer;
    expect(server.transport).toBe('stdio');

    const listRes = await app.inject({ method: 'GET', url: '/api/mcp-servers' });
    expect(listRes.statusCode).toBe(200);
    const summaries = listRes.json().servers as McpServerSummary[];
    expect(summaries[0]).toMatchObject({
      id: 'github',
      transport: 'stdio',
      envKeys: ['GITHUB_TOKEN'],
      usedByAgents: 0,
    });
    expect(JSON.stringify(summaries)).not.toContain('secret-token');

    const probeRes = await app.inject({
      method: 'POST',
      url: '/api/mcp-servers/probe',
      payload: { id: 'github' },
    });
    expect(probeRes.statusCode).toBe(200);
    const probe = probeRes.json() as McpProbeResult;
    expect(probe.tools.map((tool) => tool.name)).toContain('secret_ok');
    expect(probe.tools.map((tool) => tool.name)).toContain('echo');
    expect(probe.tools.map((tool) => tool.name)).not.toContain('forbidden_env_visible');
    expect(probeRes.body).not.toContain('secret-token');

    const agentRes = await app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        agent: {
          schema: 'agent/v1',
          id: 'mcp-user',
          name: 'MCP User',
          pass_method: 'ai_ready',
          inputs: [],
          ai: {
            agent: 'dsh',
            prompt: 'Use the configured MCP tool.',
            skills: [],
            mcp: [{ server: 'github', tools: ['secret_ok'] }],
          },
        },
      },
    });
    expect(agentRes.statusCode).toBe(200);

    const unsupportedAgent = await app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        agent: {
          schema: 'agent/v1',
          id: 'mcp-fake-user',
          name: 'MCP Fake User',
          pass_method: 'ai_ready',
          inputs: [],
          ai: {
            agent: 'fake',
            prompt: 'Use MCP with an unsupported runtime.',
            skills: [],
            mcp: [{ server: 'github', tools: ['secret_ok'] }],
          },
        },
      },
    });
    expect(unsupportedAgent.statusCode).toBe(400);
    expect(JSON.stringify(unsupportedAgent.json())).toContain('mcp_unsupported_runtime');

    const workflowRes = await app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        workflow: {
          schema: 'workflow-definition/v2',
          id: 'mcp-workflow',
          name: 'MCP Workflow',
          revision: 1,
          agents: ['mcp-user'],
          edges: [],
          coordinator,
        },
      },
    });
    expect(workflowRes.statusCode).toBe(200);
    const projectRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'MCP Project', workflowId: 'mcp-workflow' },
    });
    expect(projectRes.statusCode).toBe(200);
    const project = projectRes.json();
    expect(project.project.mcp_snapshots).toHaveLength(1);
    expect(project.project.mcp_snapshots[0]).toMatchObject({
      id: 'github',
      name: 'GitHub',
      revision: 1,
      path: 'progress/mcp-servers/github.yaml',
    });
    expect(project.workflow.agents[0].ai.mcp).toEqual([
      { server: 'github', tools: ['secret_ok'] },
    ]);
    const projectPath = (await service.listProjects()).find(
      (item) => item.id === project.project.id,
    )!.path;
    const snapshotRaw = await readFile(
      path.join(projectPath, 'progress', 'mcp-servers', 'github.yaml'),
      'utf8',
    );
    expect(snapshotRaw).toContain('GITHUB_TOKEN');
    expect(snapshotRaw).not.toContain('secret-token');

    const updateRes = await app.inject({
      method: 'PUT',
      url: '/api/mcp-servers/github',
      headers: { 'if-match': '1' },
      payload: { ...server, name: 'GitHub v2' },
    });
    expect(updateRes.statusCode).toBe(200);
    const afterUpdate = await readFile(
      path.join(projectPath, 'progress', 'mcp-servers', 'github.yaml'),
      'utf8',
    );
    expect(afterUpdate).toContain('name: GitHub');
    expect(afterUpdate).not.toContain('GitHub v2');

    const newProjectRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'MCP Project 2', workflowId: 'mcp-workflow' },
    });
    expect(newProjectRes.statusCode).toBe(200);
    expect(newProjectRes.json().project.mcp_snapshots[0].revision).toBe(2);
    expect(newProjectRes.json().project.mcp_snapshots[0].name).toBe('GitHub v2');

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: '/api/mcp-servers/github',
      headers: { 'if-match': '2', 'content-type': 'application/json' },
      payload: {},
    });
    expect(deleteRes.statusCode).toBe(422);
    expect(deleteRes.json().error.details.agents[0].id).toBe('mcp-user');
  });

  it('passes frozen MCP definitions to the attempt and resolves only referenced Context values', async () => {
    const { app, service, runtimes } = await setup();
    await service.updateContext({ env: { GITHUB_TOKEN: 'secret-token', UNUSED_SECRET: 'other' } });
    const created = await service.createMcpServer({
      schema: 'mcp-server/v1',
      id: 'github',
      name: 'GitHub',
      revision: 1,
      transport: 'stdio',
      command: process.execPath,
      args: [fixture],
      env: { MCP_TEST_TOKEN: 'GITHUB_TOKEN' },
    });
    const agent = await app.inject({
      method: 'POST',
      url: '/api/agents',
      payload: {
        agent: {
          schema: 'agent/v1',
          id: 'attempt-mcp-user',
          name: 'Attempt MCP User',
          pass_method: 'ai_ready',
          inputs: [],
          ai: {
            agent: 'dsh',
            prompt: 'Use the MCP server.',
            skills: [],
            mcp: [{ server: created.id, tools: ['secret_ok'] }],
          },
        },
      },
    });
    expect(agent.statusCode).toBe(200);
    const workflow = await app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        workflow: {
          schema: 'workflow-definition/v2',
          id: 'attempt-mcp-workflow',
          name: 'Attempt MCP Workflow',
          revision: 1,
          agents: ['attempt-mcp-user'],
          edges: [],
          coordinator,
        },
      },
    });
    expect(workflow.statusCode).toBe(200);
    const project = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'Attempt MCP Project', workflowId: 'attempt-mcp-workflow' },
    });
    expect(project.statusCode).toBe(200);

    let resolveRequest: (request: AttemptRequest) => void = () => undefined;
    const captured = new Promise<AttemptRequest>((resolve) => {
      resolveRequest = resolve;
    });
    const testRuntime: AgentRuntime = {
      id: 'dsh',
      adapterVersion: 'test',
      protocolVersion: 1,
      describe: () => ({
        id: 'dsh',
        displayName: 'Test DSH',
        capabilities: {
          ioBindings: ['tool-bridge'],
          sessionTrace: 'none',
          progressEvents: false,
          cancellation: 'native',
          userQuestions: true,
          mcp: { stdio: true, streamableHttp: true, toolFilter: 'guard' },
        },
      }),
      health: async () => ({
        ok: true,
        version: 'test',
        checkedAt: new Date().toISOString(),
      }),
      start: async (request) => {
        resolveRequest(request);
        return { status: 'succeeded' };
      },
    };
    runtimes.set('dsh', testRuntime);

    const start = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.json().project.id}/start`,
      headers: { 'if-match': '0' },
      payload: {},
    });
    expect(start.statusCode).toBe(200);
    const request = await Promise.race([
      captured,
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error('attempt did not reach the runtime')), 5000),
      ),
    ]);
    expect(request.task.mcp).toHaveLength(1);
    expect(request.task.mcp![0]).toMatchObject({
      id: 'github',
      name: 'GitHub',
      revision: 1,
      transport: 'stdio',
      command: process.execPath,
      args: [fixture],
      env: { MCP_TEST_TOKEN: 'GITHUB_TOKEN' },
      tools: ['secret_ok'],
    });
    expect(request.mcpEnvironment).toEqual({ GITHUB_TOKEN: 'secret-token' });
    expect(JSON.stringify(request.task.mcp)).not.toContain('secret-token');
    expect(JSON.stringify(request.mcpEnvironment)).not.toContain('UNUSED_SECRET');
  });

  it('exposes MCP authoring and probing to the Agent conversation toolbox', async () => {
    const { service, appDataDir } = await setup();
    await service.updateContext({ env: { GITHUB_TOKEN: 'secret-token' } });
    const toolbox = new ConversationToolbox(service, appDataDir);
    const toolNames = toolbox.definitions().map((definition) => definition.name);
    expect(toolNames).toContain('brook_probe_mcp_server');
    const listDefinition = toolbox.definitions().find(
      (definition) => definition.name === 'brook_list',
    );
    expect(JSON.stringify(listDefinition?.inputSchema)).toContain('mcp-servers');
    const agentGuide = toolbox.definitions().find(
      (definition) => definition.name === 'brook_load_skill',
    );
    expect(JSON.stringify(agentGuide?.inputSchema)).toContain('brook-author-mcp');

    const draft = {
      schema: 'mcp-server/v1',
      id: 'github',
      name: 'GitHub',
      revision: 1,
      transport: 'stdio',
      command: process.execPath,
      args: [fixture],
      env: { MCP_TEST_TOKEN: 'GITHUB_TOKEN' },
    };
    const created = (await toolbox.execute('brook_create', {
      kind: 'mcp-servers',
      value: draft,
    })) as McpServer;
    expect(created.id).toBe('github');
    const listed = (await toolbox.execute('brook_list', { kind: 'mcp-servers' })) as McpServerSummary[];
    expect(listed.map((server) => server.id)).toContain('github');
    const probed = (await toolbox.execute('brook_probe_mcp_server', {
      value: draft,
    })) as McpProbeResult;
    expect(probed.tools.map((tool) => tool.name)).toContain('secret_ok');
    expect(JSON.stringify(probed)).not.toContain('secret-token');
  });

});
