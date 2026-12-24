import { Injectable } from '@nestjs/common';
import type { Database } from '@seans/common/db';
import { invalid, unavailable } from '@seans/common/errors';
import { parse } from '@seans/common/grpc';
import { InjectDb } from '@seans/common/infra';
import { addToOutbox } from '@seans/common/outbox';
import { and, asc, desc, eq, gte, inArray, lt, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type Credit,
  type ExternalRating,
  filmGenres,
  filmSearch,
  films,
  filmTranslations,
  genres,
  type PosterArt,
} from './schema.js';

export type Locale = 'ro' | 'ru';
export type Sort = 'rating' | 'year' | 'recent';

export interface FilmCard {
  id: string;
  slug: string;
  title: string;
  year: number;
  durationMin: number;
  kind: 'film' | 'series';
  genres: { slug: string; name: string }[];
  votes: number;
  ratingAverage: number;
  ratingWeighted: number;
  releaseAt: Date | null;
  releaseVersion: number;
  posterUrl: string | null;
  art: PosterArt | null;
  openLicence: boolean;
}

export interface FilmPage extends FilmCard {
  originalTitle: string;
  tagline: string;
  overview: string;
  credits: Credit[];
  externalRatings: ExternalRating[];
  trailerYoutubeId: string | null;
  tmdbId: number | null;
}

export interface FilmInput {
  slug: string;
  originalTitle: string;
  year: number;
  durationMin: number;
  kind: 'film' | 'series';
  genres: string[];
  translations: { locale: Locale; title: string; tagline: string; overview: string }[];
  credits: Credit[];
  externalRatings: ExternalRating[];
  posterUrl?: string | undefined;
  art?: PosterArt | undefined;
  trailerYoutubeId?: string | undefined;
  tmdbId?: number | undefined;
  openLicence: boolean;
}

/** More premieres than two months have. It only keeps the answer from growing without end. */
const PROGRAMME_LIMIT = 200;
/** Search is public and the most expensive query here: it gets a quarter of the usual time. */
const SEARCH_TIMEOUT = '500ms';
const SEARCH_SIMILARITY = 0.4;
const QUERY_CANCELED = '57014';

const isPublished = eq(films.status, 'published');

const placeSchema = { rating: z.number(), year: z.int().min(0).max(9999), recent: z.null() };

/** The order is in it as well: a place in one list says nothing about another. */
const cursorSchema = (sort: Sort) => z.tuple([z.literal(sort), placeSchema[sort], z.uuid()]);

@Injectable()
export class FilmsRepository {
  constructor(@InjectDb() private readonly db: Database) {}

