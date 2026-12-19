/**
 * DSH worker-profile plugin for Brook.
 *
 * It exposes the four canonical workflow I/O operations plus the conditional
 * owner-question tool as DSH tools, and refuses every other tool name. The
 * tools forward to the Brook Worker Tool API over loopback HTTP using the
 * per-attempt token passed in the environment; no token or project path is
 * stored in project files.
 *
 * This module deliberately imports no DSH runtime library so it can be
 * installed into a profile without pulling the whole DSH dependency graph.
 */

import type { PluginContext } from './types.js';
import { registerTools } from './tools.js';

export const name = 'brook-workflow-worker';
export const inject = ['tools'];

export function apply(ctx: PluginContext): void {
  // Defence in depth: even if another patch adds a non-workflow tool, the
  // worker refuses to run it.
  ctx.on(
    'tools/pre-execute',
    async (exec: { name?: string }, next: () => Promise<unknown>) => {
      if (typeof exec?.name !== 'string' || !exec.name.startsWith('workflow_')) {
        return {
          kind: 'deny',
          reason: 'Only workflow_* tools are available in this worker.',
        };
      }
      return next();
    },
    { prepend: true },
  );

  registerTools(ctx);
}
