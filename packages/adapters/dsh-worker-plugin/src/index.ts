/**
 * DSH worker-profile plugin for Brook.
 *
 * It exposes exactly the four canonical workflow I/O operations as DSH tools
 * and refuses every other tool name. The tools forward to the Brook Worker
 * Tool API over loopback HTTP using the per-attempt token passed in the
 * environment; no token or project path is stored in project files.
 *
 * This module deliberately imports no DSH runtime library so it can be
 * installed into a profile without pulling the whole DSH dependency graph.
 */

export const name = 'brook-workflow-worker';
export const inject = ['tools'];

interface ContentBlock {
  type: 'text';
  text: string;
}

interface ToolOutputDefinition {
  schema: Record<string, unknown>;
  render(args: unknown, value: unknown): ContentBlock[];
}

interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: ToolOutputDefinition;
  execute(args: Record<string, unknown>, exec: { signal?: AbortSignal }): Promise<unknown>;
}

interface ToolsService {
  register(tool: ToolDefinition): unknown;
}

interface PluginContext {
  tools: ToolsService;
  on(
    event: string,
    handler: (...args: any[]) => any,
    options?: { prepend?: boolean },
  ): unknown;
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
} as const;

function renderValue(_args: unknown, value: unknown): ContentBlock[] {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.text === 'string') {
      return [{ type: 'text', text: record.text }];
    }
  }
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

function output(): ToolOutputDefinition {
  return { schema: OUTPUT_SCHEMA, render: renderValue };
}

function bridgeConfig(): {
  base: string;
  attemptId: string;
  token: string;
  protocol: string;
} {
  const base = process.env.BROOK_TOOL_API_BASE?.trim();
  const attemptId = process.env.BROOK_ATTEMPT_ID?.trim();
  const token = process.env.BROOK_ATTEMPT_TOKEN?.trim();
  const protocol = process.env.BROOK_PROTOCOL_VERSION?.trim() || '1';
  if (!base || !attemptId || !token) {
    throw new Error('workflow tool bridge is not configured for this attempt');
  }
  return { base, attemptId, token, protocol };
}

async function callBridge(
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const config = bridgeConfig();
  const url = `${config.base.replace(/\/$/, '')}/internal/attempts/${encodeURIComponent(
    config.attemptId,
  )}/tool`;
  const response = await fetch(url, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.token}`,
      'X-Agent-Protocol-Version': config.protocol,
    },
    body: JSON.stringify({ tool, args }),
  });
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error(`workflow tool bridge returned a non-JSON response (HTTP ${response.status})`);
  }
  const payload = data as {
    ok?: boolean;
    result?: unknown;
    error?: { code?: string; message?: string };
  };
  if (!response.ok) {
    throw new Error(
      payload?.error?.message ?? `workflow tool bridge HTTP ${response.status}`,
    );
  }
  if (!payload?.ok) {
    throw new Error(
      `workflow tool ${tool} failed (${payload?.error?.code ?? 'error'}): ${
        payload?.error?.message ?? 'unknown error'
      }`,
    );
  }
  return payload.result ?? null;
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`"${key}" must be a non-empty string`);
  }
  return value;
}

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

  ctx.tools.register({
    name: 'workflow_list_inputs',
    description:
      'List the declared inputs for the current attempt with path, kind, required flag, description, existence, and size. Inputs are read-only snapshots of the declared workspace paths.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: output(),
    async execute(_args, exec) {
      const inputs = await callBridge('listInputs', {}, exec?.signal);
      return { inputs };
    },
  });

  ctx.tools.register({
    name: 'workflow_read_input',
    description:
      'Read the text content of one declared input from this attempt snapshot. The path must be one of the declared inputs (or a file inside a declared input directory). Binary or undeclared paths fail.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            'Workspace-relative input path exactly as declared, for example inputs/notes.md or artifacts/prd.md.',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: output(),
    async execute(args, exec) {
      const text = await callBridge(
        'readInput',
        { path: stringArg(args, 'path') },
        exec?.signal,
      );
      return { text };
    },
  });

  ctx.tools.register({
    name: 'workflow_read_artifact',
    description:
      'Read the current text content of one declared output artifact (the pre-attempt snapshot). Use this to revise an existing draft instead of starting from scratch.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Declared output path, for example artifacts/prd.md.',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: output(),
    async execute(args, exec) {
      const text = await callBridge(
        'readArtifact',
        { path: stringArg(args, 'path') },
        exec?.signal,
      );
      return { text };
    },
  });

  ctx.tools.register({
    name: 'workflow_write_artifact',
    description:
      'Write the full text content of one declared output artifact. It must be written to its exact declared path. All required outputs must be written during this attempt; a chat reply does not count as an artifact.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Declared output path, for example artifacts/prd.md.',
        },
        content: {
          type: 'string',
          description: 'Complete Markdown or plain-text content for the artifact.',
        },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    output: output(),
    async execute(args, exec) {
      const path = stringArg(args, 'path');
      const content = args.content;
      if (typeof content !== 'string') {
        throw new Error('"content" must be a string');
      }
      await callBridge('writeArtifact', { path, content }, exec?.signal);
      return { written: path };
    },
  });
}
