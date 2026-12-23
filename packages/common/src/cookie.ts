import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * The gateway writes these cookies at login, auth reads and renews them.
 *
 * The refresh token is invisible to scripts and travels only to `/auth/refresh`. The hint is
 * readable and says nothing but "someone is logged in here", so a visitor's page does not ask
 * for a token it cannot get.
 */
const REFRESH_COOKIE = 'seans_refresh';
const HINT_COOKIE = 'seans_session';
export const REFRESH_PATH = '/auth/refresh';

const shared = (secure: boolean) => ({ secure, sameSite: 'lax' as const });

export function setRefreshCookie(
  reply: FastifyReply,
  token: string,
  expires: Date,
  secure: boolean,
): void {
  reply.setCookie(REFRESH_COOKIE, token, {
    ...shared(secure),
    httpOnly: true,
    path: REFRESH_PATH,
    expires,
  });
  reply.setCookie(HINT_COOKIE, '1', { ...shared(secure), path: '/', expires });
}

export function clearRefreshCookie(reply: FastifyReply, secure: boolean): void {
  reply.clearCookie(REFRESH_COOKIE, { ...shared(secure), httpOnly: true, path: REFRESH_PATH });
  reply.clearCookie(HINT_COOKIE, { ...shared(secure), path: '/' });
}

export const readRefreshCookie = (request: FastifyRequest): string | undefined =>
  request.cookies[REFRESH_COOKIE];
