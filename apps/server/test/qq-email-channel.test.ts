import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { OutboundNotification } from '@brook/core';
import {
  QQ_EMAIL_DEFAULTS,
  buildQqEmailBody,
  createQqEmailProvider,
  type CreateMailTransport,
} from '../src/notification-channels/qq-email.js';

const VALID_CONFIG = {
  host: 'smtp.qq.com',
  port: 465,
  secure: true,
  user: 'owner@qq.com',
  from: 'owner@qq.com',
  to: 'owner@qq.com',
};
const VALID_CREDENTIALS = { authCode: 'SENTINEL_AUTH_CODE' };

function notification(overrides: Partial<OutboundNotification> = {}): OutboundNotification {
  return {
    deliveryKey: 'prj1:intake:question:q1:owner-qq-email',
    itemId: 'prj1:intake:question:q1',
    kind: 'agent_question',
    projectName: 'Payments PRD',
    agentTitle: 'Intake',
    round: 1,
    summary: '问题：Need the budget?',
    details: [],
    link: 'https://brook.example.com/projects/prj1/agents/intake',
    createdAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

interface CapturedTransport {
  options: Record<string, unknown>;
  messages: Array<{ from: string; to: string; subject: string; text: string }>;
  closed: number;
}

function stubTransport(handler?: (message: { subject: string }) => void): {
  createTransport: CreateMailTransport;
  captured: CapturedTransport;
} {
  const captured: CapturedTransport = { options: {}, messages: [], closed: 0 };
  const createTransport: CreateMailTransport = (options) => {
    captured.options = options;
    return {
      async sendMail(message) {
        captured.messages.push(message);
        handler?.(message);
        return { messageId: '<stub-1@qq.com>' };
      },
      close() {
        captured.closed += 1;
      },
    };
  };
  return { createTransport, captured };
}

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('qq-email provider configuration', () => {
  it('AC-22: rejects port/encryption mismatches and missing fields', () => {
    const provider = createQqEmailProvider();
    expect(provider.validateConfig({ config: VALID_CONFIG, credentials: VALID_CREDENTIALS })).toEqual(
      [],
    );
    expect(
      provider.validateConfig({
        config: { ...VALID_CONFIG, port: 465, secure: false },
        credentials: VALID_CREDENTIALS,
      }),
    ).toContain('端口 465 需要 secure=true（Implicit TLS）');
    expect(
      provider.validateConfig({
        config: { ...VALID_CONFIG, port: 587, secure: true },
        credentials: VALID_CREDENTIALS,
      }),
    ).toContain('端口 587 需要 secure=false（STARTTLS）');
    const missing = provider.validateConfig({
      config: { ...VALID_CONFIG, user: '' },
      credentials: {},
    });
    expect(missing.length).toBeGreaterThan(0);
    expect(missing.join('；')).toMatch(/授权码|邮箱/);
    expect(
      provider.validateConfig({
        config: { ...VALID_CONFIG, to: 'a@qq.com,b@qq.com' },
        credentials: VALID_CREDENTIALS,
      }).join('；'),
    ).toContain('to');
    expect(QQ_EMAIL_DEFAULTS.host).toBe('smtp.qq.com');
    expect(QQ_EMAIL_DEFAULTS.port).toBe(465);
  });
});

describe('qq-email provider sending (stub transport)', () => {
  it('AC-21: test() sends a test email with the configured SMTP options', async () => {
    const { createTransport, captured } = stubTransport();
    const provider = createQqEmailProvider({ createTransport });
    const channel = provider.createChannel({
      channelId: 'owner-qq-email',
      config: VALID_CONFIG,
      credentials: VALID_CREDENTIALS,
      timeoutMs: 5000,
    });
    expect(channel.capabilities.supportsUpdate).toBe(false);
    expect(channel.capabilities.supportsActions).toBe(false);
    const result = await channel.test();
    expect(result.ok).toBe(true);
    expect(result.externalId).toBe('<stub-1@qq.com>');
    expect(captured.options).toMatchObject({
      host: 'smtp.qq.com',
      port: 465,
      secure: true,
      auth: { user: 'owner@qq.com', pass: 'SENTINEL_AUTH_CODE' },
    });
    expect(captured.messages).toHaveLength(1);
    expect(captured.messages[0]!.from).toBe('owner@qq.com');
    expect(captured.messages[0]!.to).toBe('owner@qq.com');
    expect(captured.messages[0]!.subject).toBe('[Brook] 测试通知');
    expect(captured.messages[0]!.text).toContain('这是一封来自 Brook 设置页的测试通知');
    expect(captured.closed).toBe(1);
  });

  it('AC-33: send() renders only whitelisted fields and never leaks secrets', async () => {
    const { createTransport, captured } = stubTransport();
    const provider = createQqEmailProvider({ createTransport });
    const channel = provider.createChannel({
      channelId: 'owner-qq-email',
      config: VALID_CONFIG,
      credentials: VALID_CREDENTIALS,
      timeoutMs: 5000,
    });
    const result = await channel.send(notification());
    expect(result.ok).toBe(true);
    const message = captured.messages[0]!;
    expect(message.subject).toBe('[Brook] Payments PRD · 需要回答 · Intake');
    expect(message.subject.length).toBeLessThanOrEqual(200);
    expect(message.text).toContain('问题：Need the budget?');
    expect(message.text).toContain('项目：Payments PRD');
    expect(message.text).toContain('节点：Intake');
    expect(message.text).toContain('轮次：1');
    expect(message.text).toContain('处理：https://brook.example.com/projects/prj1/agents/intake');
    expect(message.text).toContain('直接回复本邮件不会被处理');
    expect(message.text).not.toContain('SENTINEL_AUTH_CODE');
    expect(message.text).not.toContain('SENTINEL_ENV_VALUE');
    expect(message.text).not.toContain('SENTINEL_RECORD_TEXT');

    // Without a publicBaseUrl there is no link, but the email is still sent.
    const noLink = buildQqEmailBody(notification({ link: undefined }));
    expect(noLink).toContain('未配置 publicBaseUrl');
    expect(noLink).not.toContain('https://brook.example.com');
  });

  it('renders the richer text facts of a notification as plain-text lines', () => {
    const body = buildQqEmailBody(
      notification({
        kind: 'gate_blocked',
        summary: '节点在 coordinator gate 阻塞（原因：max_returns_reached），等待你的决定。',
        details: [
          { label: '阻塞原因', value: '达到最大退回次数（max_returns_reached）' },
          {
            label: '处理方式',
            value:
              'gate 已停下等你决定：在 Brook 里打开该节点，接受放行 / 再给一次退回机会 / 停止节点。',
          },
        ],
      }),
    );
    const lines = body.split('\n');
    expect(lines[0]).toContain('coordinator gate 阻塞');
    expect(body).toContain('阻塞原因：达到最大退回次数（max_returns_reached）');
    expect(body).toContain('处理方式：gate 已停下等你决定');
    expect(body.indexOf('阻塞原因：')).toBeLessThan(body.indexOf('项目：Payments PRD'));
    expect(body).toContain('类型：等待你决定');
    expect(body).toContain('直接回复本邮件不会被处理');
  });

  it('AC-23: authentication failures map to fatal_config with the auth-code hint', async () => {
    const { createTransport } = stubTransport((message) => {
      if (message.subject.startsWith('[Brook]')) {
        throw Object.assign(new Error('Invalid login: 535 Authentication failed'), {
          code: 'EAUTH',
          responseCode: 535,
          response: '535 Authentication failed',
        });
      }
    });
    const provider = createQqEmailProvider({ createTransport });
    const channel = provider.createChannel({
      channelId: 'owner-qq-email',
      config: VALID_CONFIG,
      credentials: VALID_CREDENTIALS,
      timeoutMs: 5000,
    });
    const result = await channel.send(notification());
    expect(result.ok).toBe(false);
    expect(result.errorClass).toBe('fatal_config');
    expect(result.error).toContain('检查授权码（不是 QQ 密码）');
    expect(result.error).not.toContain('SENTINEL_AUTH_CODE');
  });

  it('AC-24: timeouts and dropped connections map to unknown', async () => {
    const timeoutProvider = createQqEmailProvider({
      createTransport: () => ({
        async sendMail() {
          throw Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' });
        },
      }),
    });
    const timedOut = await timeoutProvider
      .createChannel({
        channelId: 'owner-qq-email',
        config: VALID_CONFIG,
        credentials: VALID_CREDENTIALS,
        timeoutMs: 5000,
      })
      .send(notification());
    expect(timedOut.ok).toBe(false);
    expect(timedOut.errorClass).toBe('unknown');

    const reset = await createQqEmailProvider({
      createTransport: () => ({
        async sendMail() {
          throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        },
      }),
    })
      .createChannel({
        channelId: 'owner-qq-email',
        config: VALID_CONFIG,
        credentials: VALID_CREDENTIALS,
        timeoutMs: 5000,
      })
      .send(notification());
    expect(reset.errorClass).toBe('unknown');
  });

  it('maps connection refused to retryable and 550 to fatal_recipient', async () => {
    const refused = await createQqEmailProvider({
      createTransport: () => ({
        async sendMail() {
          throw Object.assign(new Error('connect ECONNREFUSED'), {
            code: 'ECONNECTION',
            errno: 'ECONNREFUSED',
          });
        },
      }),
    })
      .createChannel({
        channelId: 'c',
        config: VALID_CONFIG,
        credentials: VALID_CREDENTIALS,
        timeoutMs: 5000,
      })
      .send(notification());
    expect(refused.errorClass).toBe('retryable');

    const recipient = await createQqEmailProvider({
      createTransport: () => ({
        async sendMail() {
          throw Object.assign(new Error('550 mailbox unavailable'), {
            code: 'EENVELOPE',
            responseCode: 550,
          });
        },
      }),
    })
      .createChannel({
        channelId: 'c',
        config: VALID_CONFIG,
        credentials: VALID_CREDENTIALS,
        timeoutMs: 5000,
      })
      .send(notification());
    expect(recipient.errorClass).toBe('fatal_recipient');
  });
});

describe('qq-email provider over a local stub SMTP server', () => {
  async function startStubSmtp(): Promise<{
    port: number;
    received: string[];
    authValues: string[];
  }> {
    const received: string[] = [];
    const authValues: string[] = [];
    const server = createServer((socket: Socket) => {
      socket.setEncoding('utf8');
      socket.write('220 localhost ESMTP BrookStub\r\n');
      let buffer = '';
      let inData = false;
      let awaitingAuth: 'user' | 'pass' | null = null;
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        let index: number;
        while ((index = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          if (inData) {
            if (line === '.') {
              inData = false;
              received.push('.');
              socket.write('250 OK: queued as stub-1\r\n');
            } else {
              received.push(line);
            }
            continue;
          }
          const upper = line.toUpperCase();
          if (awaitingAuth) {
            authValues.push(line);
            if (awaitingAuth === 'user') {
              awaitingAuth = 'pass';
              socket.write('334 UGFzc3dvcmQ6\r\n');
            } else {
              awaitingAuth = null;
              socket.write('235 2.7.0 Authentication successful\r\n');
            }
            continue;
          }
          if (upper.startsWith('EHLO')) {
            socket.write('250-localhost\r\n250-AUTH LOGIN PLAIN\r\n250 OK\r\n');
          } else if (upper.startsWith('AUTH LOGIN')) {
            awaitingAuth = 'user';
            socket.write('334 VXNlcm5hbWU6\r\n');
          } else if (upper.startsWith('AUTH PLAIN')) {
            authValues.push(line.slice(10).trim());
            socket.write('235 2.7.0 Authentication successful\r\n');
          } else if (upper.startsWith('MAIL FROM') || upper.startsWith('RCPT TO')) {
            received.push(line);
            socket.write('250 OK\r\n');
          } else if (upper.startsWith('DATA')) {
            inData = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (upper.startsWith('QUIT')) {
            socket.write('221 Bye\r\n');
            socket.end();
          } else if (upper.startsWith('HELO')) {
            socket.write('250 localhost\r\n');
          } else {
            socket.write('250 OK\r\n');
          }
        }
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no address');
    return { port: address.port, received, authValues };
  }

  it('AC-18/AC-21: sends through real nodemailer using only channel credentials', async () => {
    const smtp = await startStubSmtp();
    const provider = createQqEmailProvider();
    const channel = provider.createChannel({
      channelId: 'owner-qq-email',
      config: {
        host: '127.0.0.1',
        port: smtp.port,
        secure: false,
        user: 'owner@qq.com',
        from: 'owner@qq.com',
        to: 'owner@qq.com',
      },
      credentials: { authCode: 'SENTINEL_AUTH_CODE' },
      timeoutMs: 5000,
    });
    const result = await channel.send(notification());
    expect(result.ok).toBe(true);
    expect(result.externalId).toBeTruthy();
    const decodedAuth = smtp.authValues
      .map((value) => Buffer.from(value, 'base64').toString('utf8'))
      .join(' ');
    expect(decodedAuth).toContain('SENTINEL_AUTH_CODE');
    expect(decodedAuth).not.toContain('SENTINEL_ENV_VALUE');
    const raw = smtp.received.join('\n');
    expect(raw).toContain('From: owner@qq.com');
    expect(raw).toContain('To: owner@qq.com');
    expect(raw).toContain('Message-ID:');
  });
});

describe('QQ email owner-action link rendering', () => {
  it('AC-5: renders the external action link and the new kind label as plain text', () => {
    const body = buildQqEmailBody(
      notification({
        kind: 'owner_action_required',
        itemId: 'prj1:mr-create:action:mr:owner/repo#11',
        deliveryKey: 'prj1:mr-create:action:mr:owner/repo#11:owner-qq-email',
        agentTitle: 'Create MR',
        summary: 'MR #11 已创建，等待你在 GitHub 上审查并合并。',
        details: [
          { label: '需要你处理', value: 'MR #11 等待你审查合并' },
          { label: '处理方式', value: '请打开下面的链接处理；也可以在 Brook 的 Inbox 中查看该请求。' },
        ],
        actionUrl: 'https://github.com/owner/repo/pull/11',
      }),
    );
    expect(body).toContain('MR #11 已创建，等待你在 GitHub 上审查并合并。');
    expect(body).toContain('需要你处理：MR #11 等待你审查合并');
    expect(body).toContain('处理链接：https://github.com/owner/repo/pull/11');
    expect(body).toContain('处理：https://brook.example.com/projects/prj1/agents/intake');
    expect(body).toContain('类型：需要你处理');
    expect(body).not.toContain('<a href');
    expect(body).not.toContain('未配置 publicBaseUrl');

    // With only an external link and no Brook deep link, the body still has it.
    const actionOnly = buildQqEmailBody(
      notification({ link: undefined, actionUrl: 'https://github.com/owner/repo/pull/11' }),
    );
    expect(actionOnly).toContain('处理链接：https://github.com/owner/repo/pull/11');
    expect(actionOnly).not.toContain('未配置 publicBaseUrl');
  });
});
