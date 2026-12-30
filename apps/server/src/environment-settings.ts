import {
  ENV_SECRET_MASK,
  type EnvironmentSettings,
  type EnvironmentSettingsUpdate,
} from '@brook/contracts';
import { AppError, type ProductService } from '@brook/core';

function isSecretKey(key: string): boolean {
  return /(api[_-]?key|token|secret|password)/i.test(key);
}

export function maskEnvironment(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    out[key] = isSecretKey(key) && value.length > 0 ? ENV_SECRET_MASK : value;
  }
  return out;
}

function mergeEnvironment(
  current: Record<string, string>,
  incoming: Record<string, string>,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (value === ENV_SECRET_MASK && isSecretKey(key)) {
      if (!Object.prototype.hasOwnProperty.call(current, key)) {
        throw new AppError(
          'bad_request',
          `environment variable ${key} is masked; enter a value before saving`,
          undefined,
          400,
        );
      }
      next[key] = current[key]!;
    } else {
      next[key] = value;
    }
  }
  return next;
}

export async function buildEnvironment(service: ProductService): Promise<EnvironmentSettings> {
  const env = await service.getEnvironment();
  return { env: maskEnvironment(env) };
}

export async function updateEnvironment(
  service: ProductService,
  input: EnvironmentSettingsUpdate,
): Promise<EnvironmentSettings> {
  const current = await service.getEnvironment();
  const env = mergeEnvironment(current, input.env);
  const saved = await service.updateEnvironment(env);
  return { env: maskEnvironment(saved) };
}
