#!/usr/bin/env node
import { createInterface } from 'node:readline';

/**
 * Minimal stdio MCP server for Codex that exposes the Brook owner-question and
 * owner-notification tools. It forwards the calls to the Brook Worker Tool
 * API; the same per-attempt token and protocol headers used by the DSH worker
 * plugin apply.
 */

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const pending = new Map<string, AbortController>();

function send(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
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
    throw new Error('Brook question bridge is not configured for this attempt');
  }
  return { base, attemptId, token, protocol };
}

async function callBridge(
  tool: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<string> {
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
    throw new Error(`Brook question bridge returned a non-JSON response (HTTP ${response.status})`);
  }
  const payload = data as {
    ok?: boolean;
    result?: unknown;
    error?: { code?: string; message?: string };
  };
  if (!response.ok) {
    throw new Error(
      payload?.error?.message ?? `Brook question bridge HTTP ${response.status}`,
    );
  }
  if (!payload?.ok) {
    throw new Error(
      `Brook question tool failed (${payload?.error?.code ?? 'error'}): ${
        payload?.error?.message ?? 'unknown error'
      }`,
    );
  }
  if (typeof payload.result === 'string') return payload.result;
  if (payload.result === null || payload.result === undefined) return '';
  return JSON.stringify(payload.result);
}

async function askOwner(question: string, signal: AbortSignal): Promise<string> {
  return callBridge('askUser', { question }, signal);
}

