import { callBridge, stringArg } from './bridge.js';
import type {
  ContentBlock,
  PluginContext,
  ToolDefinition,
  ToolOutputDefinition,
} from './types.js';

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

function register(ctx: PluginContext, tool: ToolDefinition): void {
  ctx.tools.register(tool);
}

export function registerTools(ctx: PluginContext): void {
  register(ctx, {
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

  register(ctx, {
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

  register(ctx, {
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

  register(ctx, {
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

  const askUserLevel = process.env.BROOK_ASK_USER_LEVEL?.trim() || 'off';
  if (askUserLevel !== 'off') {
    register(ctx, {
      name: 'workflow_ask_user',
      description:
        'Ask the project owner one question and wait for the answer. Use this only when required information is missing and cannot be inferred from the declared inputs or current artifacts. The call pauses the attempt until the owner answers or the attempt is closed. Follow the task rules for the configured question budget.',
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description:
              'A self-contained question for the project owner. Ask one question at a time.',
          },
        },
        required: ['question'],
        additionalProperties: false,
      },
      output: output(),
      async execute(args, exec) {
        const question = stringArg(args, 'question');
        const answer = await callBridge('askUser', { question }, exec?.signal);
        return { text: typeof answer === 'string' ? answer : String(answer ?? '') };
      },
    });
  }
}
