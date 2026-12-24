import { createServer, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { INestApplicationContext } from '@nestjs/common';
import { EventBus, type EventEnvelope } from '@seans/common/events';
import { createGrpcClient, type GrpcClient } from '@seans/common/grpc';
import { createRedis } from '@seans/common/redis';
import { createService } from '@seans/common/service';
import {
  createTestBroker,
  createTestDatabase,
  deliver,
  eventually,
  freePort,
  testLogger,
  testUrls,
} from '@seans/common/testing';
import {
  CatalogServiceService,
  FilmKind,
  FilmSort,
  type ListFilmsRequest,
  type UpsertFilmRequest,
} from '@seans/contracts/catalog';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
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

type Answer = (response: ServerResponse) => void;
const json =
  (body: unknown, status = 200): Answer =>
  (response) =>
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

describe('catalog', () => {
  /** Closed at the end, the last first, also when only a part of it could be opened. */
  const opened = new AsyncDisposableStack();
  afterAll(() => opened.disposeAsync());
  const redis = createRedis(testUrls.redis, 'test', testLogger);
  opened.defer(() => redis.disconnect());
  const published: EventEnvelope<'catalog.film.published'>[] = [];
  const tmdbAnswers = new Map<string, Answer>();
  /** Of another service. */
  let bus: EventBus;
  let sql: Client;
  let app: INestApplicationContext;
  let catalog: GrpcClient<typeof CatalogServiceService>;

  beforeAll(async () => {
    const broker = await createTestBroker();
    opened.defer(broker.drop);
    bus = new EventBus(broker.url, 'other', testLogger);
    opened.defer(() => bus.close());
    const migrations = fileURLToPath(new URL('../../drizzle', import.meta.url));
    const database = await createTestDatabase(migrations);
    opened.defer(database.drop);
    sql = new Client({ connectionString: database.url });
    opened.defer(() => sql.end());
    await sql.connect();
    const [port, tmdbPort] = [await freePort(), await freePort()];
    const tmdb = createServer((request, response) => {
      const id = request.url?.match(/^\/3\/movie\/(\d+)/)?.[1] ?? '';
      const answer = tmdbAnswers.get(id) ?? json({}, 404);
      answer(response);
    }).listen(tmdbPort);
    opened.defer(() => void tmdb.close());
    await bus.subscribe({
      'catalog.film.published': async (event) => {
        published.push(event);
      },
    });
    const config = readConfig({
      GRPC_PORT: String(port),
      DATABASE_URL: database.url,
      REDIS_CACHE_URL: testUrls.redis,
      RABBITMQ_URL: broker.url,
      TMDB_TOKEN: 'test',
      TMDB_API_URL: `http://127.0.0.1:${tmdbPort}/3`,
    });
    await redis.flushdb();
    app = await createService(serviceOptions(config, testLogger));
    opened.defer(() => app.close());
    catalog = createGrpcClient(CatalogServiceService, `127.0.0.1:${port}`);
    opened.defer(() => catalog.close());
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

    it('removes what an updated film no longer has', async () => {
      const slug = 'doar-text';
      const posterUrl = 'https://image.tmdb.org/t/p/w780/a.jpg';
      await add({ slug, posterUrl, trailerYoutubeId: 'aaaaaaaaaaa' });
      const read = async () => (await catalog.getFilm({ locale: 'ro', slug })).film;
      expect(await read()).toMatchObject({ film: { posterUrl }, trailerYoutubeId: 'aaaaaaaaaaa' });
      await catalog.upsertFilm(filmInput({ slug }), admin);
      const film = await read();
      expect([film?.film?.posterUrl, film?.trailerYoutubeId]).toEqual([undefined, undefined]);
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
      const told = () => published.map(({ data }) => data).filter((film) => film.filmId === filmId);
      const first = { filmId, slug, releaseAt, version: 1 };
      await eventually(async () => expect(told()).toEqual([first]));

      // Another date is newer than the first one, in what it tells and in what it answers.
      const later = new Date('2027-03-01T18:00:00Z');
      await catalog.publishFilm({ filmId, releaseAt: later }, admin);
      const second = { ...first, releaseAt: later, version: 2 };
      await eventually(async () => expect(told()).toEqual([first, second]));
      const { films } = await catalog.getFilmsByIds({ locale: 'ro', ids: [filmId] });
      expect(films).toMatchObject([{ releaseAt: later, releaseVersion: 2 }]);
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

    it('shows a new film in the lists at once, even if they were just read', async () => {
      const slugs = async () => (await list({ genre: 'istoric' })).films.map((film) => film.slug);
      expect(await slugs()).toEqual([]);
      await add({ slug: 'primul-istoric', genres: ['istoric'] });
      expect(await slugs()).toEqual(['primul-istoric']);
    });

    it('refuses two texts in the same language, and what it does not know', async () => {
      const text = { locale: 'ro', title: 'T', tagline: '', overview: '' };
      const twice = filmInput({ slug: 'x', translations: [text, text] });
      await expect(catalog.upsertFilm(twice, admin)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        details: { field: 'translations' },
      });
      const unheardOf = filmInput({ slug: 'x', kind: FilmKind.UNRECOGNIZED });
      await expect(catalog.upsertFilm(unheardOf, admin)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        details: { field: 'kind' },
      });
    });

    it('refuses a poster that the site would not be allowed to show', async () => {
      const film = (posterUrl: string) => filmInput({ slug: 'x', posterUrl });
      for (const url of ['https://posters.example.org/x.jpg', 'http://image.tmdb.org/x.jpg']) {
        await expect(catalog.upsertFilm(film(url), admin)).rejects.toMatchObject({
          code: 'INVALID_ARGUMENT',
          details: { field: 'posterUrl' },
        });
      }
      await catalog.upsertFilm(film('https://image.tmdb.org/t/p/w500/x.jpg'), admin);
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

    it('refuses a cursor someone made up, or one from a list in another order', async () => {
      const refused = { reason: 'bad_cursor' };
      await expect(list({ cursor: 'eyJhIjoxfQ' })).rejects.toMatchObject(refused);
      for (const year of [2020.5, 70_000]) {
        const cursor = Buffer.from(JSON.stringify(['year', year, crypto.randomUUID()])).toString(
          'base64url',
        );
        await expect(list({ sort: FilmSort.YEAR, cursor })).rejects.toMatchObject(refused);
      }

      for (const slug of ['alta-ordine-1', 'alta-ordine-2']) await add({ slug });
      const orders = [FilmSort.RATING, FilmSort.YEAR, FilmSort.RECENT];
      for (const sort of orders) {
        const { nextCursor: cursor } = await list({ sort, limit: 1 });
        expect((await list({ sort, limit: 1, cursor })).films).toHaveLength(1);
        for (const other of orders.filter((order) => order !== sort)) {
          await expect(list({ sort: other, cursor })).rejects.toMatchObject(refused);
        }
      }
    });

    it('takes a film off the list of those to come as soon as it is out', async () => {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const filmId = await add({ slug: 'chiar-acum' }, tomorrow);
      const ahead = async () => (await list({ upcomingOnly: true })).films.map(({ id }) => id);
      expect(await ahead()).toContain(filmId);
      // The list is in the cache now, from before the premiere, and in this process it is over.
      vi.setSystemTime(tomorrow);
      onTestFinished(() => void vi.useRealTimers());
      expect(await ahead()).not.toContain(filmId);
    });

    it('shows the programme in order, and only what is inside the window', async () => {
      // So far ahead that no film of another test can get in between.
      const day = (n: number) => new Date(Date.UTC(2099, 5, n, 18));
      await add({ slug: 'program-3' }, day(3));
      await add({ slug: 'program-1' }, day(1));
      await add({ slug: 'program-9' }, day(9));
      const { films } = await catalog.getProgramme({ locale: 'ro', from: day(1), to: day(9) });
      expect(films.map((film) => film.slug)).toEqual(['program-1', 'program-3']);
    });

    it('takes a newer rating and ignores an older one that arrives late', async () => {
      const filmId = await add({ slug: 'votat' });
      const votesOnPage = async () =>
        (await catalog.getFilm({ locale: 'ro', slug: 'votat' })).film?.film?.rating?.votes;
      // Its page is in the cache from now on.
      expect(await votesOnPage()).toBe(0);
      const rating = { filmId, average: 8, weighted: 7 };
      await deliver(bus, 'catalog', 'rating.film.updated', { ...rating, votes: 20, version: 2 });
      expect(await votesOnPage()).toBe(20);
      await deliver(bus, 'catalog', 'rating.film.updated', { ...rating, votes: 10, version: 1 });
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
      const named = (title: string, overview: string) => [
        { locale: 'ro', title, tagline: '', overview },
      ];
      await add({ slug: 'far', translations: named('Farul', '') });
      await add({ slug: 'pescari', translations: named('Pescarii', 'Trei frați și farul lor.') });
      expect(await search('farul')).toEqual(['far', 'pescari']);

      const { rows } = await sql.query(`
        SELECT words::text FROM film_search JOIN films ON id = film_id
        WHERE slug IN ('far', 'pescari') ORDER BY slug`);
      expect(rows[0].words).toMatch(/'farul':\d+A/);
      expect(rows[1].words).toMatch(/'farul':\d+C/);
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
      tmdbAnswers.set('77', json(movie));
      tmdbAnswers.set('78', json({ ...movie, id: 78, runtime: 0 }));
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

    it('falls back to the original title, not to nothing', async () => {
      const untitled = { ...movie, id: 88, title: '', translations: { translations: [] } };
      tmdbAnswers.set('88', json(untitled));
      const { results } = await catalog.importFromTmdb({ tmdbIds: [88] }, admin);
      await catalog.publishFilm({ filmId: results[0]?.filmId ?? '' }, admin);
      for (const locale of ['ro', 'ru']) {
        const { film } = await catalog.getFilm({ locale, slug: 'lumina-de-nord-88' });
        expect(film?.film?.title).toBe('Lumina de nord');
      }
    });

    it('keeps the address of a film that changes its title there', async () => {
      tmdbAnswers.set('90', json({ ...movie, id: 90, title: 'Working Title' }));
      const first = await catalog.importFromTmdb({ tmdbIds: [90] }, admin);
      tmdbAnswers.set('90', json({ ...movie, id: 90, title: 'Final Title' }));
      const second = await catalog.importFromTmdb({ tmdbIds: [90] }, admin);
      expect(second).toEqual(first);
      await catalog.publishFilm({ filmId: first.results[0]?.filmId ?? '' }, admin);
      const { film } = await catalog.getFilm({ locale: 'ru', slug: 'working-title-90' });
      expect(film?.film?.title).toBe('Final Title');
    });

    it('tells a bad answer from no answer', async () => {
      tmdbAnswers.set('91', (response) => response.end('<html>Maintenance</html>'));
      tmdbAnswers.set('92', (response) => {
        response.writeHead(200, { 'content-length': 1000 }).write('{"id": 92,');
        setTimeout(() => response.destroy(), 50);
      });
      const { results } = await catalog.importFromTmdb({ tmdbIds: [91, 92] }, admin);
      expect(results.map((r) => r.error)).toEqual(['tmdb_film_incomplete', 'tmdb_unavailable']);
    });

    it('brings twenty films from a slow TMDB before the gateway stops waiting', async () => {
      const ids = Array.from({ length: 20 }, (_, i) => 1000 + i);
      for (const id of ids) {
        const answer = json({ ...movie, id });
        tmdbAnswers.set(String(id), (response) => setTimeout(() => answer(response), 300));
      }
      const started = Date.now();
      const { results } = await catalog.importFromTmdb(
        { tmdbIds: ids },
        {
          ...admin,
          deadlineMs: 15_000,
        },
      );
      expect(results.map((r) => [r.tmdbId, r.error])).toEqual(ids.map((id) => [id, undefined]));
      // One after another they would take 6 seconds, and with 5 seconds each, 100.
      expect(Date.now() - started).toBeLessThan(3000);
    });

    it.each([
      ['Amélie & Ștefan!', 'amelie-stefan'],
      ['---', 'film'],
      ['Мост', 'film'],
    ])('turns %j into an address', (title, expected) => expect(slugify(title)).toBe(expected));
  });

  // Last: it fills the table, so that reading all of it would show.
  it('reads a page of films, not the whole table', async () => {
    const translations = [{ locale: 'ro', title: 'Muntele de sticlă', tagline: '', overview: '' }];
    await add({ slug: 'muntele-de-sticla', translations });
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
    expect(await search('muntelle de stcla')).toContain('muntele-de-sticla');
    await settle();
    expect((await rowsRead()) - before).toBeLessThan(2000);
  });
});
