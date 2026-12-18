export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

export interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  ifMatch?: number;
}

export async function api<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.ifMatch !== undefined) headers['If-Match'] = String(options.ifMatch);
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  if (!response.ok) {
    const error = (data as { error?: { message?: string; code?: string; details?: unknown } })?.error;
    throw new ApiClientError(
      error?.message ?? `Request failed with status ${response.status}`,
      error?.code ?? 'error',
      response.status,
      error?.details,
    );
  }
  return data as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) {
    if (err.status === 409) {
      return `${err.message} The page has been refreshed with the latest state; please try again.`;
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}