function toolResult(text: string, isError = false): Record<string, unknown> {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

async function handle(message: JsonRpcMessage): Promise<void> {
  const { id, method, params = {} } = message;
  if (!method) return;
  if (method === 'notifications/initialized') return;
  if (method === 'notifications/cancelled') {
    const requestId = params.requestId;
    if (requestId !== undefined) pending.get(String(requestId))?.abort();
    return;
  }

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion:
          typeof params.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'brook-questions', version: '0.5.0' },
      },
    });
    return;
  }

  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    const coordinatorEnabled = process.env.BROOK_COORDINATOR === '1';
    const askEnabled = (process.env.BROOK_ASK_USER_LEVEL ?? 'off') !== 'off';
    const tools: Array<Record<string, unknown>> = [];
    if (!coordinatorEnabled) {
      tools.push({
        name: 'workflow_notify_owner',
        description:
          'Tell the project owner that they need to do something outside the workflow (for example review and merge a pull request). Non-blocking: it records the request and returns immediately, never waits for an answer and does not consume the owner-question budget. Reuse the same "id" when reporting the same request again so it stays idempotent.',
        inputSchema: {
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
      });
    }
    if (askEnabled) {
      tools.push({
        name: 'workflow_ask_user',
        description:
          'Ask the project owner one question and wait for the answer. Use only when required information is missing and cannot be inferred from the declared inputs or current artifacts. The call pauses until the owner answers or the attempt is closed.',
        inputSchema: {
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
      });
    }
    if (coordinatorEnabled) {
      tools.push({
        name: 'workflow_coordinator_decide',
        description:
          'Submit the coordinator decision for the current failed workflow agent or gate consultation. Call exactly once with action "retry" and a target_agent_id, action "noop" to leave the decision to the owner, or action "proceed" to let a completed node pass. The reason is required and is recorded with the decision.',
        inputSchema: {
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
                'Agent id to retry when action is "retry". Omit when action is "noop".',
            },
            reason: {
              type: 'string',
              description: 'Why this is the right recovery decision.',
            },
          },
          required: ['action', 'reason'],
          additionalProperties: false,
        },
      });
    }
    send({
      jsonrpc: '2.0',
      id,
      result: { tools },
    });
    return;
  }

  if (method === 'tools/call') {
    const name = params.name;
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    const coordinatorEnabled = process.env.BROOK_COORDINATOR === '1';
    const askEnabled = (process.env.BROOK_ASK_USER_LEVEL ?? 'off') !== 'off';
    if (name === 'workflow_coordinator_decide' && coordinatorEnabled) {
      const action = args.action;
      const reason = args.reason;
      if (action !== 'retry' && action !== 'noop' && action !== 'proceed') {
        send({
          jsonrpc: '2.0',
          id,
          result: toolResult('"action" must be "retry", "noop" or "proceed"', true),
        });
        return;
      }
      if (typeof reason !== 'string' || reason.trim().length === 0) {
        send({
          jsonrpc: '2.0',
          id,
          result: toolResult('"reason" must be a non-empty string', true),
        });
        return;
      }
      const target =
        typeof args.target_agent_id === 'string' && args.target_agent_id.trim().length > 0
          ? args.target_agent_id.trim()
          : null;
      if (action === 'retry' && !target) {
        send({
          jsonrpc: '2.0',
          id,
          result: toolResult('"target_agent_id" is required when action is "retry"', true),
        });
        return;
      }
      if (action === 'proceed') {
        try {
          const result = await callBridge(
            'coordinatorDecide',
            { action, reason: reason.trim() },
            new AbortController().signal,
          );
          send({ jsonrpc: '2.0', id, result: toolResult(result || 'recorded') });
        } catch (error) {
          send({
            jsonrpc: '2.0',
            id,
            result: toolResult(String((error as Error).message ?? error), true),
          });
        }
        return;
      }
      try {
        const result = await callBridge(
          'coordinatorDecide',
          { action, target_agent_id: target, reason: reason.trim() },
          new AbortController().signal,
        );
        send({ jsonrpc: '2.0', id, result: toolResult(result || 'recorded') });
      } catch (error) {
        send({
          jsonrpc: '2.0',
          id,
          result: toolResult(String((error as Error).message ?? error), true),
        });
      }
      return;
    }
    if (name === 'workflow_notify_owner' && !coordinatorEnabled) {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const message = typeof args.message === 'string' ? args.message.trim() : '';
      if (!title || !message) {
        send({
          jsonrpc: '2.0',
          id,
          result: toolResult('"title" and "message" must be non-empty strings', true),
        });
        return;
      }
      const payload: Record<string, unknown> = { title, message };
      if (typeof args.id === 'string' && args.id.trim().length > 0) payload.id = args.id.trim();
      if (typeof args.url === 'string' && args.url.trim().length > 0) payload.url = args.url.trim();
      try {
        const result = await callBridge('notifyOwner', payload, new AbortController().signal);
        send({ jsonrpc: '2.0', id, result: toolResult(result || 'recorded') });
      } catch (error) {
        send({
          jsonrpc: '2.0',
          id,
          result: toolResult(String((error as Error).message ?? error), true),
        });
      }
      return;
    }
    if (name !== 'workflow_ask_user' || !askEnabled) {
      send({ jsonrpc: '2.0', id, result: toolResult(`unknown tool: ${String(name)}`, true) });
      return;
    }
    const question = args.question;
    if (typeof question !== 'string' || question.trim().length === 0) {
      send({
        jsonrpc: '2.0',
        id,
        result: toolResult('"question" must be a non-empty string', true),
      });
      return;
    }
    const key = String(id);
    const controller = new AbortController();
    if (id !== undefined && id !== null) pending.set(key, controller);
    try {
      const answer = await askOwner(question.trim(), controller.signal);
      if (!controller.signal.aborted) {
        send({ jsonrpc: '2.0', id, result: toolResult(answer) });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        send({
          jsonrpc: '2.0',
          id,
          result: toolResult(String((error as Error).message ?? error), true),
        });
      }
    } finally {
      if (id !== undefined && id !== null) pending.delete(key);
    }
    return;
  }

  if (method === 'shutdown') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'exit') {
    process.exit(0);
  }

  if (id !== undefined && id !== null) {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `method not found: ${method}` },
    });
  }
}

const readline = createInterface({ input: process.stdin });
readline.on('line', (line) => {
  if (!line.trim()) return;
  let message: JsonRpcMessage;
  try {
    message = JSON.parse(line) as JsonRpcMessage;
  } catch {
    return;
  }
  void handle(message).catch((error) => {
    process.stderr.write(`[brook-questions] ${String((error as Error).message ?? error)}\n`);
  });
});

function abortAll(): void {
  for (const controller of pending.values()) controller.abort();
  pending.clear();
}

readline.on('close', () => {
  abortAll();
  process.exit(0);
});
process.on('SIGTERM', () => {
  abortAll();
  process.exit(0);
});
process.on('SIGINT', () => {
  abortAll();
  process.exit(0);
});
