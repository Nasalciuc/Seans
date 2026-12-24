/**
 * How long to wait before trying again: longer each time, and never the same for everyone.
 * Without the random part, a million pages that failed together would come back together.
 */
export function backoff(attempt: number, retryAfterSeconds?: number, random = Math.random): number {
  // The server knows when it will have room again. Before that it would only say no once more.
  if (retryAfterSeconds !== undefined) return retryAfterSeconds * 1000 * (1 + random() / 2);
  return Math.min(500 * 2 ** attempt, 15_000) * random();
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
