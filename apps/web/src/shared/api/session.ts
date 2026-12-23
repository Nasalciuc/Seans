import { alone } from '../lib/alone';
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

/** The mark of an account. Null for a visitor, undefined in a page that does not know yet. */
export type Account = string | null | undefined;

interface Token {
  value: string;
  expiresAt: number;
  account: string;
}

/** What the server answers to a login and to a renewal. It says itself whose the token is. */
export interface Issued {
  accessToken: string;
  expiresAt: string;
  account: string;
}

const REFRESH_URL = '/auth/refresh';
const MAX_ATTEMPTS = 3;
/** Whoever changes the session makes the others wait, in every tab. */
const TIMEOUT_MS = 10_000;
/** The same lock for everything that changes the cookies. */
const SESSION = 'session';
/** A token about to expire could die on the way to the server. */
const MARGIN_MS = 20_000;

let token: Token | null = null;
let renewing: { account: string; result: Promise<string | null> } | null = null;
const listeners = new Set<() => void>();

const inBrowser = typeof window !== 'undefined';
/**
 * The tab that gets a token shares it, so the others need not ask for one each. Now and then the
 * lock is faster than the news, and another one asks as well: that does no harm.
 */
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

const keep = ({ accessToken, expiresAt, account }: Issued): void =>
  remember({ value: accessToken, expiresAt: Date.parse(expiresAt), account });

/** A page still shows somebody who is not here any more. Now it looks again at who is. */
function notHere(): null {
  notify();
  return null;
}

export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The mark of the account that is logged in. Null for a visitor. */
export const getAccount = (): string | null =>
  /(?:^|; )seans_session=([^;]+)/.exec(document.cookie)?.[1] ?? null;

const isUsable = (candidate: Token | null, account: string): candidate is Token =>
  candidate?.account === account && candidate.expiresAt - MARGIN_MS > Date.now();

/**
 * A token of this account and of no other, a new one if needed. Null for visitors, and for
 * whoever has left, also while it was being asked for. Throws if there is a session but the
 * server cannot renew it now: that person must not be taken for a visitor.
 */
export async function getToken(account: Account): Promise<string | null> {
  if (!account) return null;
  if (account !== getAccount()) return notHere();
  if (isUsable(token, account)) return token.value;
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

/**
 * `verify` trades a code for a token, and the answer replaces the cookies. A renewal or a logout
 * that is on its way ends first: afterwards it would bring the old cookies back.
 */
export async function logIn(verify: () => Promise<Issued>): Promise<void> {
  await alone(SESSION, async () => keep(await verify()));
}

/** Throws if the server did not close the session. Then the person is still logged in. */
export async function logOut(account: Account): Promise<void> {
  await alone(SESSION, async () => {
    // Whoever has come while this waited for its turn stays. This page has yet to hear of it.
    if (getAccount() !== account) return notify();
    const response = await ask('DELETE');
    if (!response?.ok) throw new ApiError(response?.status ?? 0, 'logout_failed');
    remember(null);
  });
}

/** For a session that is already closed on the server: only this browser still believes in it. */
export function forgetSession(account: Account): void {
  // Without locks, somebody else can be here by now.
  if (getAccount() !== account) return;
  // biome-ignore lint/suspicious/noDocumentCookie: the other way to do it is not everywhere yet
  document.cookie = 'seans_session=; path=/; max-age=0';
  remember(null);
}

/** Null if there was no answer. */
const ask = (method: 'POST' | 'DELETE'): Promise<Response | null> =>
  fetch(REFRESH_URL, { method, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);

async function renew(account: string): Promise<string | null> {
  for (let attempt = 1; ; attempt++) {
    const answer = await alone(SESSION, () => askForToken(account));
    if ('token' in answer) return answer.token;
    if (attempt === MAX_ATTEMPTS) throw new Error('the session cannot be renewed now');
    await sleep(backoff(attempt - 1, answer.retryAfterSeconds));
  }
}

type Answer = { token: string | null } | { retryAfterSeconds: number | undefined };

async function askForToken(account: string): Promise<Answer> {
  // While this waited for its turn, the person may have left, and somebody else may be here with
  // a token of their own. Or another tab has already done it.
  if (getAccount() !== account) return { token: notHere() };
  if (isUsable(token, account)) return { token: token.value };

  const response = await ask('POST');
  if (response?.status === 401) {
    // The session is over. Without locks, the next person can already be here: theirs is not.
    const here = getAccount();
    if (here !== null && here !== account) return { token: notHere() };
    remember(null);
    return { token: null };
  }
  if (!response?.ok) {
    return { retryAfterSeconds: Number(response?.headers.get('retry-after')) || undefined };
  }
  const issued = (await response.json()) as Issued;
  // Without locks, someone can log out or in meanwhile in another tab. This is not for them.
  if (issued.account !== account || getAccount() !== account) return { token: notHere() };
  keep(issued);
  return { token: issued.accessToken };
}
