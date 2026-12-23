import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * The gateway writes these cookies at login, auth reads and renews them.
 *
 * The refresh token is invisible to scripts and travels only to `/auth/refresh`. The other
 * cookie is readable and holds a mark of the account, which tells one account from another and
 * nothing else. So a visitor's page does not ask for a token it cannot get, and every open page
 * notices when somebody logs out or somebody else logs in. An access token comes with the same
 * mark, so it is never taken for somebody else's.
 */
const REFRESH_COOKIE = 'seans_refresh';
const MARK_COOKIE = 'seans_session';
export const REFRESH_PATH = '/auth/refresh';

const shared = (secure: boolean) => ({ secure, sameSite: 'lax' as const });

export const accountMark = (accountId: string): string =>
  createHash('sha256').update(accountId).digest('base64url').slice(0, 16);

export function setRefreshCookie(
  reply: FastifyReply,
  { accountId, token, expiresAt }: { accountId: string; token: string; expiresAt: Date },
  secure: boolean,
): void {
  reply.setCookie(REFRESH_COOKIE, token, {
    ...shared(secure),
    httpOnly: true,
    path: REFRESH_PATH,
    expires: expiresAt,
  });
  const mark = { ...shared(secure), path: '/', expires: expiresAt };
  reply.setCookie(MARK_COOKIE, accountMark(accountId), mark);
}

export function clearRefreshCookie(reply: FastifyReply, secure: boolean): void {
  reply.clearCookie(REFRESH_COOKIE, { ...shared(secure), httpOnly: true, path: REFRESH_PATH });
  reply.clearCookie(MARK_COOKIE, { ...shared(secure), path: '/' });
}

export const readRefreshCookie = (request: FastifyRequest): string | undefined =>
  request.cookies[REFRESH_COOKIE];
