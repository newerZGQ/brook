/**
 * Build a child-process environment from an allowlist plus adapter/deployment
 * overrides. Adapters own their allowlists; this helper keeps the mechanics
 * consistent and prevents credential leakage by default.
 */
export function pickEnvironment(
  source: NodeJS.ProcessEnv,
  allow: readonly string[],
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of allow) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  Object.assign(env, extra);
  return env;
}
