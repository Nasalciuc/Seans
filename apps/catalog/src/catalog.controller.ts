import { type GrpcHandlers, type Metadata, parse, requireAdmin } from '@seans/common/grpc';
import { GrpcController } from '@seans/common/grpc-server';
import {
  CatalogServiceService,
  type Film,
  FilmKind,
  FilmSort,
  type GetFilmRequest,
  type GetFilmsByIdsRequest,
  type GetProgrammeRequest,
  type ImportFromTmdbRequest,
  type ListFilmsRequest,
  type ListGenresRequest,
  type PublishFilmRequest,
  type SearchFilmsRequest,
  type UpsertFilmRequest,
} from '@seans/contracts/catalog';
import { z } from 'zod';
import { type FilmCard, FilmsRepository } from './films.repository.js';
import { FilmsService } from './films.service.js';

const locale = z.enum(['ro', 'ru']).catch('ro');
const slug = z
  .string()
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
// A value that a newer client knows and we do not is refused, not guessed.
const kind = z
  .enum(FilmKind)
  .exclude(['UNRECOGNIZED'])
  .transform((value) => (value === FilmKind.SERIES ? 'series' : 'film'));
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const listSchema = z.object({
  locale,
  genre: slug.optional(),
  kind: kind.optional(),
  upcomingOnly: z.boolean(),
  sort: z
    .enum(FilmSort)
    .exclude(['UNRECOGNIZED'])
    .transform((value) => {
      if (value === FilmSort.YEAR) return 'year';
      return value === FilmSort.RECENT ? 'recent' : 'rating';
    }),
  limit: z.int().min(1).max(100),
  cursor: z.string().max(200),
});

const searchSchema = z.object({
  locale,
  query: z.string().trim().min(3).max(80),
  limit: z.int().min(1).max(20),
});

const programmeSchema = z.object({ locale, from: z.date(), to: z.date() });
const byIdsSchema = z.object({ locale, ids: z.array(z.uuid()).max(500) });

const upsertSchema = z.object({
  slug,
  originalTitle: z.string().min(1).max(200),
  year: z.int().min(1888).max(2100),
  durationMin: z.int().min(1).max(1000),
  kind,
  genres: z.array(slug).min(1).max(6),
  translations: z
    .array(
      z.object({
        locale: z.enum(['ro', 'ru']),
        title: z.string().min(1).max(200),
        tagline: z.string().max(300),
        overview: z.string().max(5000),
      }),
    )
    .min(1)
    .refine(
      (list) => new Set(list.map(({ locale }) => locale)).size === list.length,
      'one translation for each language',
    ),
  credits: z
    .array(
      z.object({
        person: z.string().min(1).max(120),
        role: z.enum(['director', 'actor', 'writer', 'composer']),
        character: z.string().max(200).optional(),
      }),
    )
    .max(40),
  externalRatings: z
    .array(
      z.object({
        source: z.string().max(20),
        value: z.number().min(0).max(10),
        votes: z.int().min(0),
      }),
    )
    .max(5),
  // The only place the content policy of the site lets pictures come from.
  posterUrl: z.url({ protocol: /^https$/, hostname: /^image\.tmdb\.org$/ }).optional(),
  art: z
    .object({ background: colour, ink: colour, accent: colour, motif: z.string().max(20) })
    .optional(),
  trailerYoutubeId: z
    .string()
    .regex(/^[\w-]{11}$/)
    .optional(),
  tmdbId: z.int().positive().optional(),
  openLicence: z.boolean(),
});

@GrpcController('CatalogService', CatalogServiceService)
export class CatalogController implements GrpcHandlers<typeof CatalogServiceService> {
  constructor(
    private readonly service: FilmsService,
    private readonly films: FilmsRepository,
  ) {}

  async listFilms(request: ListFilmsRequest) {
    const page = await this.service.list(parse(listSchema, request));
    return { films: page.films.map(toFilm), nextCursor: page.nextCursor };
  }

  async searchFilms(request: SearchFilmsRequest) {
    const { locale, query, limit } = parse(searchSchema, request);
    return { films: (await this.films.search(locale, query, limit)).map(toFilm) };
  }

  async getFilm(request: GetFilmRequest) {
    const film = await this.service.film(parse(locale, request.locale), parse(slug, request.slug));
    return {
      film: {
        film: toFilm(film),
        originalTitle: film.originalTitle,
        tagline: film.tagline,
        overview: film.overview,
        credits: film.credits,
        externalRatings: film.externalRatings,
        trailerYoutubeId: film.trailerYoutubeId ?? undefined,
        tmdbId: film.tmdbId ?? undefined,
      },
    };
  }

  async getFilmsByIds(request: GetFilmsByIdsRequest) {
    const { locale, ids } = parse(byIdsSchema, request);
    if (ids.length === 0) return { films: [] };
    return { films: (await this.films.byIds(locale, ids)).map(toFilm) };
  }

  async getProgramme(request: GetProgrammeRequest) {
    const { locale, from, to } = parse(programmeSchema, request);
    return { films: (await this.films.programme(locale, from, to)).map(toFilm) };
  }

  async listGenres(request: ListGenresRequest) {
    return { genres: await this.service.genres(parse(locale, request.locale)) };
  }

  async upsertFilm(request: UpsertFilmRequest, metadata: Metadata) {
    requireAdmin(metadata);
    return { filmId: await this.service.upsert(parse(upsertSchema, request)) };
  }

  async publishFilm(request: PublishFilmRequest, metadata: Metadata) {
    requireAdmin(metadata);
    await this.service.publish(parse(z.uuid(), request.filmId), request.releaseAt);
    return {};
  }

  async importFromTmdb(request: ImportFromTmdbRequest, metadata: Metadata) {
    requireAdmin(metadata);
    const ids = parse(z.array(z.int().positive()).min(1).max(20), request.tmdbIds);
    return { results: await this.service.import(ids) };
  }
}

const toFilm = (film: FilmCard): Film => ({
  id: film.id,
  slug: film.slug,
  title: film.title,
  year: film.year,
  durationMin: film.durationMin,
  kind: film.kind === 'series' ? FilmKind.SERIES : FilmKind.FILM,
  genres: film.genres.map((genre) => ({ ...genre, filmCount: 0 })),
  rating: { votes: film.votes, average: film.ratingAverage, weighted: film.ratingWeighted },
  releaseAt: film.releaseAt ?? undefined,
  releaseVersion: film.releaseVersion,
  posterUrl: film.posterUrl ?? undefined,
  art: film.art ?? undefined,
  openLicence: film.openLicence,
});
