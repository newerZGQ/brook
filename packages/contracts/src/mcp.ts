import { z } from 'zod';

/** MCP server ids double as the runtime tool namespace. */
export const mcpServerIdSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'MCP server id must match ^[a-z0-9][a-z0-9-]*$');
export type McpServerId = z.infer<typeof mcpServerIdSchema>;

export const mcpEnvVarNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'environment variable names must match ^[A-Za-z_][A-Za-z0-9_]*$');

const RESERVED_MCP_ENV_PREFIXES = ['BROOK_', 'DSH_', 'CODEX_', 'OPENAI_', 'DEEPSEEK_'] as const;
const RESERVED_MCP_ENV_NAMES = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'ELECTRON_RUN_AS_NODE',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'PYTHONPATH',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'COMSPEC',
  'PATHEXT',
]);

/**
 * Adapters pass selected MCP variables into the runtime process. Names owned
 * by the runtime, its credentials, or the bridge must not be overridden by a
 * environment variable reference.
 */
export function isReservedMcpSourceEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    RESERVED_MCP_ENV_NAMES.has(upper) ||
    RESERVED_MCP_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))
  );
}

/** RFC 9110 field-name token. */
export const mcpHeaderNameSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, 'invalid HTTP header name');

export const mcpToolNameSchema = z.string().min(1).max(256);

export const mcpTransportSchema = z.enum(['stdio', 'streamable-http']);
export type McpTransport = z.infer<typeof mcpTransportSchema>;

/**
 * A tool grant stored on an Agent. `all` is an explicit owner choice; an
 * omitted tools field is invalid. Tool names are the server's raw names, not
 * runtime-prefixed names.
 */
export const mcpToolPolicySchema = z.union([
  z.literal('all'),
  z.array(mcpToolNameSchema).min(1).max(256),
]);
export type McpToolPolicy = z.infer<typeof mcpToolPolicySchema>;

export const mcpBindingSchema = z.object({
  server: mcpServerIdSchema,
  tools: mcpToolPolicySchema,
});
export type McpBinding = z.infer<typeof mcpBindingSchema>;

const mcpServerBaseSchema = z.object({
  schema: z.literal('mcp-server/v1'),
  id: mcpServerIdSchema,
  name: z.string().trim().min(1).max(200),
  revision: z.number().int().positive().default(1),
  description: z.string().max(2000).optional(),
});

/**
 * A stdio MCP connection. `env` maps the child variable name to the Context
 * environment variable name whose value the executing worker resolves at
 * attempt time. Secret values are never stored in the definition.
 */
export const mcpStdioServerSchema = mcpServerBaseSchema
  .extend({
    transport: z.literal('stdio'),
    command: z.string().trim().min(1).max(4096),
    args: z.array(z.string().max(4096)).max(128).default([]),
    env: z.record(mcpEnvVarNameSchema, mcpEnvVarNameSchema).default({}),
  })
  .strict();
export type McpStdioServer = z.infer<typeof mcpStdioServerSchema>;

export const mcpCredentialsSchema = z
  .record(
    mcpHeaderNameSchema,
    z.object({
      env: mcpEnvVarNameSchema,
      prefix: z.string().max(100).optional(),
    }),
  )
  .default({});
export type McpCredentials = z.infer<typeof mcpCredentialsSchema>;

/**
 * A Streamable HTTP MCP connection. `headers` holds non-secret static
 * metadata; `credentials` maps an HTTP header to a shared environment
 * variable and an optional prefix (for example `Bearer `).
 */
export const mcpHttpServerSchema = mcpServerBaseSchema
  .extend({
    transport: z.literal('streamable-http'),
    url: z.string().trim().url().max(2048),
    headers: z.record(mcpHeaderNameSchema, z.string().max(4096)).default({}),
    credentials: mcpCredentialsSchema,
  })
  .strict();
export type McpHttpServer = z.infer<typeof mcpHttpServerSchema>;

export const mcpServerSchema = z.discriminatedUnion('transport', [
  mcpStdioServerSchema,
  mcpHttpServerSchema,
]);
export type McpServer = z.infer<typeof mcpServerSchema>;

export const mcpServerSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  revision: z.number().int().positive(),
  description: z.string().optional(),
  transport: mcpTransportSchema,
  envKeys: z.array(z.string()).default([]),
  usedByAgents: z.number().int().nonnegative().default(0),
});
export type McpServerSummary = z.infer<typeof mcpServerSummarySchema>;

/** A non-secret MCP definition frozen into a project at creation time. */
export const projectMcpSnapshotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  revision: z.number().int().positive(),
  sha256: z.string(),
  path: z.string().min(1),
});
export type ProjectMcpSnapshot = z.infer<typeof projectMcpSnapshotSchema>;

export const mcpProbeToolSchema = z.object({
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  annotations: z.record(z.unknown()).optional(),
});
export type McpProbeTool = z.infer<typeof mcpProbeToolSchema>;

export const mcpProbeResultSchema = z.object({
  serverInfo: z
    .object({
      name: z.string().optional(),
      version: z.string().optional(),
    })
    .optional(),
  tools: z.array(mcpProbeToolSchema),
});
export type McpProbeResult = z.infer<typeof mcpProbeResultSchema>;

/** Environment variable names referenced by any part of a server definition. */
export function mcpServerEnvKeys(server: McpServer): string[] {
  if (server.transport === 'stdio') {
    return [...new Set(Object.values(server.env))];
  }
  return [...new Set(Object.values(server.credentials).map((entry) => entry.env))];
}
