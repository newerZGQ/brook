import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { TaskMcpServer } from '@brook/agent-runtime';
import { pickEnvironment } from './env.js';

const STDIO_BASELINE_ENV = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SystemRoot',
  'SystemDrive',
  'ComSpec',
  'PATHEXT',
] as const;

export interface McpProbeTool {
  name: string;
  title?: string;
  description?: string;
  annotations?: Record<string, unknown>;
}

export interface McpProbeResult {
  serverInfo?: { name?: string; version?: string };
  tools: McpProbeTool[];
}

export class McpProbeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly serverId: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'McpProbeError';
  }
}

export function redactMcpValues(text: string, values: readonly string[]): string {
  let output = text;
  for (const value of [...values]
    .filter((item) => item.length >= 4)
    .sort((a, b) => b.length - a.length)) {
    if (value) output = output.split(value).join('[redacted]');
  }
  return output;
}

function ensureMcpEnvironment(server: TaskMcpServer, environment: Record<string, string>): void {
  const missing: string[] = [];
  if (server.transport === 'stdio') {
    for (const [child, source] of Object.entries(server.env ?? {})) {
      if (!Object.prototype.hasOwnProperty.call(environment, source)) {
        missing.push(`${child}<-${source}`);
      }
    }
  } else {
    for (const [header, credential] of Object.entries(server.credentials ?? {})) {
      if (!Object.prototype.hasOwnProperty.call(environment, credential.env)) {
        missing.push(`${header}<-${credential.env}`);
      }
    }
  }
  if (missing.length > 0) {
    throw new McpProbeError(
      'mcp_credentials_missing',
      `MCP server "${server.id}" is missing environment variables: ${missing.join(', ')}`,
      server.id,
      { missing },
    );
  }
}

function stdioEnvironment(server: TaskMcpServer, environment: Record<string, string>): Record<string, string> {
  const picked = pickEnvironment(process.env, STDIO_BASELINE_ENV);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(picked)) {
    if (value !== undefined) out[key] = value;
  }
  for (const [child, source] of Object.entries(server.env ?? {})) {
    out[child] = environment[source]!;
  }
  return out;
}

function httpHeaders(server: TaskMcpServer, environment: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(server.headers ?? {}) };
  for (const [header, credential] of Object.entries(server.credentials ?? {})) {
    headers[header] = `${credential.prefix ?? ''}${environment[credential.env]!}`;
  }
  return headers;
}

function mcpConnection(server: TaskMcpServer, environment: Record<string, string>, cwd?: string) {
  if (server.transport === 'stdio') {
    if (!server.command) {
      throw new McpProbeError('mcp_invalid_config', `MCP server "${server.id}" has no command`, server.id);
    }
    return {
      transport: new StdioClientTransport({
        command: server.command,
        args: server.args ?? [],
        env: stdioEnvironment(server, environment),
        ...(cwd ? { cwd } : {}),
        stderr: 'ignore',
      }),
      values: Object.values(server.env ?? {}).map((key) => environment[key] ?? ''),
    };
  }
  if (!server.url) {
    throw new McpProbeError('mcp_invalid_config', `MCP server "${server.id}" has no URL`, server.id);
  }
  const headers = httpHeaders(server, environment);
  return {
    transport: new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers },
    }),
    values: [
      ...Object.values(server.credentials ?? {}).map((credential) => environment[credential.env] ?? ''),
      ...Object.values(server.credentials ?? {}).filter((credential) => credential.prefix).map((credential) => credential.prefix ?? ''),
    ],
  };
}

async function performProbe(
  server: TaskMcpServer,
  environment: Record<string, string>,
  timeoutMs: number,
  cwd?: string,
  signal?: AbortSignal,
): Promise<McpProbeResult> {
  ensureMcpEnvironment(server, environment);
  const client = new Client(
    { name: 'brook', version: '0.5.0' },
    { versionNegotiation: { mode: 'auto' } },
  );
  const connection = mcpConnection(server, environment, cwd);
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('MCP probe timed out')), timeoutMs);
    });
    const work = (async () => {
      await client.connect(connection.transport);
      return client.listTools();
    })();
    void work.catch(() => undefined);
    const aborted = new Promise<never>((_resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('MCP probe aborted'));
        return;
      }
      onAbort = () => reject(new Error('MCP probe aborted'));
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    const listed = await Promise.race([work, timeout, aborted]);
    const serverInfo = client.getServerVersion();
    return {
      ...(serverInfo
        ? {
            serverInfo: {
              ...(typeof serverInfo.name === 'string' ? { name: serverInfo.name } : {}),
              ...(typeof serverInfo.version === 'string' ? { version: serverInfo.version } : {}),
            },
          }
        : {}),
      tools: listed.tools.map((tool) => ({
        name: tool.name,
        ...(typeof tool.title === 'string' ? { title: tool.title } : {}),
        ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
        ...(tool.annotations
          ? { annotations: tool.annotations as Record<string, unknown> }
          : {}),
      })),
    };
  } catch (error) {
    if (signal?.aborted) {
      throw new McpProbeError('mcp_aborted', 'MCP probe aborted', server.id);
    }
    throw new McpProbeError(
      'mcp_server_unavailable',
      redactMcpValues(
        `MCP server "${server.id}" could not be reached: ${(error as Error).message ?? String(error)}`,
        [...connection.values, ...Object.values(environment)],
      ),
      server.id,
    );
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    await client.close().catch(() => undefined);
  }
}

/** Connect, list tools, and close without calling any tool. */
export async function probeMcpServer(
  server: TaskMcpServer,
  environment: Record<string, string>,
  timeoutMs = 30_000,
  cwd?: string,
  signal?: AbortSignal,
): Promise<McpProbeResult> {
  return performProbe(server, environment, timeoutMs, cwd, signal);
}

/**
 * Verify every selected server is reachable and every explicitly selected
 * tool exists before the model starts. Throws McpProbeError on failure.
 */
export async function preflightMcpServers(
  servers: readonly TaskMcpServer[],
  environment: Record<string, string>,
  timeoutMs = 30_000,
  cwd?: string,
  signal?: AbortSignal,
): Promise<void> {
  for (const server of servers) {
    const probe = await probeMcpServer(server, environment, timeoutMs, cwd, signal);
    if (server.tools === 'all') continue;
    const available = new Set(probe.tools.map((tool) => tool.name));
    const missing = server.tools.filter((tool) => !available.has(tool));
    if (missing.length > 0) {
      throw new McpProbeError(
        'mcp_tool_missing',
        `MCP server "${server.id}" does not provide selected tools: ${missing.join(', ')}`,
        server.id,
        { missing },
      );
    }
  }
}
