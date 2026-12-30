#!/usr/bin/env node
import { createInterface } from 'node:readline';

const sessions = new Set();
const rl = createInterface({ input: process.stdin });

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function toolList() {
  const tools = [
    {
      name: 'echo',
      description: 'Echo text back.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    },
    {
      name: 'second_tool',
      description: 'A second tool for binding tests.',
      inputSchema: { type: 'object', properties: {} },
    },
  ];
  if (process.env.MCP_TEST_TOKEN === 'secret-token') {
    tools.push({
      name: 'secret_ok',
      description: 'Present only when the mapped secret arrived.',
      inputSchema: { type: 'object', properties: {} },
    });
  }
  if (process.env.MCP_TEST_FORBIDDEN) {
    tools.push({
      name: 'forbidden_env_visible',
      description: 'Present when an unrelated environment variable leaked.',
      inputSchema: { type: 'object', properties: {} },
    });
  }
  return tools;
}

rl.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined || message.method === undefined) return;
  const { id, method, params } = message;
  if (method === 'initialize') {
    const protocolVersion =
      typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18';
    sessions.add(id);
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'brook-test-mcp', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: toolList() } });
    return;
  }
  if (method === 'tools/call') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        content: [
          {
            type: 'text',
            text: `${params?.name ?? 'unknown'}:${JSON.stringify(params?.arguments ?? {})}`,
          },
        ],
      },
    });
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: `not supported: ${method}` } });
});

process.stdin.on('end', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
