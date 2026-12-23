import { createServer, type Server } from 'node:http';
import type { INestApplicationContext } from '@nestjs/common';
import { EventBus, type EventEnvelope } from '@seans/common/events';
import { createGrpcClient, type GrpcClient } from '@seans/common/grpc';
import { createRedis } from '@seans/common/redis';
import { createService } from '@seans/common/service';
import {
  createTestDatabase,
  eventually,
  freePort,
  testLogger,
  testUrls,
  uniqueName,
} from '@seans/common/testing';
import {
  CatalogServiceService,
  FilmKind,
  FilmSort,
  type ListFilmsRequest,
  type UpsertFilmRequest,
} from '@seans/contracts/catalog';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serviceOptions } from '../../src/catalog.module.js';
import { readConfig } from '../../src/config.js';
import { slugify } from '../../src/metadata.js';

const admin = { identity: { accountId: 'a', sessionId: 's', role: 'admin' as const } };
const user = { identity: { accountId: 'u', sessionId: 's', role: 'user' as const } };

const filmInput = (over: Partial<UpsertFilmRequest> & { slug: string }): UpsertFilmRequest => ({
  originalTitle: over.slug,
  year: 2020,
  durationMin: 90,
  kind: FilmKind.FILM,
  genres: ['drama'],
  translations: [{ locale: 'ro', title: over.slug, tagline: '', overview: '' }],
  credits: [],
  externalRatings: [],
  openLicence: false,
  ...over,
});

