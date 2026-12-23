import { backoff, sleep } from '../lib/backoff';

/**
 * Who is logged in, in this browser.
 *
 * The access token lives only in memory. The refresh token is in a cookie scripts cannot see;
 * a second, harmless cookie says that it exists, so visitors never ask for a token.
 */

interface Token {
  value: string;
  expiresAt: number;
}

export type SessionStatus = 'unknown' | 'visitor' | 'member';

const REFRESH_URL = '/auth/refresh';
const MAX_ATTEMPTS = 3;
/** A token about to expire could die on the way to the server. */
const MARGIN_MS = 20_000;

let token: Token | null = null;
let refreshing: Promise<string | null> | null = null;
const listeners = new Set<() => void>();

/** Five open tabs need one refresh, not five: the one that gets a token shares it. */
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('seans');
channel?.addEventListener('message', ({ data }: MessageEvent<Token | null>) => {
  token = data;
  notify();
});

function notify(): void {
  for (const listener of listeners) listener();
}

function remember(next: Token | null): void {
  token = next;
  channel?.postMessage(next);
  notify();
}

const hasHint = () => /(^|; )seans_session=1/.test(document.cookie);
const isFresh = (candidate: Token | null): candidate is Token =>
  candidate !== null && candidate.expiresAt - MARGIN_MS > Date.now();

export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const getStatus = (): SessionStatus => (token || hasHint() ? 'member' : 'visitor');

export function startSession(accessToken: string, expiresAt: string): void {
  remember({ value: accessToken, expiresAt: Date.parse(expiresAt) });
}

/**
 * The current token, or a new one if needed. Null for visitors. Throws if there is a session but
 * the server cannot renew it now: that person must not be taken for a visitor.
 */
export async function getToken(): Promise<string | null> {
  if (isFresh(token)) return token.value;
  if (!hasHint()) return null;
  refreshing ??= inOneTab(refresh).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** After the server refused the token: whatever we had is no good. */
export function dropToken(): void {
  token = null;
}

export async function logout(): Promise<void> {
  await fetch(REFRESH_URL, { method: 'DELETE' });
  remember(null);
}

const inOneTab = <T>(work: () => Promise<T>): Promise<T> =>
  'locks' in navigator ? navigator.locks.request('seans.refresh', work) : work();

async function refresh(): Promise<string | null> {
  // Another tab may have finished while this one was waiting for its turn.
  if (isFresh(token)) return token.value;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const response = await fetch(REFRESH_URL, { method: 'POST' }).catch(() => null);
    if (response?.ok) {
      const { accessToken, expiresAt } = (await response.json()) as {
        accessToken: string;
        expiresAt: string;
      };
      startSession(accessToken, expiresAt);
      return accessToken;
    }
    if (response?.status === 401) {
      remember(null);
      return null;
    }
    const retryAfter = Number(response?.headers.get('retry-after')) || undefined;
    await sleep(backoff(attempt, retryAfter));
  }
  throw new Error('the session cannot be renewed now');
}
