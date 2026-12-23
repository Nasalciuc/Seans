import { randomBytes } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import { EventBus, type EventEnvelope } from '@seans/common/events';
import { createGrpcClient, type GrpcClient } from '@seans/common/grpc';
import { createService } from '@seans/common/service';
import {
  createTestDatabase,
  eventually,
  type FakeHandlers,
  freePort,
  startFakeService,
  testLogger,
  testUrls,
  uniqueName,
} from '@seans/common/testing';
import { CatalogServiceService, type Film, FilmKind } from '@seans/contracts/catalog';
import { RatingServiceService } from '@seans/contracts/rating';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
});

describe('rating', () => {
  const bus = new EventBus(testUrls.rabbitmq, uniqueName('catalog'), testLogger);
  const announced: EventEnvelope<'rating.film.updated'>[] = [];
  const missing = new Set<string>();
  const releases = new Map<string, Date>();
  let questions = 0;
  const catalog: FakeHandlers<typeof CatalogServiceService> = {
    getFilmsByIds: ({ ids }) => {
      questions += 1;
      return {
        films: ids
          .filter((id) => !missing.has(id))
          .map((id) => ({ ...film(id), releaseAt: releases.get(id) })),
      };
    },
  };
  let fake: Awaited<ReturnType<typeof startFakeService>>;
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let sql: Client;
  let app: INestApplicationContext;
  let rating: GrpcClient<typeof RatingServiceService>;

  beforeAll(async () => {
    database = await createTestDatabase(new URL('../../drizzle', import.meta.url).pathname);
    sql = new Client({ connectionString: database.url });
    await sql.connect();
    fake = await startFakeService(CatalogServiceService, catalog);
    await bus.subscribe({
      'rating.film.updated': async (event) => {
        announced.push(event);
      },
    });
    const port = await freePort();
    const config = readConfig({
      GRPC_PORT: String(port),
      DATABASE_URL: database.url,
      RABBITMQ_URL: testUrls.rabbitmq,
      CATALOG_URL: fake.url,
    });
    app = await createService(serviceOptions(config, testLogger));
    rating = createGrpcClient(RatingServiceService, `127.0.0.1:${port}`);
  });
  afterAll(async () => {
    rating?.close();
    await app?.close();
    await bus.close();
    fake.stop();
    await sql.end();
    await database.drop();
  });

  const statsOf = async (filmId: string) =>
    (await rating.getFilmStats({ filmIds: [filmId] })).stats[0];

  describe('votes', () => {
    it('counts 10,000 votes arriving at once exactly, double clicks included', async () => {
      const filmId = crypto.randomUUID();
      const voters = Array.from({ length: 5000 }, () => person());
      const clicks = voters.flatMap((who, i) => [
        { who, value: (i % 10) + 1 },
        { who, value: ((i * 7) % 10) + 1 },
      ]);
      const votes = app.get(VotesRepository);
      const started = Date.now();
      // Adding up runs all the while, from several places, as it would on several instances.
      let voting = true;
      const adders = [1, 2, 3].map(async () => {
        while (voting) await votes.addUp();
      });
      await Promise.all(
        Array.from({ length: 100 }, async (_, lane) => {
          for (let i = lane; i < clicks.length; i += 100) {
            const click = clicks[i];
            if (click) await rating.putVote({ filmId, value: click.value }, click.who);
          }
        }),
      );
      voting = false;
      await Promise.all(adders);
      await votes.addUp();
      const seconds = (Date.now() - started) / 1000;

      const { rows } = await sql.query(
        'SELECT value, count(*)::int AS n FROM votes WHERE film_id = $1 GROUP BY value',
        [filmId],
      );
      const truth = Array.from(
        { length: 10 },
        (_, i) => rows.find((r) => r.value === i + 1)?.n ?? 0,
      );
      const stats = await statsOf(filmId);
      expect(stats?.votes).toBe(5000);
      expect(stats?.histogram).toEqual(truth);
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

    it('saves the vote of a new account and counts it when the account is an hour old', async () => {
      const filmId = crypto.randomUUID();
      const born = Date.now() - HOUR_MS + 3000;
      const newcomer = person(bornAt(born));
      const { countsAt } = await rating.putVote({ filmId, value: 3 }, newcomer);
      expect(countsAt?.getTime()).toBe(born + HOUR_MS);
      await rating.putVote({ filmId, value: 9 }, newcomer);
      expect((await rating.getMyFilmState({ filmId }, newcomer)).vote).toBe(9);
      await app.get(VotesRepository).addUp();
      expect((await statsOf(filmId))?.votes).toBe(0);
      await eventually(
        async () => expect(await statsOf(filmId)).toMatchObject({ votes: 1, average: 9 }),
        6000,
      );
    }, 10_000);

    it('tells the catalogue, but not at every vote', async () => {
      const filmId = crypto.randomUUID();
      const heard = () => announced.filter((event) => event.data.filmId === filmId);
      await rating.putVote({ filmId, value: 10 }, person());
      await eventually(async () => expect(heard()).toHaveLength(1));
      for (let i = 0; i < 5; i++) {
        await rating.putVote({ filmId, value: 10 }, person());
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      expect(heard()).toHaveLength(1);
      await eventually(async () => expect(heard().at(-1)?.data.votes).toBe(6), 8000);
      expect(heard()).toHaveLength(2);
      const last = heard().at(-1)?.data;
      expect(last?.average).toBe(10);
      expect(last?.weighted).toBeCloseTo((6 * 10 + 65) / 16, 10);
    }, 15_000);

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

    it('opens when the film comes out, not before', async () => {
      const filmId = crypto.randomUUID();
      const ana = person();
      releases.set(filmId, new Date(Date.now() + 1500));
      const early = { code: 'FAILED_PRECONDITION', reason: 'film_not_released' };
      const body = 'Am văzut doar trailerul, dar tot am o părere.';
      await expect(rating.putVote({ filmId, value: 10 }, ana)).rejects.toMatchObject(early);
      await expect(rating.putReview({ filmId, body }, ana)).rejects.toMatchObject(early);
      await expect(rating.addToWatchlist({ filmId }, ana)).resolves.toBeDefined();
      await eventually(() => rating.putVote({ filmId, value: 10 }, ana));
    });

    it.each([0, 11, 5.5])('refuses %d', async (value) => {
      await expect(
        rating.putVote({ filmId: crypto.randomUUID(), value }, person()),
      ).rejects.toThrow();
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
