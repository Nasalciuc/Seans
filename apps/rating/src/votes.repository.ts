import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@seans/common/db';
import { InjectDb } from '@seans/common/infra';
import { and, gt, inArray, lt, sql } from 'drizzle-orm';
import { CONFIG, type Config } from './config.js';
import { filmStats, voteDeltas, votes } from './schema.js';

/** Any number, as long as no other job in this database uses it. */
const ADD_UP_LOCK = 7_301;
const ANNOUNCE_EVERY_SECONDS = 5;
const ANNOUNCE_BATCH = 200;

/** Ten sums: how the number of 1s, 2s, … 10s changed. */
const VOTES_PER_VALUE = sql.join(
  Array.from(
    { length: 10 },
    (_, i) => sql`coalesce(sum(delta) FILTER (WHERE value = ${sql.raw(`${i + 1}`)}), 0)::int`,
  ),
  sql`, `,
);

/**
 * For `RETURNING`: when a change counts, and not before it was really made. `now()` is only the
 * beginning of the statement, and it may have waited since then for the vote it replaces.
 */
const COUNTS_AT = sql`greatest(counts_at, clock_timestamp()) AS counts_at`;

export type Stats = typeof filmStats.$inferSelect;

@Injectable()
export class VotesRepository {
  constructor(
    @InjectDb() private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /**
   * Saves the vote and what it changed, in one statement. `old` and `new` are the row before
   * and after, so two clicks at the same moment cannot both believe they are the first vote.
   *
   * Returns when the vote starts to count, if it does not count already.
   */
  async put(accountId: string, filmId: string, value: number): Promise<Date | undefined> {
    const { rows } = await this.db.execute<{ counts_at: string }>(sql`
      WITH vote AS (
        INSERT INTO ${votes} AS mine (account_id, film_id, value, counts_at)
        VALUES (${accountId}, ${filmId}, ${value}, greatest(now(), ${this.newUntil(accountId)}))
        ON CONFLICT (account_id, film_id) DO UPDATE SET
          value = excluded.value,
          counts_at = greatest(mine.counts_at, excluded.counts_at),
          updated_at = now()
        RETURNING old.value AS before, new.value AS after, ${COUNTS_AT}
      ), changed AS (
        INSERT INTO ${voteDeltas} (film_id, value, delta, counts_at)
        SELECT ${filmId}, d.value, d.delta, counts_at
        FROM vote, LATERAL (VALUES (before, -1), (after, 1)) AS d (value, delta)
        WHERE before IS DISTINCT FROM after AND d.value IS NOT NULL
      )
      SELECT counts_at FROM vote WHERE counts_at > clock_timestamp()`);
    return rows[0] && new Date(rows[0].counts_at);
  }

  async remove(accountId: string, filmId: string): Promise<void> {
    await this.db.execute(sql`
      WITH gone AS (
        DELETE FROM ${votes} WHERE account_id = ${accountId} AND film_id = ${filmId}
        RETURNING value, ${COUNTS_AT}
      )
      INSERT INTO ${voteDeltas} (film_id, value, delta, counts_at)
      SELECT ${filmId}, value, -1, counts_at FROM gone`);
  }

  /**
   * All changes made while the account is new become due at the same moment, in one piece. An
   * account id is a UUID v7, so it carries the moment the account was created.
   */
  private newUntil(accountId: string) {
    const delay = this.config.NEW_ACCOUNT_DELAY_SECONDS;
    return sql`uuid_extract_timestamp(${accountId}::uuid) + make_interval(secs => ${delay})`;
  }

  /** Adds up what is due. One instance does it at a time; the others skip their turn. */
  async addUp(): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ mine: boolean }>(
        sql`SELECT pg_try_advisory_xact_lock(${ADD_UP_LOCK}) AS mine`,
      );
      if (!rows[0]?.mine) return;
      await tx.execute(sql`
        WITH due AS (
          DELETE FROM ${voteDeltas} WHERE counts_at <= now() RETURNING film_id, value, delta
        )
        INSERT INTO ${filmStats} AS total (film_id, votes, sum, histogram)
        SELECT film_id, sum(delta), sum(delta * value), ARRAY[${VOTES_PER_VALUE}]
        FROM due GROUP BY film_id
        ON CONFLICT (film_id) DO UPDATE SET
          votes = total.votes + excluded.votes,
          sum = total.sum + excluded.sum,
          histogram = (
            SELECT array_agg(before + change ORDER BY value)
            FROM unnest(total.histogram, excluded.histogram)
              WITH ORDINALITY AS t (before, change, value)
          ),
          version = total.version + 1`);
    });
  }

  stats(filmIds: string[]): Promise<Stats[]> {
    return this.db.select().from(filmStats).where(inArray(filmStats.filmId, filmIds));
  }

  /**
   * Films whose rating has changed since it was last announced, each at most every 5 seconds.
   * One that is taken and never marked, because the process died or the broker was away, comes
   * up again after the same 5 seconds: nothing is lost, and something may be announced twice.
   */
  takeForAnnouncement(): Promise<Stats[]> {
    const pause = sql`make_interval(secs => ${ANNOUNCE_EVERY_SECONDS})`;
    const due = this.db
      .select({ filmId: filmStats.filmId })
      .from(filmStats)
      .where(
        and(
          gt(filmStats.version, filmStats.announcedVersion),
          lt(filmStats.announcedAt, sql`now() - ${pause}`),
        ),
      )
      .orderBy(filmStats.announcedAt)
      .limit(ANNOUNCE_BATCH)
      .for('update', { skipLocked: true });
    return this.db
      .update(filmStats)
      .set({ announcedAt: sql`now()` })
      .where(inArray(filmStats.filmId, due))
      .returning();
  }

  /** The totals may have changed again since they were taken: then they stay due. */
  async markAnnounced(announced: Stats[]): Promise<void> {
    if (announced.length === 0) return;
    const ids = sql.param(announced.map((stats) => stats.filmId));
    const versions = sql.param(announced.map((stats) => stats.version));
    await this.db.execute(sql`
      UPDATE ${filmStats} AS total
      SET announced_version = greatest(total.announced_version, sent.version)
      FROM unnest(${ids}::uuid[], ${versions}::int[]) AS sent (film_id, version)
      WHERE total.film_id = sent.film_id`);
  }
}
