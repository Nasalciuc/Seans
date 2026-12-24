import { DomainError } from '@seans/common/errors';
import { type GrpcService, type Metadata, requireIdentity } from '@seans/common/grpc';
import { createRedis } from '@seans/common/redis';
import { createService } from '@seans/common/service';
import {
  createTestKeys,
  type FakeHandlers,
  freePort,
  startFakeService,
  testLogger,
  testUrls,
} from '@seans/common/testing';
import { AccessTokenSigner } from '@seans/common/tokens';
import { AuthServiceService } from '@seans/contracts/auth';
import { CatalogServiceService, type Film, FilmKind } from '@seans/contracts/catalog';
import { RatingServiceService } from '@seans/contracts/rating';
import { UsersServiceService } from '@seans/contracts/users';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readConfig } from '../../src/config.js';
import { serviceOptions } from '../../src/gateway.module.js';

const film: Film = {
  id: '0198c1f0-0000-7000-8000-00000000f11e',
  slug: 'sintel',
  title: 'Sintel',
  year: 2010,
  durationMin: 15,
  kind: FilmKind.FILM,
  genres: [{ slug: 'animatie', name: 'Animație', filmCount: 0 }],
  rating: { votes: 10, average: 8, weighted: 7.4 },
  releaseAt: new Date('2026-12-24T18:00:00Z'),
  openLicence: true,
  releaseVersion: 1,
};
const details = {
  film,
  originalTitle: 'Sintel',
  tagline: '',
  overview: '',
  credits: [],
  externalRatings: [],
};

