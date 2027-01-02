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
      'List the declared inputs for the current attempt with path, kind, required flag, description, existence, and size. Directory inputs are read in place and are not enumerated.',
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
      'Read the text content of one declared input from the workspace. The path must be one of the declared inputs (or a file inside a declared input directory). Binary or undeclared paths fail.',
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
      'Read the current text content of one workspace file. Reads go directly to the project workspace; binary files fail.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Workspace-relative file path, for example artifacts/prd.md.',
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

  if (process.env.BROOK_COORDINATOR !== '1') {
    register(ctx, {
      name: 'workflow_write_artifact',
      description:
        'Write the full text content of a workspace file. Any workspace-relative file path is allowed except records/. Writes go directly to the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description:
              'Workspace-relative file path, for example artifacts/prd.md or repo/src/app.ts.',
          },
          content: {
            type: 'string',
            description: 'Complete Markdown or plain-text content for the file.',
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

    register(ctx, {
      name: 'workflow_notify_owner',
      description:
        'Tell the project owner that they need to do something outside the workflow (for example review and merge a pull request). Non-blocking: it records the request and returns immediately, never waits for an answer and does not consume the owner-question budget. Reuse the same "id" when reporting the same request again so it stays idempotent.',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description:
              'Optional stable idempotency key for this request, for example mr:owner/repo#11. Repeating the same id never duplicates the request or the notification.',
          },
          title: {
            type: 'string',
            description: 'Short single-line title of what the owner needs to do.',
          },
          message: {
            type: 'string',
            description:
              'Single-line message shown to the owner. Do not include tokens, credentials or full logs.',
          },
          url: {
            type: 'string',
            description:
              'Optional http/https link the owner should open to act (userinfo is not allowed).',
          },
        },
        required: ['title', 'message'],
        additionalProperties: false,
      },
      output: output(),
      async execute(args, exec) {
        const title = stringArg(args, 'title');
        const message = stringArg(args, 'message');
        const payload: Record<string, unknown> = { title, message };
        if (typeof args.id === 'string' && args.id.trim().length > 0) payload.id = args.id;
        if (typeof args.url === 'string' && args.url.trim().length > 0) payload.url = args.url;
        const result = await callBridge('notifyOwner', payload, exec?.signal);
        return { text: JSON.stringify(result) };
      },
    });
  }

  const askUserLevel = process.env.BROOK_ASK_USER_LEVEL?.trim() || 'off';
  if (askUserLevel !== 'off') {
    register(ctx, {
      name: 'workflow_ask_user',
      description:
        'Ask the project owner one question and wait for the answer. Use this only when required information is missing and cannot be inferred from the workspace context. The call pauses the attempt until the owner answers or the attempt is closed. Follow the task rules for the configured question budget.',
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

  if (process.env.BROOK_COORDINATOR === '1') {
    register(ctx, {
      name: 'workflow_coordinator_decide',
      description:
        'Submit the coordinator decision for the current failed workflow agent or gate consultation. Call exactly once with action "retry" and a target_agent_id, action "noop" to leave the decision to the owner, or action "proceed" to let a completed node pass. The reason is required and is recorded with the decision.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['retry', 'noop', 'proceed'],
            description:
              'Whether to retry one workflow agent, take no action, or let a completed node proceed.',
          },
          target_agent_id: {
            type: 'string',
            description:
              'Agent id to retry when action is "retry". Omit or set null when action is "noop".',
          },
          reason: {
            type: 'string',
            description: 'Why this is the right recovery decision.',
          },
        },
        required: ['action', 'reason'],
        additionalProperties: false,
      },
      output: output(),
      async execute(args, exec) {
        const action = stringArg(args, 'action');
        if (action !== 'retry' && action !== 'noop' && action !== 'proceed') {
          throw new Error('"action" must be "retry", "noop" or "proceed"');
        }
        const reason = stringArg(args, 'reason');
        const target =
          typeof args.target_agent_id === 'string' && args.target_agent_id.length > 0
            ? args.target_agent_id
            : action === 'retry'
              ? ''
              : null;
        if (action === 'retry' && !target) {
          throw new Error('"target_agent_id" is required when action is "retry"');
        }
        const result = await callBridge(
          'coordinatorDecide',
          action === 'proceed'
            ? { action, reason }
            : { action, target_agent_id: target, reason },
          exec?.signal,
        );
        return { text: JSON.stringify(result) };
      },
    });
  }
}
