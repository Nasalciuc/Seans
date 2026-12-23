import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@seans/common/db';
import { InjectDb } from '@seans/common/infra';
import { inArray, sql } from 'drizzle-orm';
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
   * Returns when the vote starts to count.
   */
  async put(accountId: string, filmId: string, value: number): Promise<Date> {
    const { rows } = await this.db.execute<{ counts_at: string }>(sql`
      WITH vote AS (
        INSERT INTO ${votes} (account_id, film_id, value) VALUES (${accountId}, ${filmId}, ${value})
        ON CONFLICT (account_id, film_id)
          DO UPDATE SET value = excluded.value, updated_at = now()
        RETURNING old.value AS before, new.value AS after
      ), changed AS (
        INSERT INTO ${voteDeltas} (film_id, value, delta, counts_at)
        SELECT ${filmId}, d.value, d.delta, ${this.countsAt(accountId)}
        FROM vote, LATERAL (VALUES (before, -1), (after, 1)) AS d (value, delta)
        WHERE before IS DISTINCT FROM after AND d.value IS NOT NULL
      )
      SELECT ${this.countsAt(accountId)} AS counts_at`);
    return new Date(rows[0]?.counts_at ?? Date.now());
  }

  async remove(accountId: string, filmId: string): Promise<void> {
    await this.db.execute(sql`
      WITH gone AS (
        DELETE FROM ${votes} WHERE account_id = ${accountId} AND film_id = ${filmId}
        RETURNING value
      )
      INSERT INTO ${voteDeltas} (film_id, value, delta, counts_at)
      SELECT ${filmId}, value, -1, ${this.countsAt(accountId)} FROM gone`);
  }

  /**
   * An account id is a UUID v7, so it carries the moment the account was created. All changes
   * made while the account is new become due at the same moment, in one piece.
   */
  private countsAt(accountId: string) {
    const delay = this.config.NEW_ACCOUNT_DELAY_SECONDS;
    return sql`greatest(now(), uuid_extract_timestamp(${accountId}::uuid) + make_interval(secs => ${delay}))`;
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
        INSERT INTO ${filmStats} AS total (film_id, votes, sum, histogram, changed_at)
        SELECT film_id, sum(delta), sum(delta * value), ARRAY[${VOTES_PER_VALUE}], now()
        FROM due GROUP BY film_id
        ON CONFLICT (film_id) DO UPDATE SET
          votes = total.votes + excluded.votes,
          sum = total.sum + excluded.sum,
          histogram = (
            SELECT array_agg(before + change ORDER BY value)
            FROM unnest(total.histogram, excluded.histogram)
              WITH ORDINALITY AS t (before, change, value)
          ),
          changed_at = excluded.changed_at`);
    });
  }

  stats(filmIds: string[]): Promise<Stats[]> {
    return this.db.select().from(filmStats).where(inArray(filmStats.filmId, filmIds));
  }

  /** Films whose rating changed since it was last announced, each at most every 5 seconds. */
  async takeForAnnouncement(): Promise<Stats[]> {
    return this.db
      .update(filmStats)
      .set({ announcedAt: sql`now()` })
      .where(
        inArray(
          filmStats.filmId,
          this.db
            .select({ filmId: filmStats.filmId })
            .from(filmStats)
            .where(
              sql`${filmStats.changedAt} > ${filmStats.announcedAt}
                AND ${filmStats.announcedAt} < now() - make_interval(secs => ${ANNOUNCE_EVERY_SECONDS})`,
            )
            .limit(ANNOUNCE_BATCH)
            .for('update', { skipLocked: true }),
        ),
      )
      .returning();
  }

  async announceAgain(filmIds: string[]): Promise<void> {
    await this.db
      .update(filmStats)
      .set({ announcedAt: sql`'epoch'` })
      .where(inArray(filmStats.filmId, filmIds));
  }
}
