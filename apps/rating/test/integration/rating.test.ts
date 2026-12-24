import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { INestApplicationContext } from '@nestjs/common';
import { EventBus, type EventEnvelope } from '@seans/common/events';
import { createGrpcClient, type GrpcClient } from '@seans/common/grpc';
import { createService } from '@seans/common/service';
import {
  createTestBroker,
  createTestDatabase,
  deliver,
  eventually,
  type FakeHandlers,
  freePort,
  startFakeService,
  testLogger,
} from '@seans/common/testing';
import { CatalogServiceService, type Film, FilmKind } from '@seans/contracts/catalog';
import { RatingServiceService } from '@seans/contracts/rating';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { readConfig } from '../../src/config.js';
import { serviceOptions } from '../../src/rating.module.js';
import { VotesRepository } from '../../src/votes.repository.js';

const HOUR_MS = 60 * 60 * 1000;

/** A UUID v7, which carries the moment it was made. */
const bornAt = (time: number) => {
  const hex = time.toString(16).padStart(12, '0') + randomBytes(10).toString('hex');
  const version = `7${hex.slice(13, 16)}`;
  const variant = `8${hex.slice(17, 20)}`;
  return [hex.slice(0, 8), hex.slice(8, 12), version, variant, hex.slice(20, 32)].join('-');
};
const person = (accountId = bornAt(Date.now() - 48 * HOUR_MS)) => ({
  identity: { accountId, sessionId: 's', role: 'user' as const },
});

const film = (id: string): Film => ({
  id,
  slug: 'film',
  title: 'Film',
  year: 2020,
  durationMin: 90,
  kind: FilmKind.FILM,
  genres: [],
  rating: undefined,
  openLicence: false,
  releaseVersion: 1,
});
const days = () => ({
  lastHour: new Date(Date.now() - HOUR_MS),
  tomorrow: new Date(Date.now() + 24 * HOUR_MS),
});

