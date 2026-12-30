import type { AgentRuntime, TaskMcpServer } from '@brook/agent-runtime';

/** Every environment variable referenced by a set of task MCP bindings. */
export function mcpEnvironmentKeys(servers: readonly TaskMcpServer[]): string[] {
  const keys = new Set<string>();
  for (const server of servers) {
    if (server.transport === 'stdio') {
      for (const env of Object.values(server.env ?? {})) keys.add(env);
    } else {
      for (const credential of Object.values(server.credentials ?? {})) {
        keys.add(credential.env);
      }
    }
  }
  return [...keys];
}

/** Pick only the shared environment values referenced by the attempt's MCP bindings. */
export function resolveMcpEnvironment(
  servers: readonly TaskMcpServer[],
  environment: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of mcpEnvironmentKeys(servers)) {
    if (Object.prototype.hasOwnProperty.call(environment, key)) {
      out[key] = environment[key]!;
    }
  }
  return out;
}

/** Whether one runtime can inject every task MCP server and enforce its tool grant. */
export function runtimeSupportsMcpServers(
  runtime: AgentRuntime,
  servers: readonly TaskMcpServer[],
): boolean {
  if (servers.length === 0) return true;
  const capability = runtime.describe().capabilities.mcp;
  if (!capability || capability.toolFilter === 'none') return false;
  return servers.every((server) =>
    server.transport === 'stdio' ? capability.stdio : capability.streamableHttp,
  );
}
