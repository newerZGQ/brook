import { z } from 'zod';
import type {
  NotificationChannelProvider,
  NotificationChannel,
  OutboundNotification,
  SendResult,
} from './spi.js';

export interface FakeProviderScript {
  /** Scripted send result; may be async and may inspect the call. */
  result?: (call: {
    notification: OutboundNotification;
    index: number;
    channelId: string;
  }) => SendResult | Promise<SendResult>;
  /** Scripted `test()` result. */
  testResult?: (call: { index: number; channelId: string }) => SendResult | Promise<SendResult>;
  /** Never settle (used to prove the watchdog / non-blocking path). */
  hang?: boolean;
  /** Delay before answering a send. */
  delayMs?: number;
}

export type FakeNotificationChannelProvider = NotificationChannelProvider & {
  /** Every notification that reached `send()`. */
  sent: OutboundNotification[];
  readonly testCalls: number;
};

const FAKE_CAPABILITIES = {
  supportsUpdate: false,
  supportsActions: false,
  maxBodyChars: 1000,
} as const;

/**
 * Test-only provider. `fake` is never registered by production bootstrap; a
 * config that names `kind: fake` is rejected as an unsupported channel kind.
 */
export function createFakeNotificationChannelProvider(
  options: FakeProviderScript = {},
): FakeNotificationChannelProvider {
  const sent: OutboundNotification[] = [];
  let sendCount = 0;
  let testCalls = 0;

  const makeChannel = (channelId: string): NotificationChannel => ({
    kind: 'fake',
    capabilities: { ...FAKE_CAPABILITIES },
    validate: () => [],
    async send(notification: OutboundNotification): Promise<SendResult> {
      if (options.hang) return new Promise<SendResult>(() => undefined);
      if (options.delayMs && options.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
      const index = sendCount;
      sendCount += 1;
      sent.push(notification);
      if (options.result) return options.result({ notification, index, channelId });
      return { ok: true, externalId: `fake-${index}` };
    },
    async test(): Promise<SendResult> {
      if (options.hang) return new Promise<SendResult>(() => undefined);
      const index = testCalls;
      testCalls += 1;
      if (options.testResult) return options.testResult({ index, channelId });
      return { ok: true, externalId: `fake-test-${index}` };
    },
  });

  const provider: NotificationChannelProvider = {
    kind: 'fake',
    displayName: 'Fake (test)',
    capabilities: { ...FAKE_CAPABILITIES },
    configSchema: z.object({}).passthrough(),
    credentialsSchema: z.object({}).passthrough(),
    secretFields: [],
    configFields: [],
    credentialFields: [],
    validateConfig: () => [],
    createChannel: (input) => makeChannel(input.channelId),
  };

  return {
    ...provider,
    sent,
    get testCalls() {
      return testCalls;
    },
  };
}