  /**
   * One page after the last film seen. The cursor holds that film's position, so page 100
   * costs as much as page 1 and nothing is skipped when films are added meanwhile.
   */
  async list(options: {
    locale: Locale;
    genre?: string | undefined;
    kind?: 'film' | 'series' | undefined;
    upcomingOnly: boolean;
    sort: Sort;
    limit: number;
    cursor: string;
  }): Promise<{ films: FilmCard[]; nextCursor: string }> {
    const { locale, genre, kind, upcomingOnly, sort, limit, cursor } = options;
    const key = { rating: films.ratingWeighted, year: films.year, recent: null }[sort];
    const where: (SQL | undefined)[] = [
      isPublished,
      kind && eq(films.kind, kind),
      upcomingOnly ? gte(films.releaseAt, sql`now()`) : undefined,
      genre
        ? sql`EXISTS (SELECT 1 FROM ${filmGenres} WHERE ${filmGenres.filmId} = ${films.id} AND ${filmGenres.genre} = ${genre})`
        : undefined,
    ];
    if (cursor) {
      const [, value, id] = decodeCursor(cursor, sort);
      where.push(key ? sql`(${key}, ${films.id}) < (${value}, ${id})` : lt(films.id, id));
    }

    const rows = await this.cards(locale)
      .where(and(...where))
      .orderBy(...(key ? [desc(key)] : []), desc(films.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const hasMore = rows.length > limit && last;
    return {
      films: page,
      nextCursor: hasMore ? encodeCursor(sort, last) : '',
    };
  }

  programme(locale: Locale, from: Date, to: Date): Promise<FilmCard[]> {
    return this.cards(locale)
      .where(and(isPublished, gte(films.releaseAt, from), lt(films.releaseAt, to)))
      .orderBy(asc(films.releaseAt), asc(films.id))
      .limit(PROGRAMME_LIMIT);
  }

  byIds(locale: Locale, ids: string[]): Promise<FilmCard[]> {
    return this.cards(locale)
      .where(and(isPublished, inArray(films.id, ids)))
      .limit(ids.length);
  }

  async bySlug(locale: Locale, slug: string): Promise<FilmPage | null> {
    const [film] = await this.db
      .select({
        ...cardColumns(locale),
        originalTitle: films.originalTitle,
        tagline: sql<string>`coalesce(${filmTranslations.tagline}, '')`,
        overview: sql<string>`coalesce(${filmTranslations.overview}, '')`,
        credits: films.credits,
        externalRatings: films.externalRatings,
        trailerYoutubeId: films.trailerYoutubeId,
        tmdbId: films.tmdbId,
      })
      .from(films)
      .leftJoin(filmTranslations, translationIn(locale))
      .where(and(isPublished, eq(films.slug, slug)));
    return film ?? null;
  }

  /** Typos are forgiven in titles; people and descriptions are matched by whole words. */
  async search(locale: Locale, query: string, limit: number): Promise<FilmCard[]> {
    const text = sql`search_text(${query})`;
    const words = sql`websearch_to_tsquery('simple', ${text})`;
    const score = sql`word_similarity(${text}, ${filmSearch.titles}) * 2 + ts_rank(${filmSearch.words}, ${words})`;
    try {
      return await this.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT
          set_config('statement_timeout', ${SEARCH_TIMEOUT}, true),
          set_config('pg_trgm.word_similarity_threshold', ${String(SEARCH_SIMILARITY)}, true)`);
        return tx
          .select(cardColumns(locale))
          .from(filmSearch)
          .innerJoin(films, eq(films.id, filmSearch.filmId))
          .leftJoin(filmTranslations, translationIn(locale))
          .where(
            and(
              isPublished,
              sql`(${text} <% ${filmSearch.titles} OR ${filmSearch.words} @@ ${words})`,
            ),
          )
          .orderBy(desc(score), desc(films.ratingWeighted))
          .limit(limit);
      });
    } catch (error) {
      const { code } = ((error as Error).cause ?? error) as { code?: string };
      if (code === QUERY_CANCELED) throw unavailable('search_busy');
      throw error;
    }
  }

  genres(locale: Locale) {
    return this.db
      .select({
        slug: genres.slug,
        name: genreName(locale),
        filmCount: sql<number>`count(*)::int`,
      })
      .from(genres)
      .innerJoin(filmGenres, eq(filmGenres.genre, genres.slug))
      .innerJoin(films, and(eq(films.id, filmGenres.filmId), isPublished))
      .groupBy(genres.slug)
      .orderBy(genreName(locale));
  }

  /** The address of a film that was imported before. */
  async slugOf(tmdbId: number): Promise<string | undefined> {
    const [film] = await this.db
      .select({ slug: films.slug })
      .from(films)
      .where(eq(films.tmdbId, tmdbId));
    return film?.slug;
  }

  /**
   * The slug is the natural key: the same slug twice updates the film. All of it: what is not
   * there any more, like the poster of a film imported again, is removed here too.
   */
  async upsert(input: FilmInput): Promise<string> {
    const { slug, genres: genreSlugs, translations, ...given } = input;
    // An `undefined` would leave the old value.
    const columns = {
      ...given,
      posterUrl: given.posterUrl ?? null,
      art: given.art ?? null,
      trailerYoutubeId: given.trailerYoutubeId ?? null,
      tmdbId: given.tmdbId ?? null,
    };
    return this.db.transaction(async (tx) => {
      const known = await tx
        .select({ slug: genres.slug })
        .from(genres)
        .where(inArray(genres.slug, genreSlugs));
      if (known.length !== new Set(genreSlugs).size) {
        throw invalid('unknown_genre', { genres: genreSlugs });
      }

      const [film] = await tx
        .insert(films)
        .values({ slug, ...columns })
        .onConflictDoUpdate({ target: films.slug, set: columns })
        .returning({ id: films.id });
      if (!film) throw new Error('upsert returned no film');
      const filmId = film.id;

      await tx.delete(filmGenres).where(eq(filmGenres.filmId, filmId));
      await tx
        .insert(filmGenres)
        .values([...new Set(genreSlugs)].map((genre, position) => ({ filmId, genre, position })));
      await tx.delete(filmTranslations).where(eq(filmTranslations.filmId, filmId));
      await tx.insert(filmTranslations).values(translations.map((t) => ({ filmId, ...t })));

      const titles = [input.originalTitle, ...translations.map((t) => t.title)].join(' | ');
      const people = input.credits.map((credit) => credit.person).join(' ');
      const texts = translations.map((t) => `${t.tagline} ${t.overview}`).join(' ');
      const document = {
        titles: sql`search_text(${titles})`,
        words: sql`setweight(to_tsvector('simple', search_text(${titles})), 'A')
          || setweight(to_tsvector('simple', search_text(${people})), 'B')
          || setweight(to_tsvector('simple', search_text(${texts})), 'C')`,
      };
      await tx
        .insert(filmSearch)
        .values({ filmId, ...document })
        .onConflictDoUpdate({ target: filmSearch.filmId, set: document });
      return filmId;
    });
  }

  /** Returns the slug, or null if there is no such film. */
  async publish(filmId: string, releaseAt: Date | undefined): Promise<string | null> {
    return this.db.transaction(async (tx) => {
      const [film] = await tx
        .update(films)
        .set({
          status: 'published',
          releaseAt: releaseAt ?? null,
          releaseVersion: sql`${films.releaseVersion} + 1`,
        })
        .where(eq(films.id, filmId))
        .returning({ slug: films.slug, version: films.releaseVersion });
      if (!film) return null;
      await addToOutbox(tx, 'catalog.film.published', { filmId, releaseAt, ...film });
      return film.slug;
    });
  }

  /** Only a newer rating replaces the one we have. Returns the slug if it did. */
  async saveRating(rating: {
    filmId: string;
    votes: number;
    average: number;
    weighted: number;
    version: number;
  }): Promise<string | undefined> {
    const { filmId, votes, average, weighted, version } = rating;
    const [film] = await this.db
      .update(films)
      .set({ votes, ratingAverage: average, ratingWeighted: weighted, ratingVersion: version })
      .where(and(eq(films.id, filmId), lt(films.ratingVersion, version)))
      .returning({ slug: films.slug });
    return film?.slug;
  }

  private cards(locale: Locale) {
    return this.db
      .select(cardColumns(locale))
      .from(films)
      .leftJoin(filmTranslations, translationIn(locale))
      .$dynamic();
  }
}

const translationIn = (locale: Locale) =>
  and(eq(filmTranslations.filmId, films.id), eq(filmTranslations.locale, locale));

const genreName = (locale: Locale) => (locale === 'ru' ? genres.nameRu : genres.nameRo);

const cardColumns = (locale: Locale) => ({
  id: films.id,
  slug: films.slug,
  title: sql<string>`coalesce(${filmTranslations.title}, ${films.originalTitle})`,
  year: films.year,
  durationMin: films.durationMin,
  kind: films.kind,
  genres: sql<FilmCard['genres']>`coalesce((
    SELECT json_agg(json_build_object('slug', ${genres.slug}, 'name', ${genreName(locale)})
      ORDER BY ${filmGenres.position})
    FROM ${filmGenres} JOIN ${genres} ON ${genres.slug} = ${filmGenres.genre}
    WHERE ${filmGenres.filmId} = ${films.id}), '[]')`,
  votes: films.votes,
  ratingAverage: films.ratingAverage,
  ratingWeighted: films.ratingWeighted,
  releaseAt: films.releaseAt,
  releaseVersion: films.releaseVersion,
  posterUrl: films.posterUrl,
  art: films.art,
  openLicence: films.openLicence,
});

function encodeCursor(sort: Sort, { id, ratingWeighted, year }: FilmCard): string {
  const value = { rating: ratingWeighted, year, recent: null }[sort];
  return Buffer.from(JSON.stringify([sort, value, id])).toString('base64url');
}

function decodeCursor(cursor: string, sort: Sort) {
  try {
    const text = Buffer.from(cursor, 'base64url').toString('utf8');
    return parse(cursorSchema(sort), JSON.parse(text));
  } catch {
    throw invalid('bad_cursor');
  }
}
