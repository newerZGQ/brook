/**
 * DSH worker-profile plugin for Brook.
 *
 * It exposes the four canonical workflow I/O operations plus the conditional
 * owner-question tool as DSH tools alongside the worker profile's native
 * workspace tools. The tools forward to the Brook Worker Tool API over
 * loopback HTTP using the per-attempt token passed in the environment; no
 * token or project path is stored in project files.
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
}
