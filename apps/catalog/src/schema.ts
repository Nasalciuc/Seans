import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

export { outbox } from '@seans/common/outbox';

export const filmKind = pgEnum('film_kind', ['film', 'series']);
export const filmStatus = pgEnum('film_status', ['draft', 'published']);

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

export interface Credit {
  person: string;
  role: string;
  character?: string | undefined;
}
export interface ExternalRating {
  source: string;
  value: number;
  votes: number;
}
export interface PosterArt {
  background: string;
  ink: string;
  accent: string;
  motif: string;
}

export const films = pgTable(
  'films',
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    slug: text().notNull().unique(),
    originalTitle: text().notNull(),
    kind: filmKind().notNull().default('film'),
    year: smallint().notNull(),
    durationMin: smallint().notNull(),
    posterUrl: text(),
    trailerYoutubeId: text(),
    tmdbId: integer().unique(),
    openLicence: boolean().notNull().default(false),

    // Read and written as a whole, never searched inside. That is what JSON columns are for.
    art: jsonb().$type<PosterArt>(),
    credits: jsonb().$type<Credit[]>().notNull().default([]),
    externalRatings: jsonb().$type<ExternalRating[]>().notNull().default([]),

    status: filmStatus().notNull().default('draft'),
    releaseAt: timestamp({ withTimezone: true }),
    /** Grows every time the film is published, for example with another date. */
    releaseVersion: integer().notNull().default(0),

    // A copy of what the rating service says, so that lists can be sorted here.
    votes: integer().notNull().default(0),
    ratingAverage: doublePrecision().notNull().default(0),
    ratingWeighted: doublePrecision().notNull().default(0),
    ratingVersion: integer().notNull().default(0),

    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => {
    const published = sql`${table.status} = 'published'`;
    return [
      // Lists run from high to low: Postgres reads these backwards.
      index('films_by_rating').on(table.ratingWeighted, table.id).where(published),
      index('films_by_year').on(table.year, table.id).where(published),
      index('films_by_age').on(table.id).where(published),
      index('films_by_release').on(table.releaseAt, table.id).where(published),
    ];
  },
);

export const filmTranslations = pgTable(
  'film_translations',
  {
    filmId: uuid()
      .notNull()
      .references(() => films.id, { onDelete: 'cascade' }),
    locale: text().notNull(),
    title: text().notNull(),
    tagline: text().notNull().default(''),
    overview: text().notNull().default(''),
  },
  (table) => [primaryKey({ columns: [table.filmId, table.locale] })],
);

export const genres = pgTable('genres', {
  slug: text().primaryKey(),
  nameRo: text().notNull(),
  nameRu: text().notNull(),
});

export const filmGenres = pgTable(
  'film_genres',
  {
    filmId: uuid()
      .notNull()
      .references(() => films.id, { onDelete: 'cascade' }),
    genre: text()
      .notNull()
      .references(() => genres.slug),
    position: smallint().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.filmId, table.genre] }),
    index('film_genres_by_genre').on(table.genre, table.filmId),
  ],
);

/** Everything a film can be found by, in every language, lowercase and without accents. */
export const filmSearch = pgTable(
  'film_search',
  {
    filmId: uuid()
      .primaryKey()
      .references(() => films.id, { onDelete: 'cascade' }),
    /** Titles only, compared letter by letter: this one forgives typos. */
    titles: text().notNull(),
    /** Titles, people and descriptions, compared word by word. */
    words: tsvector().notNull(),
  },
  (table) => [
    index('film_search_titles').using('gin', table.titles.op('gin_trgm_ops')),
    index('film_search_words').using('gin', table.words),
  ],
);
