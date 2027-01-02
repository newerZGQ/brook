import { z } from 'zod';
import nodemailer from 'nodemailer';
import {
  kindLabel,
  truncateText,
  type NotificationChannel,
  type NotificationChannelProvider,
  type OutboundNotification,
  type SendResult,
} from '@brook/core';

export const QQ_EMAIL_DEFAULTS = {
  host: 'smtp.qq.com',
  port: 465,
  secure: true,
  maxBodyChars: 1000,
  subjectMaxChars: 200,
} as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AUTH_HINT =
  '检查授权码（不是 QQ 密码）、确认 QQ 邮箱已开启 SMTP 服务、端口与加密方式匹配';

export const qqEmailConfigSchema = z.object({
  host: z.string().trim().min(1, '缺少 SMTP host').default(QQ_EMAIL_DEFAULTS.host),
  port: z.number().int().min(1).max(65535).default(QQ_EMAIL_DEFAULTS.port),
  secure: z.boolean().default(QQ_EMAIL_DEFAULTS.secure),
  user: z.string().trim().min(3, '缺少 QQ 邮箱地址'),
  from: z.string().trim().min(1).optional(),
  to: z.string().trim().min(1).optional(),
});

export const qqEmailCredentialsSchema = z.object({
  authCode: z
    .string()
    .trim()
    .min(1, '缺少授权码：请在 QQ 邮箱设置中生成 16 位授权码（不是 QQ 登录密码）'),
});

type QqEmailConfig = z.infer<typeof qqEmailConfigSchema>;
type QqEmailCredentials = z.infer<typeof qqEmailCredentialsSchema>;

interface MailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
}

interface MailTransport {
  sendMail(message: MailMessage): Promise<{ messageId?: string } | undefined>;
  close?(): void;
}

export type CreateMailTransport = (options: {
  host: string;
  port: number;
  secure: boolean;
  auth: { user: string; pass: string };
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
}) => MailTransport;

const defaultCreateTransport: CreateMailTransport = (options) => {
  const transporter = nodemailer.createTransport(options);
  return {
    async sendMail(message: MailMessage) {
      const info = (await transporter.sendMail(message)) as { messageId?: string } | undefined;
      return info && info.messageId ? { messageId: info.messageId } : {};
    },
    close() {
      try {
        transporter.close();
      } catch {
        // Already closed.
      }
    },
  };
};

export interface QqEmailProviderOptions {
  /** Injected in tests; production uses `nodemailer.createTransport`. */
  createTransport?: CreateMailTransport;
}

function parseConfig(config: unknown): QqEmailConfig | undefined {
  const parsed = qqEmailConfigSchema.safeParse(config ?? {});
  return parsed.success ? parsed.data : undefined;
}

function parseCredentials(credentials: unknown): QqEmailCredentials | undefined {
  const parsed = qqEmailCredentialsSchema.safeParse(credentials ?? {});
  return parsed.success ? parsed.data : undefined;
}

/** Pure local validation (no network). */
function validateQqEmailConfig(input: { config: unknown; credentials: unknown }): string[] {
  const problemSet = new Set<string>();
  const configParsed = qqEmailConfigSchema.safeParse(input.config ?? {});
  if (!configParsed.success) {
    for (const issue of configParsed.error.issues) problemSet.add(issue.message);
  }
  const credentialsParsed = qqEmailCredentialsSchema.safeParse(input.credentials ?? {});
  if (!credentialsParsed.success) {
    for (const issue of credentialsParsed.error.issues) problemSet.add(issue.message);
  }
  const config = configParsed.success ? configParsed.data : undefined;
  if (config) {
    if (config.port === 465 && config.secure !== true) {
      problemSet.add('端口 465 需要 secure=true（Implicit TLS）');
    }
    if (config.port === 587 && config.secure !== false) {
      problemSet.add('端口 587 需要 secure=false（STARTTLS）');
    }
    if (!config.host.trim()) problemSet.add('缺少 SMTP host');
    const addresses: Array<[string, string | undefined]> = [
      ['user', config.user],
      ['from', config.from],
      ['to', config.to],
    ];
    for (const [key, value] of addresses) {
      if (value === undefined || value === '') continue;
      if (value.includes(',')) {
        problemSet.add(
          key === 'to'
            ? '`to` 只支持单个邮箱地址（多收件人暂不支持）'
            : `\`${key}\` 必须是单个邮箱地址（不支持多个地址）`,
        );
        continue;
      }
      if (!EMAIL_PATTERN.test(value)) {
        problemSet.add('`user` / `from` / `to` 必须是邮箱地址');
      }
    }
  }
  return [...problemSet];
}

