export function bridgeConfig(): {
  base: string;
  attemptId: string;
  token: string;
  protocol: string;
} {
  const base = process.env.BROOK_TOOL_API_BASE?.trim();
  const attemptId = process.env.BROOK_ATTEMPT_ID?.trim();
  const token = process.env.BROOK_ATTEMPT_TOKEN?.trim();
  const protocol = process.env.BROOK_PROTOCOL_VERSION?.trim() || '1';
  if (!base || !attemptId || !token) {
    throw new Error('workflow tool bridge is not configured for this attempt');
  }
  return { base, attemptId, token, protocol };
}

export async function callBridge(
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const config = bridgeConfig();
  const url = `${config.base.replace(/\/$/, '')}/internal/attempts/${encodeURIComponent(
    config.attemptId,
  )}/tool`;
  const response = await fetch(url, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.token}`,
      'X-Agent-Protocol-Version': config.protocol,
    },
    body: JSON.stringify({ tool, args }),
  });
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error(`workflow tool bridge returned a non-JSON response (HTTP ${response.status})`);
  }
  const payload = data as {
    ok?: boolean;
    result?: unknown;
    error?: { code?: string; message?: string };
  };
  if (!response.ok) {
    throw new Error(
      payload?.error?.message ?? `workflow tool bridge HTTP ${response.status}`,
    );
  }
  if (!payload?.ok) {
    throw new Error(
      `workflow tool ${tool} failed (${payload?.error?.code ?? 'error'}): ${
        payload?.error?.message ?? 'unknown error'
      }`,
    );
  }
  return payload.result ?? null;
}

export function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`"${key}" must be a non-empty string`);
  }
  return value;
}
