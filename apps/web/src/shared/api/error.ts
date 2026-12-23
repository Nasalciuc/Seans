/** What the API answers when something is wrong. `code` is stable; the text is ours to write. */
export class ApiError extends Error {
  override readonly name = 'ApiError';

  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
    readonly retryAfterSeconds?: number,
  ) {
    super(`${status} ${code}`);
  }

  /** Worth trying again: the service is busy or away. Everything else would fail the same way. */
  get isTemporary(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

interface Answer<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

/** Turns an openapi-fetch answer into its data, or throws. */
export async function unwrap<T>(call: Promise<Answer<T>>): Promise<T> {
  let answer: Answer<T>;
  try {
    answer = await call;
  } catch {
    throw new ApiError(0, 'unreachable');
  }
  const { data, error, response } = answer;
  if (response.ok) return data as T;
  const { code = 'unknown', details = {} } =
    (error as { error?: { code?: string; details?: Record<string, unknown> } })?.error ?? {};
  const retryAfter = Number(response.headers.get('retry-after')) || undefined;
  throw new ApiError(response.status, code, details, retryAfter);
}
