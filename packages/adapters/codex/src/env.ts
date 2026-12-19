import { pickEnvironment } from '@brook/agent-adapter-kit';
import type { CodexAgentRuntimeOptions } from './config.js';

const CODEX_ENV_ALLOWLIST = [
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
  'CODEX_HOME',
  'CODEX_API_KEY',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_ORG_ID',
  'OPENAI_PROJECT_ID',
] as const;

export function buildCodexEnv(
  options: CodexAgentRuntimeOptions,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  return pickEnvironment(process.env, CODEX_ENV_ALLOWLIST, {
    ...(options.env ?? {}),
    ...extra,
  });
}
