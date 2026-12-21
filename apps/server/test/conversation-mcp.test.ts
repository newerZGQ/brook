import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const mcpPath = fileURLToPath(new URL('../conversation-mcp.mjs', import.meta.url));

describe('conversation MCP bridge', () => {
  it('forwards tools/list and tools/call over the turn-scoped HTTP API', async () => {
    const seen: Array<{
      method?: string;
      url?: string;
      authorization?: string;
      protocol?: string;
      body?: unknown;
    }> = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += String(chunk);
      });
      req.on('end', () => {
        let body: unknown;
        try {
          body = raw ? JSON.parse(raw) : undefined;
        } catch {
          body = raw;
        }
        seen.push({
          method: req.method,
          url: req.url,
          authorization: req.headers.authorization,
          protocol: String(req.headers['x-agent-protocol-version'] ?? ''),
          body,
        });
        res.setHeader('content-type', 'application/json');
        if (req.method === 'GET') {
          res.end(
            JSON.stringify({
              ok: true,
              tools: [
                {
                  name: 'brook_get',
                  description: 'Read one resource.',
                  inputSchema: { type: 'object', properties: {} },
                },
              ],
            }),
          );
          return;
        }
        res.end(JSON.stringify({ ok: true, result: { echoed: body } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing server port');

    const child = spawn(process.execPath, [mcpPath], {
      env: {
        ...process.env,
        BROOK_TOOL_API_BASE: `http://127.0.0.1:${address.port}`,
        BROOK_CONVERSATION_ID: 'conv-mcp-test',
        BROOK_TURN_ID: 'turn-mcp-test',
        BROOK_CONVERSATION_TOKEN: 'mcp-test-token',
        BROOK_PROTOCOL_VERSION: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const messages: Array<Record<string, unknown>> = [];
    const stderr: string[] = [];
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      const message = JSON.parse(line) as Record<string, unknown>;
      messages.push(message);
    });
    child.stderr.on('data', (chunk) => stderr.push(String(chunk)));

    const send = (message: Record<string, unknown>) => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    const waitForId = async (id: number) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const found = messages.find((message) => message.id === id && !('method' in message));
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`timed out waiting for response ${id}; stderr=${stderr.join('')}`);
    };

    try {
      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } },
      });
      const init = await waitForId(1);
      expect((init.result as { serverInfo: { name: string } }).serverInfo.name).toBe(
        'brook-conversation-tools',
      );

      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const list = await waitForId(2);
      expect((list.result as { tools: Array<{ name: string }> }).tools[0].name).toBe('brook_get');

      send({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'brook_get', arguments: { kind: 'skills', id: 'demo' } },
      });
      const call = await waitForId(3);
      const text = (
        call.result as { content: Array<{ type: string; text: string }> }
      ).content[0].text;
      expect(JSON.parse(text)).toEqual({
        echoed: { turnId: 'turn-mcp-test', tool: 'brook_get', args: { kind: 'skills', id: 'demo' } },
      });

      const listRequest = seen.find((request) => request.method === 'GET');
      expect(listRequest?.url).toBe('/internal/conversations/conv-mcp-test/tools');
      expect(listRequest?.authorization).toBe('Bearer mcp-test-token');
      expect(listRequest?.protocol).toBe('1');
      const callRequest = seen.find((request) => request.method === 'POST');
      expect(callRequest?.url).toBe('/internal/conversations/conv-mcp-test/tool');
      expect(callRequest?.body).toMatchObject({
        turnId: 'turn-mcp-test',
        tool: 'brook_get',
        args: { kind: 'skills', id: 'demo' },
      });

      send({ jsonrpc: '2.0', id: 4, method: 'shutdown' });
      await waitForId(4);
    } finally {
      lines.close();
      child.kill();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