function sanitize(value: string, secrets: string[]): string {
  let out = value;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('***');
  }
  return out;
}

/** Map a transport error to the classified `SendResult` the dispatcher expects. */
export function classifyQqEmailError(err: unknown, secrets: string[]): SendResult {
  const raw = err as {
    code?: unknown;
    responseCode?: unknown;
    response?: unknown;
    errno?: unknown;
    message?: unknown;
  };
  const code = typeof raw?.code === 'string' ? raw.code : undefined;
  const responseCode = typeof raw?.responseCode === 'number' ? raw.responseCode : undefined;
  const response = typeof raw?.response === 'string' ? raw.response : undefined;
  const errno = typeof raw?.errno === 'string' ? raw.errno : undefined;
  const rawMessage =
    typeof raw?.message === 'string' ? raw.message : err instanceof Error ? err.message : String(err);
  const message = sanitize(rawMessage, secrets);

  const describe = (): string => {
    const parts: string[] = [];
    if (code) parts.push(code);
    if (responseCode !== undefined) parts.push(String(responseCode));
    if (response) parts.push(response);
    if (message) parts.push(message);
    return sanitize(parts.join(' ').trim() || 'send failed', secrets);
  };

  if (code === 'EAUTH' || responseCode === 535) {
    return {
      ok: false,
      errorClass: 'fatal_config',
      error: `${describe()} —— ${AUTH_HINT}`,
    };
  }
  if (responseCode !== undefined && [550, 551, 553].includes(responseCode)) {
    return { ok: false, errorClass: 'fatal_recipient', error: describe() };
  }
  if (responseCode !== undefined && [421, 450, 451, 452].includes(responseCode)) {
    return { ok: false, errorClass: 'retryable', error: describe() };
  }
  if (responseCode !== undefined && responseCode >= 500 && responseCode <= 599) {
    return {
      ok: false,
      errorClass: 'fatal_config',
      error: `${describe()} —— ${AUTH_HINT}`,
    };
  }
  const connectCodes = new Set([
    'ECONNECTION',
    'ECONNREFUSED',
    'EDNS',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ETLS',
  ]);
  if ((code && connectCodes.has(code)) || (errno && connectCodes.has(errno))) {
    return { ok: false, errorClass: 'retryable', error: describe() };
  }
  if (code === 'ESOCKET') {
    if (/tls|ssl|handshake|wrong version|certificate/i.test(rawMessage)) {
      return { ok: false, errorClass: 'retryable', error: describe() };
    }
    return { ok: false, errorClass: 'unknown', error: describe() };
  }
  const unknownCodes = new Set(['ETIMEDOUT', 'ECONNRESET', 'ECONNABORTED', 'EPIPE']);
  if ((code && unknownCodes.has(code)) || (errno && unknownCodes.has(errno))) {
    return { ok: false, errorClass: 'unknown', error: describe() };
  }
  return { ok: false, errorClass: 'unknown', error: describe() };
}

function buildSubject(notification: OutboundNotification): string {
  const subject = `[Brook] ${notification.projectName} · ${kindLabel(notification.kind)} · ${notification.agentTitle}`;
  return truncateText(subject, QQ_EMAIL_DEFAULTS.subjectMaxChars);
}

/** Plain-text body; only whitelisted notification fields are rendered. */
export function buildQqEmailBody(notification: OutboundNotification): string {
  const lines: string[] = [];
  lines.push(notification.summary);
  lines.push('');
  for (const fact of notification.details ?? []) {
    lines.push(`${fact.label}：${fact.value}`);
  }
  if ((notification.details ?? []).length > 0) lines.push('');
  lines.push(`项目：${notification.projectName}`);
  lines.push(`节点：${notification.agentTitle}`);
  lines.push(`类型：${kindLabel(notification.kind)}`);
  lines.push(`轮次：${notification.round}`);
  if (notification.actionUrl) lines.push(`处理链接：${notification.actionUrl}`);
  if (notification.link) {
    lines.push(`处理：${notification.link}`);
  } else if (!notification.actionUrl) {
    lines.push('（未配置 publicBaseUrl，通知中不含深链；请打开 Brook 查看。）');
  }
  lines.push(`时间：${notification.createdAt}`);
  lines.push('');
  lines.push('这是单向通知，请到 Brook 中处理；直接回复本邮件不会被处理。');
  return lines.join('\n');
}