describe('gateway', () => {
  /** Closed at the end, the last first, also when only a part of it could be opened. */
  const opened = new AsyncDisposableStack();
  afterAll(() => opened.disposeAsync());
  const keys = createTestKeys();
  const signer = new AccessTokenSigner(keys.privateKey, 900);
  const identity = {
    accountId: '0198c1f0-0000-7000-8000-000000000001',
    sessionId: '0198c1f0-0000-7000-8000-000000000002',
    role: 'user' as const,
  };
  const bearer = (role: 'user' | 'admin' = 'user', accountId = identity.accountId) => ({
    authorization: `Bearer ${signer.sign({ ...identity, role, accountId }).token}`,
  });

  const auth: FakeHandlers<typeof AuthServiceService> = {};
  const users: FakeHandlers<typeof UsersServiceService> = {};
  const catalog: FakeHandlers<typeof CatalogServiceService> = {};
  const rating: FakeHandlers<typeof RatingServiceService> = {};
  let base: string;
  /** One instance, by its address. `TRUSTED_PROXIES` are those it lets speak for a visitor. */
  let start: (TRUSTED_PROXIES?: string) => Promise<string>;

  beforeAll(async () => {
    const fake = async <S extends GrpcService>(definition: S, handlers: FakeHandlers<S>) => {
      const service = await startFakeService(definition, handlers);
      opened.defer(service.stop);
      return service.url;
    };
    const services = {
      AUTH_URL: await fake(AuthServiceService, auth),
      USERS_URL: await fake(UsersServiceService, users),
      CATALOG_URL: await fake(CatalogServiceService, catalog),
      RATING_URL: await fake(RatingServiceService, rating),
    };
    start = async (TRUSTED_PROXIES) => {
      const port = await freePort();
      const config = readConfig({
        ...services,
        HTTP_PORT: String(port),
        REDIS_STATE_URL: testUrls.redis,
        ACCESS_PUBLIC_KEYS: keys.publicKey,
        TRUSTED_PROXIES,
      });
      const app = await createService(serviceOptions(config, testLogger));
      opened.defer(() => app.close());
      return `http://127.0.0.1:${port}/api/v1`;
    };
    base = await start();

    // How often this computer has tried a code is remembered for ten minutes, across runs.
    const redis = createRedis(testUrls.redis, 'test', testLogger);
    opened.defer(() => redis.disconnect());
    await redis.del('rl:verify:127.0.0.1');
  });
  beforeEach(() => {
    for (const handlers of [auth, users, catalog, rating] as Record<string, unknown>[]) {
      for (const name of Object.keys(handlers)) delete handlers[name];
    }
  });

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { headers });
  const send = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(`${base}${path}`, {
      method,
      headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  describe('identity', () => {
    it.each([
      ['no token', {}],
      ['garbage', { authorization: 'Bearer abc.def' }],
      [
        'a token from someone else’s key',
        {
          authorization: `Bearer ${new AccessTokenSigner(createTestKeys().privateKey, 900).sign(identity).token}`,
        },
      ],
      [
        'an expired token',
        {
          authorization: `Bearer ${signer.sign(identity, Math.floor(Date.now() / 1000) - 901).token}`,
        },
      ],
    ])('refuses %s', async (_name, headers) => {
      const response = await get('/me/watchlist', headers as Record<string, string>);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: { code: 'login_required' } });
    });

    it('takes the identity from the token, never from the request', async () => {
      let seen: Metadata | undefined;
      rating.listWatchlist = (_request, metadata) => {
        seen = metadata;
        return { filmIds: [] };
      };
      await get('/me/watchlist', {
        ...bearer(),
        'x-account-id': 'somebody-else',
        'x-role': 'admin',
      });
      expect(seen && requireIdentity(seen)).toEqual(identity);
    });

    it('reads the header as the standard says: any case, any number of spaces', async () => {
      rating.listWatchlist = () => ({ filmIds: [] });
      const token = bearer().authorization.slice('Bearer '.length);
      for (const authorization of [`bearer ${token}`, `BEARER   ${token}`]) {
        expect((await get('/me/watchlist', { authorization })).status).toBe(200);
      }
      const response = await get('/me/watchlist', { authorization: `Basic ${token}` });
      expect(response.status).toBe(401);
    });

    it('keeps the admin routes for administrators', async () => {
      catalog.publishFilm = () => ({});
      const path = `/admin/films/${film.id}/publish`;
      expect((await send('POST', path, {}, bearer())).status).toBe(403);
      expect((await send('POST', path, {}, bearer('admin'))).status).toBe(204);
    });

    it('refuses the number of a film that the services could not even be asked about', async () => {
      const tmdbIds = [603, 2 ** 31];
      const response = await send('POST', '/admin/films/import', { tmdbIds }, bearer('admin'));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: 'invalid_request', details: { field: 'tmdbIds.1' } },
      });
    });
  });

  describe('film page', () => {
    it('puts the catalogue and the ratings together, and lets a CDN keep the answer', async () => {
      catalog.getFilm = () => ({ film: details });
      rating.getFilmStats = () => ({
        stats: [
          {
            filmId: film.id,
            votes: 12,
            average: 8.5,
            weighted: 7.9,
            histogram: [0, 0, 0, 0, 0, 0, 0, 6, 6, 0],
          },
        ],
      });
      const response = await get('/films/sintel?locale=ru');
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toMatch(/^public, .*s-maxage=5/);
      expect(await response.json()).toMatchObject({
        title: 'Sintel',
        kind: 'film',
        releaseAt: '2026-12-24T18:00:00.000Z',
        rating: { votes: 12, average: 8.5 },
        histogram: [0, 0, 0, 0, 0, 0, 0, 6, 6, 0],
      });
    });

    it('opens without the rating service, with the last rating known', async () => {
      catalog.getFilm = () => ({ film: details });
      rating.getFilmStats = () => {
        throw new DomainError('UNAVAILABLE', 'x');
      };
      const response = await get('/films/sintel');
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ rating: film.rating, histogram: null });
    });

    it('does not wait for a slow rating service', async () => {
      catalog.getFilm = () => ({ film: details });
      rating.getFilmStats = () => new Promise(() => {});
      const started = Date.now();
      expect((await get('/films/sintel')).status).toBe(200);
      expect(Date.now() - started).toBeLessThan(1500);
    });

    it('lets the CDN remember that a film does not exist', async () => {
      catalog.getFilm = () => {
        throw new DomainError('NOT_FOUND', 'film_not_found');
      };
      const response = await get('/films/no-such-film');
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: { code: 'film_not_found' } });
      expect(response.headers.get('cache-control')).toMatch(/^public/);
    });

    it('does not even ask about an address that cannot be a film', async () => {
      const response = await get('/films/..%2F..%2Fetc');
      expect(response.status).toBe(400);
    });
  });

  describe('errors', () => {
    it('tells the client when to come back', async () => {
      auth.sendOtp = () => {
        throw new DomainError('RESOURCE_EXHAUSTED', 'otp_wait', { retryAfterSeconds: 42 });
      };
      const response = await send('POST', '/auth/otp', { email: 'ana@seans.test' });
      expect(response.status).toBe(429);
      expect(response.headers.get('retry-after')).toBe('42');
    });

    it('tries a read twice when the service is unreachable, then answers 503', async () => {
      let calls = 0;
      catalog.listGenres = () => {
        calls += 1;
        throw new DomainError('UNAVAILABLE', 'x');
      };
      const response = await get('/genres');
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(calls).toBe(2);
    });

    it('never tries twice what must not happen twice', async () => {
      let calls = 0;
      auth.sendOtp = () => {
        calls += 1;
        throw new DomainError('UNAVAILABLE', 'x');
      };
      expect((await send('POST', '/auth/otp', { email: 'ana@seans.test' })).status).toBe(503);
      expect(calls).toBe(1);
    });

    it('hides what went wrong inside', async () => {
      catalog.listGenres = () => {
        throw new DomainError('INTERNAL', 'password=hunter2');
      };
      const response = await get('/genres');
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('hunter2');
    });

    it('names the field that is wrong', async () => {
      const response = await send('PUT', `/films/${film.id}/vote`, { value: 11 }, bearer());
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: 'invalid_request', details: { field: 'value' } },
      });
    });

    it('refuses a two-letter search before it costs anything', async () => {
      expect((await get('/search?q=si')).status).toBe(400);
    });

    it('refuses what Postgres would not take', async () => {
      catalog.searchFilms = () => ({ films: [] });
      catalog.getProgramme = () => ({ films: [] });
      rating.putReview = () => ({ review: undefined });
      const body = { body: 'O recenzie destul de lungă\0' };
      const answers = [
        await get('/search?q=sintel%00'),
        await get('/programme?from=0000-12-01T00:00:00Z&to=0000-12-02T00:00:00Z'),
        await send('PUT', `/films/${film.id}/review`, body, bearer()),
      ];
      expect(answers.map(({ status }) => status)).toEqual([400, 400, 400]);
    });

    it('answers unknown routes in the same shape', async () => {
      const response = await get('/nothing-here');
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: { code: 'route_not_found' } });
    });
  });

  it('counts votes for each account, not for everyone behind the same address', async () => {
    rating.putVote = () => ({ countsAt: undefined });
    const vote = async (headers: Record<string, string>) =>
      (await send('PUT', `/films/${film.id}/vote`, { value: 8 }, headers)).status;
    const times = (n: number, headers: Record<string, string>) =>
      Promise.all(Array.from({ length: n }, () => vote(headers)));
    const [ana, ion] = [crypto.randomUUID(), crypto.randomUUID()].map((id) => bearer('user', id));

    // Without a token there is nothing to count: this must not use up anybody's share.
    expect(new Set(await times(70, {}))).toEqual(new Set([401]));
    expect(new Set(await times(60, ana ?? {}))).toEqual(new Set([200]));
    expect(await vote(ana ?? {})).toBe(429);
    expect(await vote(ion ?? {})).toBe(200);
  });

  describe('login', () => {
    const logInAs = async (accountId: string) => {
      auth.verifyOtp = () => ({
        accountId,
        accessToken: 'access',
        accessExpiresAt: new Date(Date.now() + 900_000),
        refreshToken: 'secret-refresh',
        refreshExpiresAt: new Date(Date.now() + 86_400_000),
        isNewAccount: true,
      });
      const response = await send('POST', '/auth/verify', { challengeId: 'c', code: '123456' });
      const cookies = response.headers.getSetCookie();
      const cookie = (name: string) => cookies.find((c) => c.startsWith(`${name}=`)) ?? '';
      return { text: await response.text(), cookie };
    };

    it('hides the refresh token in a cookie that only auth receives', async () => {
      const { text, cookie } = await logInAs(identity.accountId);
      expect(text).not.toContain('secret-refresh');
      const refresh = cookie('seans_refresh');
      for (const part of ['Path=/auth/refresh', 'HttpOnly', 'Secure', 'SameSite=Lax']) {
        expect(refresh).toContain(part);
      }
    });

    it('marks the account in a cookie that pages can read, without saying which it is', async () => {
      const markOf = async (accountId: string) => {
        const { text, cookie } = await logInAs(accountId);
        const [, mark] = /^seans_session=([\w-]{16});/.exec(cookie('seans_session')) ?? [];
        expect(cookie('seans_session')).not.toContain('HttpOnly');
        // The token says the same, so a page knows whose it is.
        expect(JSON.parse(text)).toMatchObject({ accessToken: 'access', account: mark });
        return mark;
      };
      const first = await markOf(identity.accountId);
      expect(await markOf(identity.accountId)).toBe(first);
      expect(await markOf(crypto.randomUUID())).not.toBe(first);
    });

    it('believes only our proxy about who the visitor is', async () => {
      let ip = '';
      auth.sendOtp = (request) => {
        ip = request.ip;
        return { challengeId: 'c', expiresInSeconds: 300, resendAfterSeconds: 60 };
      };
      const body = { email: 'ana@seans.test' };
      const made = { 'x-real-ip': '6.6.6.6', 'x-forwarded-for': '6.6.6.6' };
      await send('POST', '/auth/otp', body, made);
      expect(ip).toBe('127.0.0.1');

      // As Traefik says it, with another proxy in front of it.
      const behind = await start('127.0.0.1');
      await fetch(`${behind}/auth/otp`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'content-type': 'application/json',
          'x-real-ip': '9.9.9.9',
          'x-forwarded-for': '9.9.9.9, 10.0.0.5',
        },
      });
      expect(ip).toBe('9.9.9.9');
    });
  });

  it('keeps the order of the list, whatever order the catalogue answers in', async () => {
    const ids = [1, 2, 3].map((n) => `0198c1f0-0000-7000-8000-00000000000${n}`);
    rating.listWatchlist = () => ({ filmIds: ids });
    catalog.getFilmsByIds = () => ({ films: ids.toReversed().map((id) => ({ ...film, id })) });
    const response = await get('/me/watchlist', bearer());
    const { films } = (await response.json()) as { films: { id: string }[] };
    expect(films.map((f) => f.id)).toEqual(ids);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('follows one request id through every service', async () => {
    let seen: unknown;
    catalog.listGenres = (_request, metadata) => {
      seen = metadata.get('x-request-id')[0];
      return { genres: [] };
    };
    const response = await get('/genres', { 'x-request-id': 'trace-me-please' });
    expect(response.headers.get('x-request-id')).toBe('trace-me-please');
    expect(seen).toBe('trace-me-please');
  });
});
