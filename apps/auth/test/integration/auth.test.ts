import type { INestApplicationContext } from '@nestjs/common';
import { EventBus } from '@seans/common/events';
import { createGrpcClient, type GrpcClient, type Identity } from '@seans/common/grpc';
import { createRedis } from '@seans/common/redis';
import { createService } from '@seans/common/service';
import {
  createTestDatabase,
  createTestKeys,
  eventually,
  freePort,
  testLogger,
  testUrls,
  uniqueName,
} from '@seans/common/testing';
import { AccessTokenVerifier, RefreshTokens } from '@seans/common/tokens';
import { AuthServiceService } from '@seans/contracts/auth';
import type { OtpRequested } from '@seans/contracts/events';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serviceOptions } from '../../src/auth.module.js';
import { readConfig } from '../../src/config.js';
import { SessionGuard, SUSPEND_ROTATION_KEY } from '../../src/session-guard.js';

const HOUR = 3600;
const now = () => Math.floor(Date.now() / 1000);

describe('auth', () => {
  const keys = createTestKeys();
  const refreshSecret = 'r'.repeat(40);
  const accessTokens = new AccessTokenVerifier(keys.publicKey);
  const refreshTokens = new RefreshTokens(refreshSecret, 30 * 24 * HOUR);
  const redis = createRedis(testUrls.redis, 'test', testLogger);
  const mailbox = new EventBus(testUrls.rabbitmq, uniqueName('mailbox'), testLogger);
  const mail: OtpRequested[] = [];
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: INestApplicationContext;
  let auth: GrpcClient<typeof AuthServiceService>;
  let refreshUrl: string;

  beforeAll(async () => {
    database = await createTestDatabase(new URL('../../drizzle', import.meta.url).pathname);
    const [http, grpc] = [await freePort(), await freePort()];
    const config = readConfig({
      HTTP_PORT: String(http),
      GRPC_PORT: String(grpc),
      DATABASE_URL: database.url,
      REDIS_STATE_URL: testUrls.redis,
      RABBITMQ_URL: testUrls.rabbitmq,
      ACCESS_PRIVATE_KEY: keys.privateKey,
      REFRESH_SECRETS: refreshSecret,
      OTP_PEPPER: 'p'.repeat(40),
      ADMIN_EMAILS: 'boss@seans.test',
      WEB_ORIGIN: 'https://seans.test',
      COOKIE_SECURE: 'false',
    });
    await mailbox.subscribe({
      'auth.otp.requested': async (event) => {
        mail.push(event.data);
      },
    });
    app = await createService(serviceOptions(config, testLogger));
    auth = createGrpcClient(AuthServiceService, `127.0.0.1:${grpc}`);
    refreshUrl = `http://127.0.0.1:${http}/auth/refresh`;
  });

  afterAll(async () => {
    auth?.close();
    await app?.close();
    await mailbox.close();
    await redis.del(SUSPEND_ROTATION_KEY);
    redis.disconnect();
    await database.drop();
  });

  const newEmail = () => `${uniqueName('ana')}@seans.test`;
  const newIp = () => uniqueName('ip');
  const codeFor = (email: string) =>
    eventually(async () => {
      const message = mail.findLast((m) => m.email === email.toLowerCase());
      if (!message) throw new Error('no code yet');
      return message.code;
    });

  async function login(email = newEmail()) {
    const { challengeId } = await auth.sendOtp({ email, locale: 'ro', ip: newIp() });
    const code = await codeFor(email);
    const session = await auth.verifyOtp({ challengeId, code, userAgent: 'Firefox' });
    const claims = accessTokens.verify(session.accessToken);
    if (!claims) throw new Error('the access token does not verify');
    const { accountId, role, sessionId } = claims;
    return { ...session, claims, identity: { accountId, role, sessionId } satisfies Identity };
  }

  const refresh = (token: string, init: RequestInit = {}) =>
    fetch(refreshUrl, {
      method: 'POST',
      ...init,
      headers: { cookie: `seans_refresh=${token}`, origin: 'https://seans.test', ...init.headers },
    });
  const newRefreshToken = (response: Response) =>
    response.headers
      .getSetCookie()
      .find((c) => c.startsWith('seans_refresh='))
      ?.match(/=([^;]*)/)?.[1];

  describe('codes', () => {
    it('creates the account at the first login and finds it at the second', async () => {
      const email = newEmail();
      const first = await login(email.toUpperCase());
      const second = await login(email);
      expect(first.isNewAccount).toBe(true);
      expect(second.isNewAccount).toBe(false);
      expect(second.accountId).toBe(first.accountId);
      expect(second.identity.sessionId).not.toBe(first.identity.sessionId);
    });

    it('accepts a code only once', async () => {
      const email = newEmail();
      const { challengeId } = await auth.sendOtp({ email, locale: 'ro', ip: newIp() });
      const request = { challengeId, code: await codeFor(email), userAgent: '' };
      await auth.verifyOtp(request);
      await expect(auth.verifyOtp(request)).rejects.toMatchObject({ reason: 'otp_expired' });
    });

    it('burns the code after five wrong guesses, even when they race', async () => {
      const email = newEmail();
      const { challengeId } = await auth.sendOtp({ email, locale: 'ro', ip: newIp() });
      const code = await codeFor(email);
      const wrong = code === '000000' ? '111111' : '000000';
      const guesses = await Promise.allSettled(
        Array.from({ length: 20 }, () =>
          auth.verifyOtp({ challengeId, code: wrong, userAgent: '' }),
        ),
      );
      const reasons = guesses.map((g) => (g.status === 'rejected' ? g.reason.reason : 'accepted'));
      expect(reasons.filter((r) => r === 'otp_wrong')).toHaveLength(4);
      await expect(auth.verifyOtp({ challengeId, code, userAgent: '' })).rejects.toMatchObject({
        reason: 'otp_expired',
      });
    });

    it('asks to wait before sending a second code', async () => {
      const [email, ip] = [newEmail(), newIp()];
      await auth.sendOtp({ email, locale: 'ro', ip });
      await expect(auth.sendOtp({ email, locale: 'ro', ip })).rejects.toMatchObject({
        code: 'RESOURCE_EXHAUSTED',
        reason: 'otp_wait',
        details: { retryAfterSeconds: 60 },
      });
    });

    it('a stranger typing my address cannot lock me out', async () => {
      const email = newEmail();
      const stranger = newIp();
      for (let i = 0; i < 40; i++) {
        await auth.sendOtp({ email, locale: 'ro', ip: stranger }).catch(() => {});
      }
      await expect(login(email)).resolves.toMatchObject({ isNewAccount: true });
    });

    it('rejects an address that is not one', async () => {
      await expect(
        auth.sendOtp({ email: 'ana@', locale: 'ro', ip: newIp() }),
      ).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        details: { field: 'email' },
      });
    });
  });

  describe('refresh', () => {
    it('gives a new access token and leaves a young cookie alone', async () => {
      const { refreshToken, identity } = await login();
      const response = await refresh(refreshToken);
      expect(response.status).toBe(200);
      const { accessToken } = (await response.json()) as { accessToken: string };
      expect(accessTokens.verify(accessToken)).toMatchObject(identity);
      expect(newRefreshToken(response)).toBeUndefined();
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    });

    it('replaces a cookie older than a day, and lets a second tab catch up', async () => {
      const { identity } = await login();
      const dayOld = refreshTokens.sign({ ...identity, generation: 0 }, now() - 25 * HOUR).token;
      const [one, two] = await Promise.all([refresh(dayOld), refresh(dayOld)]);
      expect([one.status, two.status]).toEqual([200, 200]);
      for (const response of [one, two]) {
        const token = newRefreshToken(response);
        expect(refreshTokens.verify(token ?? '')).toMatchObject({ generation: 1 });
      }
    });

    it('closes the session when an old copy of the cookie comes back', async () => {
      const { identity } = await login();
      const at = (generation: number, hoursAgo: number) =>
        refreshTokens.sign({ ...identity, generation }, now() - hoursAgo * HOUR).token;
      const stolen = at(0, 75);
      const first = newRefreshToken(await refresh(stolen));
      expect(first).toBeDefined();
      expect(newRefreshToken(await refresh(at(1, 25)))).toBeDefined();

      const replay = await refresh(stolen);
      expect(replay.status).toBe(401);
      expect(await replay.json()).toEqual({ error: { code: 'session_closed' } });
      // The owner is out as well: nobody can tell which of the two is the thief.
      expect((await refresh(first ?? '')).status).toBe(401);
    });

    it('does not rotate while the lever is on', async () => {
      const { identity } = await login();
      const dayOld = refreshTokens.sign({ ...identity, generation: 0 }, now() - 25 * HOUR).token;
      await redis.set(SUSPEND_ROTATION_KEY, '1', 'EX', 60);
      await app.get(SessionGuard).poll();
      expect(newRefreshToken(await refresh(dayOld))).toBeUndefined();
      await redis.del(SUSPEND_ROTATION_KEY);
      await app.get(SessionGuard).poll();
      expect(newRefreshToken(await refresh(dayOld))).toBeDefined();
    });

    it('answers only our own site', async () => {
      const { refreshToken } = await login();
      const response = await refresh(refreshToken, { headers: { origin: 'https://evil.test' } });
      expect(response.status).toBe(403);
    });

    it('says 401 and clears the cookies when there is nothing to refresh', async () => {
      const response = await refresh('garbage');
      expect(response.status).toBe(401);
      const cookies = response.headers.getSetCookie();
      expect(cookies).toHaveLength(2);
      for (const cookie of cookies) expect(cookie).toMatch(/Expires=Thu, 01 Jan 1970/);
    });
  });

  describe('sessions', () => {
    it('logout closes the session behind the cookie', async () => {
      const { refreshToken } = await login();
      expect((await refresh(refreshToken, { method: 'DELETE' })).status).toBe(204);
      expect((await refresh(refreshToken)).status).toBe(401);
    });

    it('lists my devices and closes one of them, never somebody else’s', async () => {
      const email = newEmail();
      const [phone, laptop, stranger] = [await login(email), await login(email), await login()];
      const { sessions } = await auth.listSessions({}, { identity: laptop.identity });
      expect(sessions.map((s) => [s.id, s.isCurrent])).toEqual([
        [laptop.identity.sessionId, true],
        [phone.identity.sessionId, false],
      ]);

      const phoneSession = { sessionId: phone.identity.sessionId };
      await expect(
        auth.revokeSession(phoneSession, { identity: stranger.identity }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await auth.revokeSession(phoneSession, { identity: laptop.identity });
      expect((await refresh(phone.refreshToken)).status).toBe(401);
      expect((await refresh(laptop.refreshToken)).status).toBe(200);
    });

    it('shows the owner which address the account belongs to', async () => {
      const email = newEmail();
      const { identity } = await login(email);
      expect(await auth.getAccount({}, { identity })).toMatchObject({ email });
    });

    it('needs an identity', async () => {
      await expect(auth.listSessions({})).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    });

    it('gives administrators a shorter token', async () => {
      const { claims } = await login('boss@seans.test');
      expect(claims.role).toBe('admin');
      expect(claims.expiresAt - claims.issuedAt).toBe(300);
    });
  });

  // Last: it takes the database away.
  it('keeps refreshing with the database gone', async () => {
    const { refreshToken, identity } = await login();
    const dayOld = refreshTokens.sign({ ...identity, generation: 0 }, now() - 25 * HOUR).token;
    const admin = new Client({ connectionString: testUrls.postgres });
    await admin.connect();
    const name = new URL(database.url).pathname.slice(1);
    await admin.query(`ALTER DATABASE ${name} ALLOW_CONNECTIONS false`);
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1', [
      name,
    ]);
    try {
      expect((await refresh(refreshToken)).status).toBe(200);
      const postponed = await refresh(dayOld);
      expect(postponed.status).toBe(200);
      expect(newRefreshToken(postponed)).toBeUndefined();
    } finally {
      await admin.query(`ALTER DATABASE ${name} ALLOW_CONNECTIONS true`);
      await admin.end();
    }
  });
});
