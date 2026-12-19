#!/usr/bin/env node
import { createInterface } from 'node:readline';

/**
 * Minimal stdio MCP server for Codex that exposes the Brook owner-question
 * tool. It forwards the blocking call to the Brook Worker Tool API; the same
 * per-attempt token and protocol headers used by the DSH worker plugin apply.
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

async function askOwner(question: string, signal: AbortSignal): Promise<string> {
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
    body: JSON.stringify({ tool: 'askUser', args: { question } }),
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
  return String(payload.result ?? '');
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
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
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
          },
        ],
      },
    });
    return;
  }

  if (method === 'tools/call') {
    const name = params.name;
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    if (name !== 'workflow_ask_user') {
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
