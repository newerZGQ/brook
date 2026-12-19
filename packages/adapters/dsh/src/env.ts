import { pickEnvironment } from '@brook/agent-adapter-kit';
import type { DshAgentRuntimeOptions } from './config.js';

const DSH_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'DEEPSEEK_API_KEY',
  'DEEPSEEK_BASE_URL',
  'DEEPSEEK_API_BASE',
] as const;

export function buildDshEnv(
  options: DshAgentRuntimeOptions,
  home: string,
  extra: Record<string, string>,
): NodeJS.ProcessEnv {
  return pickEnvironment(process.env, DSH_ENV_ALLOWLIST, {
    ...(options.env ?? {}),
    DSH_HOME: home,
    ...extra,
  });
}
