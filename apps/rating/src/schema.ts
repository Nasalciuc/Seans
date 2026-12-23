import { sql } from 'drizzle-orm';
import {
  bigserial,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

// Accounts and films belong to other services. Their ids appear here without foreign keys.

/** One vote per person and film. This is the truth; everything else is computed from it. */
export const votes = pgTable(
  'votes',
  {
    accountId: uuid().notNull(),
    filmId: uuid().notNull(),
    value: smallint().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.filmId] }),
    check('votes_value', sql`${table.value} BETWEEN 1 AND 10`),
  ],
);

/**
 * What votes changed, waiting to be added up. After a release everyone votes for the same
 * film; updating its totals at every vote would make them all queue for one row.
 */
export const voteDeltas = pgTable(
  'vote_deltas',
  {
    id: bigserial({ mode: 'bigint' }).primaryKey(),
    filmId: uuid().notNull(),
    value: smallint().notNull(),
    /** +1: one more vote of this value. -1: one less. */
    delta: smallint().notNull(),
    countsAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [index('vote_deltas_due').on(table.countsAt)],
);

export const filmStats = pgTable(
  'film_stats',
  {
    filmId: uuid().primaryKey(),
    votes: integer().notNull(),
    sum: integer().notNull(),
    /** How many people gave 1, 2, … 10. */
    histogram: integer().array().notNull(),
    changedAt: timestamp({ withTimezone: true }).notNull(),
    /** Grows with every change of the totals. */
    version: integer().notNull().default(1),
    /** The last version the broker has taken. While it is behind, there is something to announce. */
    announcedVersion: integer().notNull().default(0),
    /** When an instance last set out to announce it, whether it managed to or not. */
    announcedAt: timestamp({ withTimezone: true }).notNull().default(sql`'epoch'`),
  },
  (table) => [
    index('film_stats_to_announce')
      .on(table.announcedAt)
      .where(sql`${table.version} > ${table.announcedVersion}`),
  ],
);

/** What we were told about films. The catalogue owns them. */
export const films = pgTable('films', {
  filmId: uuid().primaryKey(),
  releaseAt: timestamp({ withTimezone: true }),
  /** When the catalogue announced it. What we asked for ourselves is older than any announcement. */
  announcedAt: timestamp({ withTimezone: true, mode: 'string' }).notNull().default(sql`'epoch'`),
});

export const reviews = pgTable(
  'reviews',
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    accountId: uuid().notNull(),
    filmId: uuid().notNull(),
    body: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('reviews_one_each').on(table.accountId, table.filmId),
    index('reviews_of_film').on(table.filmId, table.id),
  ],
);

export const watchlist = pgTable(
  'watchlist',
  {
    accountId: uuid().notNull(),
    filmId: uuid().notNull(),
    addedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.filmId] }),
    index('watchlist_by_age').on(table.accountId, table.addedAt),
  ],
);
