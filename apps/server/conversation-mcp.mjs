#!/usr/bin/env node
import { createInterface } from 'node:readline';

/**
 * Minimal stdio MCP bridge for the Brook conversation agent. It contains no
 * Brook domain logic: tools/list and tools/call are forwarded to the local
 * conversation API using the turn-scoped token in its environment.
 */

const pending = new Map();

function bridgeConfig() {
  const base = process.env.BROOK_TOOL_API_BASE?.trim();
  const conversationId = process.env.BROOK_CONVERSATION_ID?.trim();
  const turnId = process.env.BROOK_TURN_ID?.trim();
  const token = process.env.BROOK_CONVERSATION_TOKEN?.trim();
  const protocol = process.env.BROOK_PROTOCOL_VERSION?.trim() || '1';
  if (!base || !conversationId || !turnId || !token) {
    throw new Error('Brook conversation tool bridge is not configured for this turn');
  }
  return { base: base.replace(/\/$/, ''), conversationId, turnId, token, protocol };
}

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function toolResult(text, isError = false) {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

async function listTools(signal) {
  const config = bridgeConfig();
  const url = `${config.base}/internal/conversations/${encodeURIComponent(config.conversationId)}/tools`;
  const response = await fetch(url, {
    method: 'GET',
    signal,
    headers: {
      authorization: `Bearer ${config.token}`,
      'x-agent-protocol-version': config.protocol,
    },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) {
    throw new Error(
      payload?.error?.message || `Brook conversation tool list failed (HTTP ${response.status})`,
    );
  }
  return payload.tools;
}

async function callTool(name, args, signal) {
  const config = bridgeConfig();
  const url = `${config.base}/internal/conversations/${encodeURIComponent(config.conversationId)}/tool`;
  const response = await fetch(url, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.token}`,
      'x-agent-protocol-version': config.protocol,
    },
    body: JSON.stringify({ turnId: config.turnId, tool: name, args }),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // Handled by the generic error below.
  }
  if (!response.ok || !payload?.ok) {
    const error = new Error(
      payload?.error?.message || `Brook conversation tool failed (HTTP ${response.status})`,
    );
    error.code = payload?.error?.code;
    error.details = payload?.error?.details;
    throw error;
  }
  return payload.result;
}

async function handle(message) {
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
        serverInfo: { name: 'brook-conversation-tools', version: '0.8.0' },
      },
    });
    return;
  }
  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    const controller = new AbortController();
    const key = String(id);
    if (id !== undefined && id !== null) pending.set(key, controller);
    try {
      const tools = await listTools(controller.signal);
      if (!controller.signal.aborted) {
        send({ jsonrpc: '2.0', id, result: { tools } });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        send({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: String(error?.message ?? error) },
        });
      }
    } finally {
      if (id !== undefined && id !== null) pending.delete(key);
    }
    return;
  }
  if (method === 'tools/call') {
    const name = params.name;
    const args = params.arguments ?? {};
    const controller = new AbortController();
    const key = String(id);
    if (id !== undefined && id !== null) pending.set(key, controller);
    try {
      const result = await callTool(String(name), args, controller.signal);
      if (!controller.signal.aborted) {
        const text = typeof result === 'string' ? result : JSON.stringify(result ?? null, null, 2);
        send({ jsonrpc: '2.0', id, result: toolResult(text) });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const payload = {
          error: {
            code: error?.code ?? 'tool_error',
            message: error?.message ?? String(error),
            ...(error?.details ? { details: error.details } : {}),
          },
        };
        send({
          jsonrpc: '2.0',
          id,
          result: toolResult(JSON.stringify(payload), true),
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
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  void handle(message).catch((error) => {
    process.stderr.write(`[brook-conversation-tools] ${String(error?.message ?? error)}\n`);
  });
});

readline.on('close', () => {
  for (const controller of pending.values()) controller.abort();
  pending.clear();
  process.exit(0);
});
process.on('SIGTERM', () => {
  for (const controller of pending.values()) controller.abort();
  pending.clear();
  process.exit(0);
});
process.on('SIGINT', () => {
  for (const controller of pending.values()) controller.abort();
  pending.clear();
  process.exit(0);
});
