import type { INestApplicationContext } from '@nestjs/common';
import { DomainError } from '@seans/common/errors';
import { type Metadata, requireIdentity } from '@seans/common/grpc';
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
  const keys = createTestKeys();
  const signer = new AccessTokenSigner(keys.privateKey, 900);
  const identity = {
    accountId: '0198c1f0-0000-7000-8000-000000000001',
    sessionId: '0198c1f0-0000-7000-8000-000000000002',
    role: 'user' as const,
  };
  const bearer = (role: 'user' | 'admin' = 'user') => ({
    authorization: `Bearer ${signer.sign({ ...identity, role }).token}`,
  });

  const auth: FakeHandlers<typeof AuthServiceService> = {};
  const users: FakeHandlers<typeof UsersServiceService> = {};
  const catalog: FakeHandlers<typeof CatalogServiceService> = {};
  const rating: FakeHandlers<typeof RatingServiceService> = {};
  const fakes: { stop(): void }[] = [];
  let app: INestApplicationContext;
  let base: string;

  beforeAll(async () => {
    const started = await Promise.all([
      startFakeService(AuthServiceService, auth),
      startFakeService(UsersServiceService, users),
      startFakeService(CatalogServiceService, catalog),
      startFakeService(RatingServiceService, rating),
    ]);
    fakes.push(...started);
    const [authUrl, usersUrl, catalogUrl, ratingUrl] = started.map((fake) => fake.url);
    const port = await freePort();
    const config = readConfig({
      HTTP_PORT: String(port),
      AUTH_URL: authUrl,
      USERS_URL: usersUrl,
      CATALOG_URL: catalogUrl,
      RATING_URL: ratingUrl,
      REDIS_STATE_URL: testUrls.redis,
      ACCESS_PUBLIC_KEYS: keys.publicKey,
    });
    app = await createService(serviceOptions(config, testLogger));
    base = `http://127.0.0.1:${port}/api/v1`;
  });
  afterAll(async () => {
    await app?.close();
    for (const fake of fakes) fake.stop();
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
        { authorization: `Bearer ${signer.sign(identity, Date.now() / 1000 - 901).token}` },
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

    it('keeps the admin routes for administrators', async () => {
      catalog.publishFilm = () => ({});
      const path = `/admin/films/${film.id}/publish`;
      expect((await send('POST', path, {}, bearer())).status).toBe(403);
      expect((await send('POST', path, {}, bearer('admin'))).status).toBe(204);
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
      const response = await get('/films/sintel');
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ rating: { votes: 10 }, histogram: null });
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
        throw new Error('password=hunter2');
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

    it('answers unknown routes in the same shape', async () => {
      const response = await get('/nothing-here');
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: { code: 'route_not_found' } });
    });
  });

  describe('login', () => {
    it('hides the refresh token in a cookie that only auth receives', async () => {
      auth.verifyOtp = () => ({
        accountId: identity.accountId,
        accessToken: 'access',
        accessExpiresAt: new Date(Date.now() + 900_000),
        refreshToken: 'secret-refresh',
        refreshExpiresAt: new Date(Date.now() + 86_400_000),
        isNewAccount: true,
      });
      const response = await send('POST', '/auth/verify', { challengeId: 'c', code: '123456' });
      expect(await response.text()).not.toContain('secret-refresh');
      const cookie = response.headers.getSetCookie().find((c) => c.startsWith('seans_refresh='));
      expect(cookie).toContain('Path=/auth/refresh');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('Secure');
      expect(cookie).toContain('SameSite=Lax');
    });

    it('does not believe an address the client made up', async () => {
      let ip = '';
      auth.sendOtp = (request) => {
        ip = request.ip;
        return { challengeId: 'c', expiresInSeconds: 300, resendAfterSeconds: 60 };
      };
      const body = { email: 'ana@seans.test' };
      await send('POST', '/auth/otp', body, { 'x-forwarded-for': '6.6.6.6' });
      expect(ip).toBe('127.0.0.1');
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
