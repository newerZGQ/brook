export const ASK_SERVER_NAME = 'brook_ask';
export const ASK_TOOL_NAME = 'workflow_ask_user';
export const NOTIFY_TOOL_NAME = 'workflow_notify_owner';
export const COORDINATOR_TOOL_NAME = 'workflow_coordinator_decide';
export const ASK_ENV_VARS = [
  'BROOK_TOOL_API_BASE',
  'BROOK_ATTEMPT_ID',
  'BROOK_ATTEMPT_TOKEN',
  'BROOK_PROTOCOL_VERSION',
  'BROOK_ASK_USER_LEVEL',
  'BROOK_COORDINATOR',
] as const;

/**
 * Add the bundled stdio MCP question server to a Codex config without
 * disturbing deployment-provided MCP servers.
 */
export function withAskServer(
  baseConfig: Record<string, unknown> | undefined,
  askServerPath: string,
  enabledTools: string[] = [ASK_TOOL_NAME],
): Record<string, unknown> {
  const existingMcp = baseConfig?.mcp_servers;
  const mcpServers =
    existingMcp && typeof existingMcp === 'object' && !Array.isArray(existingMcp)
      ? { ...(existingMcp as Record<string, unknown>) }
      : {};
  return {
    ...(baseConfig ?? {}),
    mcp_servers: {
      ...mcpServers,
      [ASK_SERVER_NAME]: {
        command: process.execPath,
        args: [askServerPath],
        env_vars: [...ASK_ENV_VARS],
        enabled_tools: enabledTools,
        default_tools_approval_mode: 'approve',
        tool_timeout_sec: 315360000,
        startup_timeout_sec: 15,
      },
    },
  };
}
