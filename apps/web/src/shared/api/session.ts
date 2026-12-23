import { backoff, sleep } from '../lib/backoff';
import { ApiError } from './error';

/**
 * Who is logged in, in this browser.
 *
 * The refresh token is in a cookie scripts cannot see. A second one, harmless, holds a mark of
 * the account: with it a page knows at once whether somebody is logged in, and when it is
 * somebody else. The access token lives only in memory, and is used only as long as the mark is
 * the one it was given for.
 */

interface Token {
  value: string;
  expiresAt: number;
  account: string;
}

const REFRESH_URL = '/auth/refresh';
const MAX_ATTEMPTS = 3;
/** A token about to expire could die on the way to the server. */
const MARGIN_MS = 20_000;

let token: Token | null = null;
let renewing: { account: string; result: Promise<string | null> } | null = null;
const listeners = new Set<() => void>();

const inBrowser = typeof window !== 'undefined';
/** Five open tabs need one refresh, not five: the one that gets a token shares it. */
const channel = inBrowser && 'BroadcastChannel' in window ? new BroadcastChannel('seans') : null;
channel?.addEventListener('message', ({ data }: MessageEvent<Token | null>) => {
  token = data;
  notify();
});
// A page that the Back button brings back has slept through whatever happened meanwhile.
if (inBrowser) window.addEventListener('pageshow', notify);

function notify(): void {
  for (const listener of listeners) listener();
}

function remember(next: Token | null): void {
  token = next;
  channel?.postMessage(next);
  notify();
}

export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The mark of the account that is logged in. Null for a visitor. */
export const getAccount = (): string | null =>
  /(?:^|; )seans_session=([^;]+)/.exec(document.cookie)?.[1] ?? null;

const isUsable = (candidate: Token | null): candidate is Token =>
  candidate !== null &&
  candidate.account === getAccount() &&
  candidate.expiresAt - MARGIN_MS > Date.now();

/**
 * The current token, or a new one if needed. Null for visitors, and for whoever has left while
 * it was being asked for. Throws if there is a session but the server cannot renew it now: that
 * person must not be taken for a visitor.
 */
export async function getToken(): Promise<string | null> {
  if (isUsable(token)) return token.value;
  const account = getAccount();
  if (!account) return null;
  if (renewing?.account !== account) {
    const result = renew(account).finally(() => {
      if (renewing?.result === result) renewing = null;
    });
    renewing = { account, result };
  }
  return renewing.result;
}

/** After the server refused it. Another request may already have brought a better one. */
export function dropToken(refused: string): void {
  if (token?.value === refused) token = null;
}

/** `verify` trades a code for a token, and the answer replaces the cookies. */
export async function logIn(
  verify: () => Promise<{ accessToken: string; expiresAt: string }>,
): Promise<void> {
  await alone(async () => {
    const { accessToken, expiresAt } = await verify();
    const account = getAccount() ?? '';
    remember({ value: accessToken, expiresAt: Date.parse(expiresAt), account });
  });
}

/** Throws if the server did not close the session. Then the person is still logged in. */
export async function logOut(): Promise<void> {
  await alone(async () => {
    const response = await fetch(REFRESH_URL, { method: 'DELETE' }).catch(() => null);
    if (!response?.ok) throw new ApiError(response?.status ?? 0, 'logout_failed');
    remember(null);
  });
}

/** For a session that is already closed on the server: only this browser still believes in it. */
export function forgetSession(): void {
  // biome-ignore lint/suspicious/noDocumentCookie: the other way to do it is not everywhere yet
  document.cookie = 'seans_session=; path=/; max-age=0';
  remember(null);
}

/**
 * Whatever changes the cookies happens one at a time, in all tabs. A renewal that ends after a
 * logout would bring the cookies back.
 */
const alone = <T>(work: () => Promise<T>): Promise<T> =>
  'locks' in navigator ? navigator.locks.request('seans.session', work) : work();

async function renew(account: string): Promise<string | null> {
  for (let attempt = 1; ; attempt++) {
    const answer = await alone(() => askForToken(account));
    if ('token' in answer) return answer.token;
    if (attempt === MAX_ATTEMPTS) throw new Error('the session cannot be renewed now');
    await sleep(backoff(attempt - 1, answer.retryAfterSeconds));
  }
}

type Answer = { token: string | null } | { retryAfterSeconds: number | undefined };

async function askForToken(account: string): Promise<Answer> {
  // While this tab waited for its turn, another one may have done it, or the person has left.
  if (isUsable(token)) return { token: token.value };
  if (getAccount() !== account) return { token: null };

  const response = await fetch(REFRESH_URL, { method: 'POST' }).catch(() => null);
  if (response?.status === 401) {
    remember(null);
    return { token: null };
  }
  if (!response?.ok) {
    return { retryAfterSeconds: Number(response?.headers.get('retry-after')) || undefined };
  }
  const { accessToken, expiresAt } = (await response.json()) as {
    accessToken: string;
    expiresAt: string;
  };
  // In a browser without locks someone can log out or in meanwhile. It is not a token for them.
  if (getAccount() !== account) return { token: null };
  remember({ value: accessToken, expiresAt: Date.parse(expiresAt), account });
  return { token: accessToken };
}