describe('rating', () => {
  /** Closed at the end, the last first, also when only a part of it could be opened. */
  const opened = new AsyncDisposableStack();
  afterAll(() => opened.disposeAsync());
  const announced: EventEnvelope<'rating.film.updated'>[] = [];
  const missing = new Set<string>();
  const releases = new Map<string, Partial<Film>>();
  let questions = 0;
  const catalog: FakeHandlers<typeof CatalogServiceService> = {
    getFilmsByIds: ({ ids }) => {
      questions += 1;
      return {
        films: ids
          .filter((id) => !missing.has(id))
          .map((id) => ({ ...film(id), ...releases.get(id) })),
      };
    },
  };
  let fake: Awaited<ReturnType<typeof startFakeService>>;
  /** Of the catalogue. */
  let bus: EventBus;
  let sql: Client;
  let settings: Record<string, string>;
  let app: INestApplicationContext;
  let rating: GrpcClient<typeof RatingServiceService>;

  beforeAll(async () => {
    const broker = await createTestBroker();
    opened.defer(broker.drop);
    bus = new EventBus(broker.url, 'catalog', testLogger);
    opened.defer(() => bus.close());
    const migrations = fileURLToPath(new URL('../../drizzle', import.meta.url));
    const database = await createTestDatabase(migrations);
    opened.defer(database.drop);
    sql = new Client({ connectionString: database.url });
    opened.defer(() => sql.end());
    await sql.connect();
    fake = await startFakeService(CatalogServiceService, catalog);
    opened.defer(fake.stop);
    await bus.subscribe({
      'rating.film.updated': async (event) => {
        announced.push(event);
      },
    });
    settings = {
      GRPC_PORT: String(await freePort()),
      DATABASE_URL: database.url,
      RABBITMQ_URL: broker.url,
      CATALOG_URL: fake.url,
    };
    app = await start();
    opened.defer(() => app.close());
    rating = createGrpcClient(RatingServiceService, `127.0.0.1:${settings.GRPC_PORT}`);
    opened.defer(() => rating.close());
  });

  const start = (changes = {}) =>
    createService(serviceOptions(readConfig({ ...settings, ...changes }), testLogger));

  const statsOf = async (filmId: string) =>
    (await rating.getFilmStats({ filmIds: [filmId] })).stats[0];
  /** What the catalogue says when it publishes a film, once more if the date has changed. */
  const announce = (filmId: string, releaseAt: Date, version: number) =>
    deliver(bus, 'rating', 'catalog.film.published', { filmId, slug: 'film', releaseAt, version });

  describe('votes', () => {
    it('counts 10,000 votes exactly, a hundred at a time and double clicks included', async () => {
      const filmId = crypto.randomUUID();
      const voters = Array.from({ length: 5000 }, () => person());
      const clicks = voters.flatMap((who, i) => [
        { who, value: (i % 10) + 1 },
        { who, value: ((i * 7) % 10) + 1 },
      ]);
      const votes = app.get(VotesRepository);
      const started = Date.now();
      let voting = true;
      const lanes = Array.from({ length: 100 }, async (_, lane) => {
        for (let i = lane; voting && i < clicks.length; i += 100) {
          const click = clicks[i];
          if (click) await rating.putVote({ filmId, value: click.value }, click.who);
        }
      });
      // Adding up runs all the while, from several places, as it would on several instances.
      const adders = [1, 2, 3].map(async () => {
        while (voting) await votes.addUp();
      });
      // The first failure stops everybody, and none is left at work behind the next test.
      const allVoted = Promise.all(lanes).finally(() => {
        voting = false;
      });
      const ends = await Promise.allSettled([allVoted, ...lanes, ...adders]);
      expect(ends.filter(({ status }) => status === 'rejected')).toEqual([]);
      const { rows } = await sql.query(
        'SELECT value, count(*)::int AS n FROM votes WHERE film_id = $1 GROUP BY value',
        [filmId],
      );
      const truth = Array.from(
        { length: 10 },
        (_, i) => rows.find((r) => r.value === i + 1)?.n ?? 0,
      );
      // The service adds up on its own as well, and may be in the middle of it. The number of
      // votes is right before the last changes of mind are counted, so it is not enough.
      const stats = await eventually(async () => {
        await votes.addUp();
        const latest = await statsOf(filmId);
        expect(latest?.histogram).toEqual(truth);
        return latest;
      });
      const seconds = (Date.now() - started) / 1000;
      expect(stats?.votes).toBe(5000);
      const sum = truth.reduce((total, n, i) => total + n * (i + 1), 0);
      expect(stats?.average).toBeCloseTo(sum / 5000, 10);
      process.stdout.write(`      ${Math.round(clicks.length / seconds)} votes per second\n`);
    }, 60_000);

    it('follows a vote that is changed, then taken back', async () => {
      const [filmId, ana, ion] = [crypto.randomUUID(), person(), person()];
      await rating.putVote({ filmId, value: 4 }, ana);
      await rating.putVote({ filmId, value: 8 }, ion);
      await eventually(async () => expect((await statsOf(filmId))?.average).toBe(6));
      await rating.putVote({ filmId, value: 10 }, ana);
      await eventually(async () => expect((await statsOf(filmId))?.average).toBe(9));
      await rating.deleteVote({ filmId }, ana);
      await rating.deleteVote({ filmId }, ana);
      await eventually(async () =>
        expect(await statsOf(filmId)).toMatchObject({ votes: 1, average: 8 }),
      );
    });

    it('finds a film however its number is written', async () => {
      const filmId = crypto.randomUUID();
      const { countsAt } = await rating.putVote({ filmId, value: 7 }, person());
      expect(countsAt, 'the account is old enough').toBeUndefined();
      await eventually(async () => expect((await statsOf(filmId.toUpperCase()))?.votes).toBe(1));
    });

    it('answers for a film nobody voted for', async () => {
      const filmId = crypto.randomUUID();
      const nothing = Array<number>(10).fill(0);
      expect(await statsOf(filmId)).toEqual({
        filmId,
        votes: 0,
        average: 0,
        weighted: 0,
        histogram: nothing,
      });
    });

    it('tells a new account when its vote will count', async () => {
      const [filmId, born] = [crypto.randomUUID(), Date.now()];
      const { countsAt } = await rating.putVote({ filmId, value: 3 }, person(bornAt(born)));
      expect(countsAt?.getTime()).toBe(born + HOUR_MS);
    });

    it('promises no moment that has passed while the vote was waiting', async () => {
      // Not later: a statement that waits for two seconds is cut short.
      const grownUp = Date.now() + 1500;
      const [filmId, accountId] = [crypto.randomUUID(), bornAt(grownUp - HOUR_MS)];
      // Another vote of the same person is being saved. This one has to wait for it, and the
      // account comes of age in the meantime.
      let answered: Promise<unknown> | undefined;
      await sql.query('BEGIN');
      onTestFinished(async () => {
        await sql.query('ROLLBACK');
        await answered;
      });
      await sql.query('INSERT INTO votes (account_id, film_id, value) VALUES ($1, $2, 4)', [
        accountId,
        filmId,
      ]);
      await sql.query(
        'INSERT INTO vote_deltas (film_id, value, delta, counts_at) VALUES ($1, 4, 1, now())',
        [filmId],
      );
      const answer = rating.putVote({ filmId, value: 8 }, person(accountId));
      answered = answer.catch(() => {});
      await eventually(async () => {
        const { rowCount } = await sql.query(`SELECT FROM pg_locks
          WHERE NOT granted AND transactionid = pg_current_xact_id()::xid`);
        expect(rowCount).toBe(1);
      });
      expect(Date.now(), 'it began to wait too late').toBeLessThan(grownUp);
      await sleep(grownUp - Date.now() + 50);
      await sql.query('COMMIT');
      expect((await answer).countsAt).toBeUndefined();
    });

    it('saves the vote of a new account and counts it when the account is an hour old', async () => {
      const filmId = crypto.randomUUID();
      const born = Date.now() - HOUR_MS + 3000;
      const newcomer = person(bornAt(born));
      const first = await rating.putVote({ filmId, value: 3 }, newcomer);
      expect(first.countsAt, 'saved too late to wait for anything').toBeDefined();
      await rating.putVote({ filmId, value: 9 }, newcomer);
      expect((await rating.getMyFilmState({ filmId }, newcomer)).vote).toBe(9);
      await app.get(VotesRepository).addUp();
      await eventually(
        async () => expect(await statsOf(filmId)).toMatchObject({ votes: 1, average: 9 }),
        6000,
      );
      expect(Date.now()).toBeGreaterThanOrEqual(born + HOUR_MS);
    });

    it('takes back no vote before it is counted, also when new accounts wait less', async () => {
      const [filmId, born] = [crypto.randomUUID(), Date.now()];
      const [ana, ion] = [bornAt(born), bornAt(born)];
      for (const who of [ana, ion]) await rating.putVote({ filmId, value: 3 }, person(who));
      const GRPC_PORT = String(await freePort());
      const restarted = await start({ GRPC_PORT, NEW_ACCOUNT_DELAY_SECONDS: '0' });
      onTestFinished(() => restarted.close());
      const votes = restarted.get(VotesRepository);
      expect((await votes.put(ana, filmId, 9))?.getTime()).toBe(born + HOUR_MS);
      await votes.remove(ion, filmId);
      await votes.put(bornAt(born), filmId, 7);
      const onlyTheLast = { votes: 1, histogram: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0] };
      await eventually(async () => expect(await statsOf(filmId)).toMatchObject(onlyTheLast));
    });

    it('tells the catalogue, but not at every vote', async () => {
      const filmId = crypto.randomUUID();
      const heard = () => announced.filter((event) => event.data.filmId === filmId);
      const takenAt = async () => {
        const saved = 'SELECT announced_at FROM film_stats WHERE film_id = $1';
        return (await sql.query(saved, [filmId])).rows[0].announced_at.getTime() as number;
      };
      await rating.putVote({ filmId, value: 10 }, person());
      await eventually(async () => expect(heard()).toHaveLength(1));
      const firstTime = await takenAt();
      for (let i = 0; i < 5; i++) {
        await rating.putVote({ filmId, value: 10 }, person());
        await sleep(300);
      }
      await eventually(async () => expect(heard().at(-1)?.data.votes).toBe(6), 8000);
      expect((await takenAt()) - firstTime).toBeGreaterThanOrEqual(5000);
      const [first, last] = [heard()[0]?.data, heard().at(-1)?.data];
      expect(last?.version).toBeGreaterThan(first?.version ?? 0);
      expect(last?.average).toBe(10);
      expect(last?.weighted).toBeCloseTo((6 * 10 + 65) / 16, 10);
    });

    it('announces again what nobody confirmed, and what changed in the meantime', async () => {
      // What is left when an instance stops between taking a rating and announcing it, and when
      // new votes were added up while an older total was on its way.
      const [abandoned, overtaken] = [crypto.randomUUID(), crypto.randomUUID()];
      await sql.query(
        `INSERT INTO film_stats (film_id, votes, sum, histogram, announced_at, version, announced_version)
         SELECT id, 2, 14, '{0,0,0,0,0,0,2,0,0,0}', now(), version, version - 1
         FROM (VALUES ($1::uuid, 1), ($2::uuid, 7)) AS left_behind (id, version)`,
        [abandoned, overtaken],
      );
      const heard = () => announced.map((event) => event.data.filmId);
      await eventually(
        async () => expect(heard()).toEqual(expect.arrayContaining([abandoned, overtaken])),
        9000,
      );
      const settled = () =>
        sql.query(
          'SELECT FROM film_stats WHERE film_id = ANY($1) AND announced_version = version',
          [[abandoned, overtaken]],
        );
      await eventually(async () => expect((await settled()).rowCount).toBe(2));
    });

    it('needs a film that exists, and asks the catalogue about it once', async () => {
      const [filmId, ghost] = [crypto.randomUUID(), crypto.randomUUID()];
      missing.add(ghost);
      await expect(rating.putVote({ filmId: ghost, value: 5 }, person())).rejects.toMatchObject({
        reason: 'film_not_found',
      });
      questions = 0;
      for (let i = 0; i < 10; i++) await rating.putVote({ filmId, value: 5 }, person());
      expect(questions).toBe(1);
    });

    it('saves nothing for a caller that has given up meanwhile', async () => {
      const [filmId, ana] = [crypto.randomUUID(), person()];
      const { getFilmsByIds } = catalog;
      onTestFinished(() => void Object.assign(catalog, { getFilmsByIds }));
      const answered: Promise<unknown>[] = [];
      catalog.getFilmsByIds = () => {
        const answer = sleep(600).then(() => ({ films: [film(filmId)] }));
        answered.push(answer);
        return answer;
      };
      const impatient = { ...ana, deadlineMs: 200 };
      const body = 'Trimisă de două ori, fiindcă prima dată nu a răspuns nimeni.';
      const calls = [
        rating.putVote({ filmId, value: 3 }, impatient),
        rating.putReview({ filmId, body }, impatient),
        rating.addToWatchlist({ filmId }, impatient),
      ];
      const gaveUp = { reason: 'service_timeout' };
      await Promise.all(calls.map((call) => expect(call).rejects.toMatchObject(gaveUp)));
      expect(answered).toHaveLength(3);
      await Promise.all(answered);
      await sleep(300);
      const nothing = { vote: undefined, inWatchlist: false, review: undefined };
      await expect(rating.getMyFilmState({ filmId }, ana)).resolves.toMatchObject(nothing);
    });

    it('opens when the film comes out, not before', async () => {
      const filmId = crypto.randomUUID();
      const ana = person();
      const { tomorrow } = days();
      releases.set(filmId, { releaseAt: tomorrow });
      const early = { code: 'FAILED_PRECONDITION', reason: 'film_not_released' };
      const body = 'Am văzut doar trailerul, dar tot am o părere.';
      await expect(rating.putVote({ filmId, value: 10 }, ana)).rejects.toMatchObject(early);
      await expect(rating.putReview({ filmId, body }, ana)).rejects.toMatchObject(early);
      await expect(rating.addToWatchlist({ filmId }, ana)).resolves.toBeDefined();

      vi.setSystemTime(tomorrow);
      onTestFinished(() => void vi.useRealTimers());
      await expect(rating.putVote({ filmId, value: 10 }, ana)).resolves.toBeDefined();
    });

    it('follows a release that is put off, whatever order the news comes in', async () => {
      const filmId = crypto.randomUUID();
      const ana = person();
      const { lastHour, tomorrow } = days();
      releases.set(filmId, { releaseAt: lastHour, releaseVersion: 1 });
      await rating.putVote({ filmId, value: 10 }, ana);

      await announce(filmId, tomorrow, 3);
      await announce(filmId, lastHour, 2);
      await expect(rating.putVote({ filmId, value: 9 }, ana)).rejects.toMatchObject({
        reason: 'film_not_released',
        details: { releaseAt: tomorrow.toISOString() },
      });
    });

    it('does not go back when an answer is followed by news from before it', async () => {
      const filmId = crypto.randomUUID();
      const { lastHour, tomorrow } = days();
      releases.set(filmId, { releaseAt: tomorrow, releaseVersion: 2 });
      const early = { reason: 'film_not_released' };
      await expect(rating.putVote({ filmId, value: 9 }, person())).rejects.toMatchObject(early);
      await announce(filmId, lastHour, 1);
      await expect(rating.putVote({ filmId, value: 9 }, person())).rejects.toMatchObject(early);
    });

    it('hears it from the table when another instance was the one to be told', async () => {
      const filmId = crypto.randomUUID();
      await rating.putVote({ filmId, value: 10 }, person());
      await sql.query(`UPDATE films SET release_at = now() + interval '1 day' WHERE film_id = $1`, [
        filmId,
      ]);
      await expect(rating.putVote({ filmId, value: 10 }, person())).rejects.toMatchObject({
        reason: 'film_not_released',
      });
    });

    it.each([
      ['that the film is out', [{ releaseAt: days().lastHour, releaseVersion: 1 }]],
      ['that there is no such film', []],
    ])('believes an announcement that comes while the catalogue still says %s', async (_, out) => {
      const filmId = crypto.randomUUID();
      const { getFilmsByIds } = catalog;
      onTestFinished(() => void Object.assign(catalog, { getFilmsByIds }));
      catalog.getFilmsByIds = async () => {
        await announce(filmId, days().tomorrow, 2);
        return { films: out.map((release) => ({ ...film(filmId), ...release })) };
      };
      await expect(rating.putVote({ filmId, value: 10 }, person())).rejects.toMatchObject({
        reason: 'film_not_released',
      });
    });

    it.each([0, 11])('refuses %d', async (value) => {
      const filmId = crypto.randomUUID();
      await expect(rating.putVote({ filmId, value }, person())).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        details: { field: 'value' },
      });
    });
  });

  describe('reviews', () => {
    const text = (n: number) => `Recenzia numărul ${n}, destul de lungă.`;

    it('keeps one per person, with the vote next to it', async () => {
      const [filmId, ana] = [crypto.randomUUID(), person()];
      await rating.putReview({ filmId, body: text(1) }, ana);
      await rating.putVote({ filmId, value: 7 }, ana);
      await rating.putReview({ filmId, body: `  ${text(2)}  ` }, ana);
      const { reviews } = await rating.listReviews({ filmId, limit: 10, cursor: '' });
      expect(reviews).toHaveLength(1);
      expect(reviews[0]).toMatchObject({
        body: text(2),
        vote: 7,
        authorId: ana.identity.accountId,
      });
      await rating.deleteReview({ filmId }, ana);
      expect((await rating.listReviews({ filmId, limit: 10, cursor: '' })).reviews).toEqual([]);
    });

    it('lists the newest first, page by page', async () => {
      const filmId = crypto.randomUUID();
      for (let i = 0; i < 7; i++) await rating.putReview({ filmId, body: text(i) }, person());
      const seen: string[] = [];
      let cursor = '';
      do {
        const page = await rating.listReviews({ filmId, limit: 3, cursor });
        seen.push(...page.reviews.map((review) => review.body));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toEqual([6, 5, 4, 3, 2, 1, 0].map(text));
    });
  });

  it('keeps the list of films to see, newest first', async () => {
    const [ana, first, second] = [person(), crypto.randomUUID(), crypto.randomUUID()];
    await rating.addToWatchlist({ filmId: first }, ana);
    await rating.addToWatchlist({ filmId: second }, ana);
    await rating.addToWatchlist({ filmId: first }, ana);
    expect((await rating.listWatchlist({}, ana)).filmIds).toEqual([second, first]);
    expect((await rating.getMyFilmState({ filmId: first }, ana)).inWatchlist).toBe(true);
    await rating.removeFromWatchlist({ filmId: first }, ana);
    expect((await rating.listWatchlist({}, ana)).filmIds).toEqual([second]);
  });

  it('never takes more films than the list can show, and never refuses one it has', async () => {
    const ana = person();
    await sql.query(
      `INSERT INTO watchlist (account_id, film_id)
       SELECT $1, gen_random_uuid() FROM generate_series(1, 499)`,
      [ana.identity.accountId],
    );
    const films = Array.from({ length: 8 }, () => crypto.randomUUID());
    const answers = await Promise.allSettled(
      films.map((filmId) => rating.addToWatchlist({ filmId }, ana)),
    );
    const refused = answers.flatMap((a) => (a.status === 'rejected' ? [a.reason.reason] : []));
    expect(refused).toEqual(Array(7).fill('watchlist_full'));
    expect((await rating.listWatchlist({}, ana)).filmIds).toHaveLength(500);

    const added = films[answers.findIndex((a) => a.status === 'fulfilled')] ?? '';
    await expect(rating.addToWatchlist({ filmId: added }, ana)).resolves.toBeDefined();
  });

  // Last: it stops the catalogue.
  it('lets people vote for a known film while the catalogue is down', async () => {
    const filmId = crypto.randomUUID();
    await rating.putVote({ filmId, value: 6 }, person());
    fake.stop();
    await expect(rating.putVote({ filmId, value: 6 }, person())).resolves.toBeDefined();
    await expect(
      rating.putVote({ filmId: crypto.randomUUID(), value: 6 }, person()),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});
