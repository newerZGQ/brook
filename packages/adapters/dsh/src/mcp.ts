import { createHash } from 'node:crypto';
import type { TaskMcpServer } from '@brook/agent-runtime';

const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/g;
const MAX_PUBLIC_NAME_LENGTH = 64;
const HASH_LENGTH = 12;

/** Mirrors @deepseek-ai/dsh-mcp-client's stable public tool-name contract. */
export function dshPublicToolName(serverName: string, rawName: string): string {
  const joined = `mcp__${serverName}__${rawName}`;
  const normalized = joined.replace(INVALID_NAME_CHARS, '_');
  if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME_LENGTH) return normalized;
  const hash = createHash('sha256')
    .update(`${serverName}\0${rawName}`)
    .digest('hex')
    .slice(0, HASH_LENGTH);
  return `${normalized.slice(0, MAX_PUBLIC_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`;
}

export interface DshMcpGuardPolicy {
  allowAllServers: string[];
  allowedTools: string[];
}

export function dshMcpGuardPolicy(servers: readonly TaskMcpServer[]): DshMcpGuardPolicy {
  const allowAllServers: string[] = [];
  const allowedTools: string[] = [];
  for (const server of servers) {
    if (server.tools === 'all') {
      allowAllServers.push(server.id);
    } else {
      for (const tool of server.tools) {
        allowedTools.push(dshPublicToolName(server.id, tool));
      }
    }
  }
  return { allowAllServers, allowedTools };
}

function yamlQuoted(value: string): string {
  return JSON.stringify(value);
}

function jsScalar(expression: string): string {
  return `!!js '${expression.replace(/'/g, "''")}'`;
}

/**
 * Build readable, secret-free DSH loader rows. Environment values are loaded
 * by expression from the attempt's process environment at plugin startup.
 */
export function dshMcpPatchLines(servers: readonly TaskMcpServer[]): string[] {
  if (servers.length === 0) return [];
  const lines: string[] = ['- insert:'];
  for (const server of servers) {
    const rowId = `mcp-user-${server.id}`;
    lines.push(`    - id: ${rowId}`);
    lines.push('      name: "@deepseek-ai/dsh-mcp-client"');
    lines.push('      config:');
    lines.push(`        serverName: ${yamlQuoted(server.id)}`);
    if (server.transport === 'stdio') {
      lines.push('        transport: stdio');
      lines.push(`        command: ${yamlQuoted(server.command ?? '')}`);
      lines.push(`        args: ${JSON.stringify(server.args ?? [])}`);
      const envEntries = Object.entries(server.env ?? {});
      if (envEntries.length > 0) {
        lines.push('        env:');
        for (const [child, source] of envEntries) {
          lines.push(
            `          ${child}: ${jsScalar(`process.env[${JSON.stringify(source)}]`)}`,
          );
        }
      }
    } else {
      lines.push('        transport: streamable-http');
      lines.push(`        url: ${yamlQuoted(server.url ?? '')}`);
      const headerLines: string[] = [];
      for (const [name, value] of Object.entries(server.headers ?? {})) {
        headerLines.push(`          ${name}: ${yamlQuoted(value)}`);
      }
      for (const [name, credential] of Object.entries(server.credentials ?? {})) {
        const expression = `${JSON.stringify(credential.prefix ?? '')} + (process.env[${JSON.stringify(credential.env)}] ?? "")`;
        headerLines.push(`          ${name}: ${jsScalar(expression)}`);
      }
      if (headerLines.length > 0) {
        lines.push('        headers:');
        lines.push(...headerLines);
      }
    }
    lines.push('        startupTimeoutMs: 30000');
    lines.push('        failOnStartupError: true');
  }
  return lines;
}
