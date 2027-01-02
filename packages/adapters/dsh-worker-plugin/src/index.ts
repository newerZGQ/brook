/**
 * DSH worker-profile plugin for Brook.
 *
 * It exposes the four canonical workflow I/O operations plus the conditional
 * owner-question tool and the owner-notification tool as DSH tools alongside
 * the worker profile's native workspace tools. The tools forward to the Brook
 * Worker Tool API over loopback HTTP using the per-attempt token passed in the
 * environment; no token or project path is stored in project files.
 *
 * This module deliberately imports no DSH runtime library so it can be
 * installed into a profile without pulling the whole DSH dependency graph.
 */

import type { PluginContext } from './types.js';
import { registerTools } from './tools.js';

export const name = 'brook-workflow-worker';
export const inject = ['tools'];

export function apply(ctx: PluginContext): void {
  registerTools(ctx);
  registerMcpGuard(ctx);
}

interface McpGuardPolicy {
  allowAllServers: string[];
  allowedTools: string[];
}

function registerMcpGuard(ctx: PluginContext): void {
  const raw = process.env.BROOK_MCP_POLICY;
  if (!raw) return;
  if (!ctx.tools.guard) {
    throw new Error('MCP tool policy requires the DSH tools.guard API');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    ctx.tools.guard(() => 'MCP tool policy is invalid; this attempt cannot call MCP tools.');
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    ctx.tools.guard(() => 'MCP tool policy is invalid; this attempt cannot call MCP tools.');
    return;
  }
  const policy = parsed as Partial<McpGuardPolicy>;
  const allowAllServers = Array.isArray(policy.allowAllServers)
    ? policy.allowAllServers.filter((value): value is string => typeof value === 'string')
    : [];
  const allowedTools = new Set(
    Array.isArray(policy.allowedTools)
      ? policy.allowedTools.filter((value): value is string => typeof value === 'string')
      : [],
  );
  ctx.tools.guard((execution) => {
    if (!execution.name.startsWith('mcp__')) return undefined;
    if (allowedTools.has(execution.name)) return undefined;
    for (const server of allowAllServers) {
      if (execution.name.startsWith(`mcp__${server}__`)) return undefined;
    }
    return `MCP tool ${execution.name} is not authorized for this agent attempt.`;
  });
}