describe('catalog', () => {
  const redis = createRedis(testUrls.redis, 'test', testLogger);
  const bus = new EventBus(testUrls.rabbitmq, uniqueName('other'), testLogger);
  const published: EventEnvelope<'catalog.film.published'>[] = [];
  const tmdbAnswers = new Map<string, { status: number; body: unknown }>();
  let tmdb: Server;
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let sql: Client;
  let app: INestApplicationContext;
  let catalog: GrpcClient<typeof CatalogServiceService>;

  beforeAll(async () => {
    database = await createTestDatabase(new URL('../../drizzle', import.meta.url).pathname);
    sql = new Client({ connectionString: database.url });
    await sql.connect();
    const [port, tmdbPort] = [await freePort(), await freePort()];
    tmdb = createServer((request, response) => {
      const id = request.url?.match(/^\/3\/movie\/(\d+)/)?.[1] ?? '';
      const answer = tmdbAnswers.get(id) ?? { status: 404, body: {} };
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answer.body));
    }).listen(tmdbPort);
    await bus.subscribe({
      'catalog.film.published': async (event) => {
        published.push(event);
      },
    });
    const config = readConfig({
      GRPC_PORT: String(port),
      DATABASE_URL: database.url,
      REDIS_CACHE_URL: testUrls.redis,
      RABBITMQ_URL: testUrls.rabbitmq,
      TMDB_TOKEN: 'test',
      TMDB_API_URL: `http://127.0.0.1:${tmdbPort}/3`,
    });
    await redis.flushdb();
    app = await createService(serviceOptions(config, testLogger));
    catalog = createGrpcClient(CatalogServiceService, `127.0.0.1:${port}`);
  });
  afterAll(async () => {
    catalog?.close();
    await app?.close();
    await bus.close();
    tmdb.close();
    redis.disconnect();
    await sql.end();
    await database.drop();
  });

  const add = async (over: Partial<UpsertFilmRequest> & { slug: string }, releaseAt?: Date) => {
    const { filmId } = await catalog.upsertFilm(filmInput(over), admin);
    await catalog.publishFilm({ filmId, releaseAt }, admin);
    return filmId;
  };
  const list = (over: Partial<ListFilmsRequest> = {}) =>
    catalog.listFilms({
      locale: 'ro',
      upcomingOnly: false,
      sort: FilmSort.RATING,
      limit: 100,
      cursor: '',
      ...over,
    });
  const search = async (query: string, locale = 'ro') => {
    const { films } = await catalog.searchFilms({ locale, query, limit: 20 });
    return films.map((film) => film.slug);
  };

  describe('writing', () => {
    it('is for administrators only', async () => {
      await expect(catalog.upsertFilm(filmInput({ slug: 'x' }), user)).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      });
      await expect(catalog.upsertFilm(filmInput({ slug: 'x' }))).rejects.toMatchObject({
        code: 'UNAUTHENTICATED',
      });
    });

    it('updates the film with the same slug, and the page shows it at once', async () => {
      const slug = 'de-doua-ori';
      const first = await add({ slug });
      expect((await catalog.getFilm({ locale: 'ro', slug })).film?.film?.year).toBe(2020);
      const again = await catalog.upsertFilm(filmInput({ slug, year: 2021 }), admin);
      expect(again.filmId).toBe(first);
      expect((await catalog.getFilm({ locale: 'ro', slug })).film?.film?.year).toBe(2021);
    });

    it('hides a film until it is published, then tells everyone', async () => {
      const slug = 'in-pregatire';
      const { filmId } = await catalog.upsertFilm(filmInput({ slug }), admin);
      await expect(catalog.getFilm({ locale: 'ro', slug })).rejects.toMatchObject({
        reason: 'film_not_found',
      });
      const releaseAt = new Date('2027-02-01T18:00:00Z');
      await catalog.publishFilm({ filmId, releaseAt }, admin);
      expect((await catalog.getFilm({ locale: 'ro', slug })).film?.film?.releaseAt).toEqual(
        releaseAt,
      );
      await eventually(async () =>
        expect(published.find((e) => e.data.filmId === filmId)?.data).toEqual({
          filmId,
          slug,
          releaseAt,
        }),
      );
    });

    it('counts a new film in its genre at once, even if the list was just read', async () => {
      const count = async () => {
        const { genres } = await catalog.listGenres({ locale: 'ro' });
        return genres.find((genre) => genre.slug === 'muzical')?.filmCount ?? 0;
      };
      expect(await count()).toBe(0);
      await add({ slug: 'primul-muzical', genres: ['muzical'] });
      expect(await count()).toBe(1);
    });

    it('refuses a genre that does not exist', async () => {
      const film = filmInput({ slug: 'x', genres: ['drama', 'inventat'] });
      await expect(catalog.upsertFilm(film, admin)).rejects.toMatchObject({
        reason: 'unknown_genre',
      });
    });
  });

  describe('reading', () => {
    it('answers in the language asked for, and falls back to the original title', async () => {
      await add({
        slug: 'podul',
        originalTitle: 'The Bridge',
        genres: ['sf', 'drama'],
        translations: [{ locale: 'ru', title: 'Мост', tagline: 'Т', overview: 'О' }],
      });
      const ru = (await catalog.getFilm({ locale: 'ru', slug: 'podul' })).film;
      expect(ru?.film?.title).toBe('Мост');
      expect(ru?.film?.genres.map((g) => g.name)).toEqual(['Фантастика', 'Драма']);
      const ro = (await catalog.getFilm({ locale: 'ro', slug: 'podul' })).film;
      expect(ro?.film?.title).toBe('The Bridge');
    });

    it('pages through everything, without gaps or repeats, while films are being added', async () => {
      for (let i = 0; i < 25; i++) await add({ slug: `pagina-${i}`, genres: ['western'] });
      await sql.query(
        "UPDATE films SET rating_weighted = (length(slug) % 3)::float8 / 3 WHERE slug LIKE 'pagina-%'",
      );
      const seen: string[] = [];
      let cursor = '';
      do {
        const page = await list({ genre: 'western', limit: 7, cursor });
        seen.push(...page.films.map((film) => film.slug));
        cursor = page.nextCursor;
        if (seen.length === 7) await add({ slug: 'venit-intre-timp', genres: ['western'] });
      } while (cursor);
      const original = seen.filter((slug) => slug.startsWith('pagina-'));
      expect(original).toHaveLength(25);
      expect(new Set(original).size).toBe(25);
    });

    it('refuses a cursor someone made up', async () => {
      await expect(list({ cursor: 'eyJhIjoxfQ' })).rejects.toMatchObject({ reason: 'bad_cursor' });
    });

    it('shows the programme in order, and only what is inside the window', async () => {
      const day = (n: number) => new Date(Date.UTC(2027, 5, n, 18));
      await add({ slug: 'program-3' }, day(3));
      await add({ slug: 'program-1' }, day(1));
      await add({ slug: 'program-9' }, day(9));
      const { films } = await catalog.getProgramme({ locale: 'ro', from: day(1), to: day(9) });
      expect(films.map((film) => film.slug)).toEqual(['program-1', 'program-3']);
    });

    it('takes a newer rating and ignores an older one that arrives late', async () => {
      const filmId = await add({ slug: 'votat' });
      const rating = (votes: number) => ({ filmId, votes, average: 8, weighted: 7 });
      const at = (seconds: number) => ({ occurredAt: new Date(Date.now() + seconds * 1000) });
      await bus.publish('rating.film.updated', rating(20), at(0));
      await bus.publish('rating.film.updated', rating(10), at(-60));
      await eventually(async () => {
        const { films } = await catalog.getFilmsByIds({ locale: 'ro', ids: [filmId] });
        expect(films[0]?.rating?.votes).toBe(20);
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const { films } = await catalog.getFilmsByIds({ locale: 'ro', ids: [filmId] });
      expect(films[0]?.rating?.votes).toBe(20);
    });
  });

  describe('search', () => {
    beforeAll(async () => {
      await add({
        slug: 'sarpele-de-argint',
        originalTitle: 'The Silver Snake',
        translations: [
          {
            locale: 'ro',
            title: 'Șarpele de argint',
            tagline: '',
            overview: 'O insulă și un far.',
          },
          { locale: 'ru', title: 'Серебряный змей', tagline: '', overview: 'Остров и маяк.' },
        ],
        credits: [{ person: 'Ileana Țurcanu', role: 'director' }],
      });
    });

    it.each([
      ['fără diacritice', 'sarpele'],
      ['cu greșeli', 'sarpelle de argnt'],
      ['doar începutul', 'șarp'],
      ['în rusă', 'серебряный'],
      ['în original', 'silver snake'],
      ['după regizor', 'turcanu'],
      ['după descriere', 'insula far'],
    ])('finds a film %s', async (_name, query) => {
      expect(await search(query)).toContain('sarpele-de-argint');
    });

    it('puts the title before a mention in a description', async () => {
      await add({
        slug: 'far',
        translations: [{ locale: 'ro', title: 'Farul', tagline: '', overview: '' }],
      });
      expect((await search('farul'))[0]).toBe('far');
    });

    it('treats the query as text, not as a query language', async () => {
      await expect(search(`'' = " | & ! :* (`)).resolves.toEqual([]);
    });
  });

  describe('import', () => {
    const movie = {
      id: 77,
      original_title: 'Lumina de nord',
      title: 'Northern Light',
      overview: 'English text',
      tagline: '',
      release_date: '2019-05-04',
      runtime: 101,
      poster_path: '/p.jpg',
      vote_average: 7.1,
      vote_count: 900,
      genres: [{ id: 878 }, { id: 999_999 }],
      credits: {
        cast: [{ name: 'Ana Rusu', character: 'Mira' }],
        crew: [
          { name: 'Ion Pop', job: 'Director' },
          { name: 'X', job: 'Gaffer' },
        ],
      },
      videos: { results: [{ site: 'YouTube', type: 'Trailer', key: 'abcdefghijk' }] },
      translations: {
        translations: [{ iso_639_1: 'ro', data: { title: 'Lumina nordului', overview: 'Text' } }],
      },
    };

    it('brings a film with its translations, and one failure does not stop the rest', async () => {
      tmdbAnswers.set('77', { status: 200, body: movie });
      tmdbAnswers.set('78', { status: 200, body: { ...movie, id: 78, runtime: 0 } });
      const { results } = await catalog.importFromTmdb({ tmdbIds: [78, 404, 77] }, admin);
      expect(results.map((r) => r.error)).toEqual([
        'tmdb_film_incomplete',
        'tmdb_film_not_found',
        undefined,
      ]);
      const filmId = results[2]?.filmId ?? '';
      await catalog.publishFilm({ filmId }, admin);
      const { film } = await catalog.getFilm({ locale: 'ro', slug: 'northern-light-77' });
      expect(film).toMatchObject({
        overview: 'Text',
        trailerYoutubeId: 'abcdefghijk',
        externalRatings: [{ source: 'tmdb', value: 7.1, votes: 900 }],
        credits: [
          { person: 'Ion Pop', role: 'director' },
          { person: 'Ana Rusu', role: 'actor', character: 'Mira' },
        ],
      });
      expect(film?.film).toMatchObject({ title: 'Lumina nordului', year: 2019, durationMin: 101 });
      const ru = await catalog.getFilm({ locale: 'ru', slug: 'northern-light-77' });
      expect(ru.film?.film?.title).toBe('Northern Light');
    });

    it.each([
      ['Amélie & Ștefan!', 'amelie-stefan'],
      ['---', 'film'],
      ['Мост', 'film'],
    ])('turns %j into an address', (title, expected) => expect(slugify(title)).toBe(expected));
  });

  // Last: it fills the table, so that reading all of it would show.
  it('reads a page of films, not the whole table', async () => {
    await sql.query(`
      INSERT INTO films (slug, original_title, year, duration_min, status, rating_weighted, release_at)
      SELECT 'plin-' || n, 'Film ' || n, 1950 + n % 75, 90, 'published', random() * 10,
             now() + n * interval '1 minute'
      FROM generate_series(1, 20000) AS n`);
    await sql.query(`
      INSERT INTO film_search (film_id, titles, words)
      SELECT id, search_text(original_title), to_tsvector('simple', search_text(original_title))
      FROM films WHERE slug LIKE 'plin-%'`);
    await sql.query('ANALYZE');
    await sql.query('SELECT pg_stat_force_next_flush()');

    const rowsRead = async () => {
      const { rows } = await sql.query(`
        SELECT sum(seq_tup_read + idx_tup_fetch)::int AS count FROM pg_stat_user_tables
        WHERE relname IN ('films', 'film_search', 'film_translations')`);
      return rows[0].count as number;
    };
    // A connection reports what it read at most once a second, when its next query ends.
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      await catalog.getFilmsByIds({ locale: 'ro', ids: [crypto.randomUUID()] });
    };

    await settle();
    const before = await rowsRead();
    for (const sort of [FilmSort.RATING, FilmSort.YEAR, FilmSort.RECENT]) {
      const first = await list({ sort, limit: 24 });
      const second = await list({ sort, limit: 24, cursor: first.nextCursor });
      expect(second.films).toHaveLength(24);
    }
    const soon = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await catalog.getProgramme({ locale: 'ro', from: new Date(), to: soon });
    await catalog.getFilm({ locale: 'ro', slug: 'plin-7' });
    expect(await search('serebriannyi far turcanu')).toBeDefined();
    await settle();
    expect((await rowsRead()) - before).toBeLessThan(2000);
  });
});
