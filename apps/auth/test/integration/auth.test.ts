import { fileURLToPath } from 'node:url';
import type { INestApplicationContext } from '@nestjs/common';
import { accountMark } from '@seans/common/cookie';
import { EventBus } from '@seans/common/events';
import { createGrpcClient, type GrpcClient, type Identity } from '@seans/common/grpc';
import { createRedis, type Redis } from '@seans/common/redis';
import { createService } from '@seans/common/service';
import {
  createTestBroker,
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
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { serviceOptions } from '../../src/auth.module.js';
import { readConfig } from '../../src/config.js';
import { SessionGuard, SUSPEND_ROTATION_KEY } from '../../src/session-guard.js';

const HOUR = 3600;
const now = () => Math.floor(Date.now() / 1000);
/** The same end of life the service gives, for a cookie that was issued at that moment. */
const endOf = (issuedAt: number) => issuedAt + 30 * 24 * HOUR;

describe('auth', () => {
  /** Closed at the end, the last first, also when only a part of it could be opened. */
  const opened = new AsyncDisposableStack();
  afterAll(() => opened.disposeAsync());
  const keys = createTestKeys();
  const refreshSecret = 'r'.repeat(40);
  const accessTokens = new AccessTokenVerifier(keys.publicKey);
  const refreshTokens = new RefreshTokens(refreshSecret);
  const redis = createRedis(testUrls.redis, 'test', testLogger);
  opened.defer(() => redis.disconnect());
  opened.defer(async () => void (await redis.del(SUSPEND_ROTATION_KEY)));
  /** New ones each time: how many codes an address was sent is remembered for an hour. */
  const newEmail = (name = 'ana') => `${uniqueName(name)}@seans.test`;
  const newIp = () => uniqueName('ip');
  const [boss, chief, deputy] = [newEmail('boss'), newEmail('chief'), newEmail('deputy')];
  const mail: OtpRequested[] = [];
  let broker: Awaited<ReturnType<typeof createTestBroker>>;
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Client;
  let app: INestApplicationContext;
  let auth: GrpcClient<typeof AuthServiceService>;
  let refreshUrl: string;

  /** One instance of the service. A deploy starts another one while this one still works. */
  const start = async (ADMIN_EMAILS: string) => {
    const [http, grpc] = [await freePort(), await freePort()];
    const config = readConfig({
      HTTP_PORT: String(http),
      GRPC_PORT: String(grpc),
      DATABASE_URL: database.url,
      REDIS_STATE_URL: testUrls.redis,
      RABBITMQ_URL: broker.url,
      ACCESS_PRIVATE_KEY: keys.privateKey,
      REFRESH_SECRETS: refreshSecret,
      OTP_PEPPER: 'p'.repeat(40),
      ADMIN_EMAILS,
      WEB_ORIGIN: 'https://seans.test',
      COOKIE_SECURE: 'false',
    });
    const instance = await createService(serviceOptions(config, testLogger));
    opened.defer(() => instance.close());
    return { instance, grpc, refreshUrl: `http://127.0.0.1:${http}/auth/refresh` };
  };

  beforeAll(async () => {
    database = await createTestDatabase(fileURLToPath(new URL('../../drizzle', import.meta.url)));
    opened.defer(database.drop);
    db = new Client({ connectionString: database.url });
    // The last test cuts every connection, this one as well.
    db.on('error', () => {});
    opened.defer(() => db.end().catch(() => {}));
    await db.connect();
    broker = await createTestBroker();
    opened.defer(broker.drop);
    const mailbox = new EventBus(broker.url, 'mailbox', testLogger);
    opened.defer(() => mailbox.close());
    await mailbox.subscribe({
      'auth.otp.requested': async (event) => {
        mail.push(event.data);
      },
    });
    const started = await start([boss, chief, deputy].join());
    app = started.instance;
    refreshUrl = started.refreshUrl;
    auth = createGrpcClient(AuthServiceService, `127.0.0.1:${started.grpc}`);
    opened.defer(() => auth.close());
  });

  /** Asks for a code and waits for that one: an earlier one to the same address does not count. */
  async function requestCode(email: string, ip = newIp()) {
    const before = mail.length;
    const { challengeId } = await auth.sendOtp({ email, locale: 'ro', ip });
    const code = await eventually(async () => {
      const message = mail.slice(before).find((m) => m.email === email.toLowerCase());
      if (!message) throw new Error('no code yet');
      return message.code;
    });
    return { challengeId, code };
  }

  async function login(email = newEmail()) {
    const { challengeId, code } = await requestCode(email);
    const session = await auth.verifyOtp({ challengeId, code, userAgent: 'Firefox' });
    const claims = accessTokens.verify(session.accessToken);
    if (!claims) throw new Error('the access token does not verify');
    const { accountId, role, sessionId } = claims;
    return { ...session, claims, identity: { accountId, role, sessionId } satisfies Identity };
  }

  const refresh = (token: string, init: RequestInit = {}, url = refreshUrl) =>
    fetch(url, {
      method: 'POST',
      ...init,
      headers: { cookie: `seans_refresh=${token}`, origin: 'https://seans.test', ...init.headers },
    });
  const newRefreshToken = (response: Response) =>
    response.headers
      .getSetCookie()
      .find((c) => c.startsWith('seans_refresh='))
      ?.match(/=([^;]*)/)?.[1];

  /** The cookie of that session as it was some hours ago. */
  const cookieFrom = (identity: Identity, generation: number, hoursAgo: number) => {
    const issuedAt = now() - hoursAgo * HOUR;
    return refreshTokens.sign({ ...identity, generation, expiresAt: endOf(issuedAt) }, issuedAt)
      .token;
  };
  const sessionRow = async (sessionId: string) => {
    const { rows } = await db.query(
      'SELECT generation, extract(epoch FROM expires_at)::int AS ends FROM sessions WHERE id = $1',
      [sessionId],
    );
    return rows[0] as { generation: number; ends: number };
  };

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
      const request = { ...(await requestCode(newEmail())), userAgent: '' };
      await auth.verifyOtp(request);
      await expect(auth.verifyOtp(request)).rejects.toMatchObject({ reason: 'otp_expired' });
    });

    it('burns the code after five wrong guesses, even when they race', async () => {
      const { challengeId, code } = await requestCode(newEmail());
      const wrong = code === '000000' ? '111111' : '000000';
      const guesses = await Promise.allSettled(
        Array.from({ length: 20 }, () =>
          auth.verifyOtp({ challengeId, code: wrong, userAgent: '' }),
        ),
      );
      const answers = guesses.map((g) => (g.status === 'rejected' ? g.reason.reason : 'accepted'));
      const burned = Array<string>(16).fill('otp_expired');
      expect(answers.toSorted()).toEqual([...burned, ...Array<string>(4).fill('otp_wrong')]);
      await expect(auth.verifyOtp({ challengeId, code, userAgent: '' })).rejects.toMatchObject({
        reason: 'otp_expired',
      });
    });

    it('asks to wait before sending a second code', async () => {
      const [email, ip] = [newEmail(), newIp()];
      await auth.sendOtp({ email, locale: 'ro', ip });
      const aMinute = expect.toSatisfy((seconds) => seconds > 0 && seconds <= 60);
      await expect(auth.sendOtp({ email, locale: 'ro', ip })).rejects.toMatchObject({
        code: 'RESOURCE_EXHAUSTED',
        reason: 'otp_wait',
        details: { retryAfterSeconds: aMinute },
      });
    });

    it('a stranger typing my address cannot lock me out, be it in a hurry or patiently', async () => {
      const [email, stranger] = [newEmail(), newIp()];
      const ask = () => auth.sendOtp({ email, locale: 'ro', ip: stranger });
      const isOver = (limit: string) => redis.del(`rl:${limit}:${stranger}|${email}`);
      const askPatiently = async () => {
        for (let i = 0; i < 5; i++) {
          await requestCode(email, stranger);
          await expect(ask()).rejects.toMatchObject({ reason: 'otp_wait' });
          await isOver('otp_resend');
        }
        await expect(ask()).rejects.toMatchObject({ reason: 'otp_too_many' });
        await isOver('otp_resend');
      };
      // The last minutes of one hour and the first of the next, all in the same hour of mine.
      await askPatiently();
      await isOver('otp_ip_email');
      await askPatiently();
      for (let i = 0; i < 40; i++) await expect(ask()).rejects.toThrow();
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
      const { accessToken, account } = (await response.json()) as Record<string, string>;
      expect(accessTokens.verify(accessToken ?? '')).toMatchObject(identity);
      expect(account).toBe(accountMark(identity.accountId));
      expect(newRefreshToken(response)).toBeUndefined();
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    });

    it('replaces a cookie older than a day, and lets a second tab catch up', async () => {
      const { identity } = await login();
      const dayOld = cookieFrom(identity, 0, 25);
      const [one, two] = await Promise.all([refresh(dayOld), refresh(dayOld)]);
      expect([one.status, two.status]).toEqual([200, 200]);
      for (const response of [one, two]) {
        const token = newRefreshToken(response);
        expect(refreshTokens.verify(token ?? '')).toMatchObject({ generation: 1 });
      }
    });

    it('never gives a cookie that outlives its session', async () => {
      const { refreshToken, identity } = await login();
      const { sessionId } = identity;
      const endsIn = (time: string) =>
        db.query(`UPDATE sessions SET expires_at = now() + $2::interval WHERE id = $1`, [
          sessionId,
          time,
        ]);
      const saved = await sessionRow(sessionId);
      expect(refreshTokens.verify(refreshToken)?.expiresAt).toBe(saved.ends);

      await endsIn('1 day');
      const dayOld = cookieFrom(identity, 0, 25);
      // The rotation, and then the tab that was late for it.
      for (const _ of ['rotation', 'late']) {
        const token = refreshTokens.verify(newRefreshToken(await refresh(dayOld)) ?? '');
        expect(token?.expiresAt).toBe((await sessionRow(sessionId)).ends);
      }

      // Another tab was given a token that ends later, and was faster to save it: that end stays.
      await endsIn('31 days');
      const { ends } = await sessionRow(sessionId);
      expect(newRefreshToken(await refresh(dayOld))).toBeDefined();
      expect((await sessionRow(sessionId)).ends).toBe(ends);
    });

    it('does not take a rotation whose answer was lost for a theft', async () => {
      const { identity } = await login();
      // The database rotated the session 25 hours ago, and the connection broke before it said
      // so. The browser was given its old generation again, signed in that minute.
      await db.query(
        `UPDATE sessions SET generation = 1, rotated_at = now() - interval '25 hours' WHERE id = $1`,
        [identity.sessionId],
      );
      const token = newRefreshToken(await refresh(cookieFrom(identity, 0, 25)));
      expect(refreshTokens.verify(token ?? '')).toMatchObject({ generation: 1 });

      // A copy made before that is still a copy.
      expect((await refresh(cookieFrom(identity, 0, 49))).status).toBe(401);
    });

    it('closes the session when an old copy of the cookie comes back', async () => {
      const { identity } = await login();
      const stolen = cookieFrom(identity, 0, 75);
      const first = newRefreshToken(await refresh(stolen));
      expect(first).toBeDefined();
      expect(newRefreshToken(await refresh(cookieFrom(identity, 1, 25)))).toBeDefined();

      const replay = await refresh(stolen);
      expect(replay.status).toBe(401);
      expect(await replay.json()).toEqual({ error: { code: 'session_closed' } });
      // The owner is out as well: nobody can tell which of the two is the thief.
      expect((await refresh(first ?? '')).status).toBe(401);
    });

    it('hears about sessions closed elsewhere, whatever our own clock says', async () => {
      const guard = app.get(SessionGuard);
      const [first, second] = [(await login()).identity, (await login()).identity];
      const hearsAbout = async ({ sessionId }: typeof first) => {
        await db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [sessionId]);
        await guard.poll();
        return guard.isClosed(sessionId);
      };
      onTestFinished(() => void vi.useRealTimers());
      vi.setSystemTime(Date.now() + 10 * 60_000);
      await guard.poll();
      expect(await hearsAbout(first)).toBe(true);
      // Someone has noticed, and sets it right.
      vi.useRealTimers();
      expect(await hearsAbout(second)).toBe(true);
    });

    it('knows from the start which sessions were closed long ago', async () => {
      const { identity } = await login();
      await db.query(`UPDATE sessions SET revoked_at = now() - interval '20 days' WHERE id = $1`, [
        identity.sessionId,
      ]);
      const { instance } = await start([boss, chief, deputy].join());
      expect(instance.get(SessionGuard).isClosed(identity.sessionId)).toBe(true);
    });

    it('does not rotate while the lever is on, and does not let anyone forget it on', async () => {
      const { identity } = await login();
      const dayOld = cookieFrom(identity, 0, 25);
      await redis.set(SUSPEND_ROTATION_KEY, '1', 'EX', 60);
      await app.get(SessionGuard).poll();
      expect(newRefreshToken(await refresh(dayOld))).toBeUndefined();
      await redis.set(SUSPEND_ROTATION_KEY, '1');
      await app.get(SessionGuard).poll();
      expect(newRefreshToken(await refresh(dayOld))).toBeDefined();
      await redis.del(SUSPEND_ROTATION_KEY);
    });

    it('lets the lever run out also when nobody can be asked about it', async () => {
      const guard = app.get(SessionGuard);
      await redis.set(SUSPEND_ROTATION_KEY, '1', 'PX', 2000);
      await guard.poll();
      const { redis: valkey } = guard as unknown as { redis: Redis };
      valkey.disconnect();
      onTestFinished(() => valkey.connect());
      await guard.poll();
      expect(guard.rotationSuspended).toBe(true);
      await eventually(async () => expect(guard.rotationSuspended).toBe(false), 3000);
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
      const { claims } = await login(boss);
      expect(claims.role).toBe('admin');
      expect(claims.expiresAt - claims.issuedAt).toBe(300);
    });
  });

  describe('someone taken off the list of administrators', () => {
    const roleOf = async (email: string) =>
      (await db.query('SELECT role FROM accounts WHERE email = $1', [email])).rows[0]?.role;

    it('loses the role and the sessions together, or neither', async () => {
      const { refreshToken } = await login(chief);
      const withoutChief = [boss, deputy].join();

      await db.query(
        'ALTER TABLE sessions ADD CONSTRAINT broken CHECK (revoked_at IS NULL) NOT VALID',
      );
      await expect(start(withoutChief)).rejects.toThrow();
      expect(await roleOf(chief)).toBe('admin');

      await db.query('ALTER TABLE sessions DROP CONSTRAINT broken');
      const next = await start(withoutChief);
      expect(await roleOf(chief)).toBe('user');
      expect((await refresh(refreshToken, {}, next.refreshUrl)).status).toBe(401);
    });

    it('does not keep the role by logging in for the first time at that very moment', async () => {
      // A login that has read the role and is about to save the session waits here.
      await db.query(`
        CREATE FUNCTION wait() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN PERFORM pg_advisory_xact_lock(1); RETURN NEW; END $$;
        CREATE TRIGGER wait BEFORE INSERT ON sessions FOR EACH ROW EXECUTE FUNCTION wait();
        SELECT pg_advisory_lock(1)`);
      onTestFinished(async () => {
        await db.query('SELECT pg_advisory_unlock_all(); DROP TRIGGER wait ON sessions');
      });
      const waiting = async (count: number) => {
        const { rowCount } = await db.query(`SELECT FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        expect(rowCount).toBe(count);
      };
      const loggingIn = login(deputy);
      await eventually(() => waiting(1));
      const starting = start(boss);
      await Promise.race([starting, eventually(() => waiting(2))]);
      await db.query('SELECT pg_advisory_unlock(1)');

      const { refreshToken } = await loggingIn;
      const next = await starting;
      expect((await refresh(refreshToken, {}, next.refreshUrl)).status).toBe(401);
    });
  });

  // Last: it takes the database away.
  it('keeps refreshing with the database gone, and still looks at the lever', async () => {
    const { refreshToken, identity } = await login();
    const dayOld = cookieFrom(identity, 0, 25);
    const expiresAt = refreshTokens.verify(dayOld)?.expiresAt;
    const admin = new Client({ connectionString: testUrls.postgres });
    onTestFinished(() => admin.end());
    await admin.connect();
    const name = new URL(database.url).pathname.slice(1);
    onTestFinished(async () => {
      await admin.query(`ALTER DATABASE ${name} ALLOW_CONNECTIONS true`);
    });
    await admin.query(`ALTER DATABASE ${name} ALLOW_CONNECTIONS false`);
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1', [
      name,
    ]);

    expect((await refresh(refreshToken)).status).toBe(200);
    // The rotation waits for tomorrow, with the same generation and the same end.
    const postponed = refreshTokens.verify(newRefreshToken(await refresh(dayOld)) ?? '');
    expect(postponed).toMatchObject({ generation: 0, expiresAt });
    expect(postponed?.issuedAt).toBeGreaterThan(now() - HOUR);

    // Whoever could not log out keeps the cookie, to try again.
    const failed = await refresh(refreshToken, { method: 'DELETE' });
    expect(failed.status).toBe(500);
    expect(failed.headers.getSetCookie()).toEqual([]);

    const guard = app.get(SessionGuard);
    await redis.set(SUSPEND_ROTATION_KEY, '1', 'EX', 60);
    await expect(guard.poll()).rejects.toThrow();
    expect(guard.rotationSuspended).toBe(true);
  });
});
