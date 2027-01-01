import {
  notificationSettingsUpdateSchema,
  type NotificationSettingsView,
  type NotificationTestResult,
} from '@brook/contracts';
import { AppError, type ProductService } from '@brook/core';

export const NOTIFICATION_DELIVERIES_DEFAULT_LIMIT = 50;
export const NOTIFICATION_DELIVERIES_MAX_LIMIT = 200;

export function buildNotificationSettings(service: ProductService): NotificationSettingsView {
  return service.getNotificationSettings();
}

export async function updateNotificationSettings(
  service: ProductService,
  body: unknown,
): Promise<NotificationSettingsView> {
  const input = notificationSettingsUpdateSchema.parse(body ?? {});
  return service.updateNotificationSettings(input);
}

export function parseNotificationDeliveriesLimit(query: unknown): number {
  const raw = (query ?? {}) as Record<string, unknown>;
  const value = raw.limit;
  if (value === undefined || value === '') return NOTIFICATION_DELIVERIES_DEFAULT_LIMIT;
  const text = Array.isArray(value) ? value[0] : value;
  const parsed =
    typeof text === 'number' ? text : typeof text === 'string' ? Number(text) : Number.NaN;
  if (
    !Number.isInteger(parsed) ||
    parsed < 1 ||
    parsed > NOTIFICATION_DELIVERIES_MAX_LIMIT
  ) {
    throw new AppError(
      'bad_request',
      `limit must be an integer between 1 and ${NOTIFICATION_DELIVERIES_MAX_LIMIT}`,
      undefined,
      400,
    );
  }
  return parsed;
}

export async function sendNotificationChannelTest(
  service: ProductService,
  channelId: string,
): Promise<NotificationTestResult> {
  return service.sendNotificationTest(channelId);
}
