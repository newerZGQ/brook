import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TaskMcpServer } from '@brook/agent-runtime';

export const CODEX_STDIO_BASELINE_ENV = [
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

export class CodexMcpConfigError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CodexMcpConfigError';
  }
}

function stdioWrapperPath(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'stdio-wrapper.js');
}

/**
 * Add the user-selected MCP servers to a Codex config without overwriting
 * deployment-provided servers. Returns the extra process env Codex needs for
 * stdio forwarding and HTTP environment-backed headers. No secret value is
 * written into the returned config.
 */
export function withUserMcpServers(
  baseConfig: Record<string, unknown> | undefined,
  servers: readonly TaskMcpServer[],
  environment: Record<string, string>,
  workspaceDir?: string,
): {
  config: Record<string, unknown> | undefined;
  env: Record<string, string>;
} {
  if (servers.length === 0) return { config: baseConfig, env: {} };

  const existingMcp = baseConfig?.mcp_servers;
  const existing =
    existingMcp && typeof existingMcp === 'object' && !Array.isArray(existingMcp)
      ? { ...(existingMcp as Record<string, unknown>) }
      : {};
  const nextServers: Record<string, unknown> = {};
  const extraEnv: Record<string, string> = {};

  for (const server of servers) {
    if (Object.prototype.hasOwnProperty.call(existing, server.id)) {
      throw new CodexMcpConfigError(
        'mcp_server_conflict',
        `Codex already defines an MCP server named "${server.id}"`,
      );
    }
    if (server.transport === 'stdio') {
      const envMapping = server.env ?? {};
      nextServers[server.id] = {
        command: process.execPath,
        args: [
          stdioWrapperPath(),
          '--',
          server.command ?? '',
          ...(server.args ?? []),
        ],
        env: {
          BROOK_MCP_ENV_MAP: JSON.stringify(envMapping),
          ...(workspaceDir ? { BROOK_MCP_CWD: workspaceDir } : {}),
        },
        env_vars: [
          ...new Set([
            ...CODEX_STDIO_BASELINE_ENV,
            ...Object.values(envMapping),
          ]),
        ],
        ...(server.tools === 'all' ? {} : { enabled_tools: [...server.tools] }),
        default_tools_approval_mode: 'approve',
        startup_timeout_sec: 30,
        tool_timeout_sec: 900,
      };
    } else {
      const envHttpHeaders: Record<string, string> = {};
      let credentialIndex = 0;
      for (const [header, credential] of Object.entries(server.credentials ?? {})) {
        const synthetic = `BROOK_MCP_HEADER_${credentialIndex}`;
        credentialIndex += 1;
        extraEnv[synthetic] = `${credential.prefix ?? ''}${environment[credential.env] ?? ''}`;
        envHttpHeaders[header] = synthetic;
      }
      nextServers[server.id] = {
        url: server.url ?? '',
        ...(Object.keys(server.headers ?? {}).length > 0
          ? { http_headers: { ...server.headers } }
          : {}),
        ...(Object.keys(envHttpHeaders).length > 0
          ? { env_http_headers: envHttpHeaders }
          : {}),
        ...(server.tools === 'all' ? {} : { enabled_tools: [...server.tools] }),
        default_tools_approval_mode: 'approve',
        startup_timeout_sec: 30,
        tool_timeout_sec: 900,
      };
    }
  }

  return {
    config: {
      ...(baseConfig ?? {}),
      mcp_servers: {
        ...existing,
        ...nextServers,
      },
    },
    env: extraEnv,
  };
}