function buildTestBody(now: string): string {
  return [
    '这是一封来自 Brook 设置页的测试通知。',
    '',
    `时间：${now}`,
    '',
    '这是单向通知，请到 Brook 中处理；直接回复本邮件不会被处理。',
  ].join('\n');
}

function createQqEmailChannel(
  input: { channelId: string; config: unknown; credentials: unknown; timeoutMs: number },
  createTransport: CreateMailTransport,
): NotificationChannel {
  const parsedConfig = parseConfig(input.config);
  const parsedCredentials = parseCredentials(input.credentials);
  if (!parsedConfig || !parsedCredentials) {
    throw new Error('qq-email channel config is invalid');
  }
  const config = parsedConfig;
  const authCode = parsedCredentials.authCode;
  const from = config.from && config.from.length > 0 ? config.from : config.user;
  const to = config.to && config.to.length > 0 ? config.to : config.user;
  const timeoutMs = Math.max(1000, input.timeoutMs);
  const secrets = [authCode, config.user, from, to];
  const capabilities = {
    supportsUpdate: false,
    supportsActions: false,
    maxBodyChars: QQ_EMAIL_DEFAULTS.maxBodyChars,
  } as const;

  const sendThrough = async (message: MailMessage): Promise<SendResult> => {
    const transport = createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: { user: config.user, pass: authCode },
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
    });
    try {
      const info = await transport.sendMail(message);
      return {
        ok: true,
        ...(info?.messageId ? { externalId: String(info.messageId) } : {}),
      };
    } catch (err) {
      return classifyQqEmailError(err, secrets);
    } finally {
      try {
        transport.close?.();
      } catch {
        // ignore close errors
      }
    }
  };

  return {
    kind: 'qq-email',
    capabilities: { ...capabilities },
    validate: () => validateQqEmailConfig({ config, credentials: parsedCredentials }),
    async send(notification: OutboundNotification): Promise<SendResult> {
      return sendThrough({
        from,
        to,
        subject: buildSubject(notification),
        text: buildQqEmailBody(notification),
      });
    },
    async test(): Promise<SendResult> {
      return sendThrough({
        from,
        to,
        subject: '[Brook] 测试通知',
        text: buildTestBody(new Date().toISOString()),
      });
    },
  };
}

export function createQqEmailProvider(
  options: QqEmailProviderOptions = {},
): NotificationChannelProvider {
  const createTransport = options.createTransport ?? defaultCreateTransport;
  return {
    kind: 'qq-email',
    displayName: 'QQ 邮箱',
    capabilities: {
      supportsUpdate: false,
      supportsActions: false,
      maxBodyChars: QQ_EMAIL_DEFAULTS.maxBodyChars,
    },
    configSchema: qqEmailConfigSchema,
    credentialsSchema: qqEmailCredentialsSchema,
    secretFields: ['authCode'],
    configFields: [
      { key: 'host', label: 'SMTP host', type: 'text', placeholder: 'smtp.qq.com' },
      { key: 'port', label: '端口', type: 'number', placeholder: '465' },
      { key: 'secure', label: 'Implicit TLS（465 → 开）', type: 'boolean' },
      { key: 'user', label: 'QQ 邮箱地址', type: 'text', placeholder: 'owner@qq.com' },
      { key: 'from', label: '发件人（留空 = QQ 邮箱地址）', type: 'text' },
      { key: 'to', label: '收件人（留空 = QQ 邮箱地址）', type: 'text' },
    ],
    credentialFields: [
      {
        key: 'authCode',
        label: '授权码',
        type: 'password',
        secret: true,
        help: 'QQ 邮箱设置中生成的授权码，不是 QQ 登录密码',
      },
    ],
    validateConfig: validateQqEmailConfig,
    createChannel: (input) => createQqEmailChannel(input, createTransport),
  };
}

/** Production provider (register in `bootstrap.ts`). */
export const qqEmailProvider: NotificationChannelProvider = createQqEmailProvider();
