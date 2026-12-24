import { type Film, type FilmDetails, FilmKind } from '@seans/contracts/catalog';
import type { FilmStats, Review } from '@seans/contracts/rating';
import type { z } from 'zod';
import type { filmDetailsSchema, filmSchema, reviewSchema } from './api.js';

/** From the internal contracts to the public API. Nothing internal leaks by accident. */

export const iso = (date: Date | undefined): string | null => date?.toISOString() ?? null;

/** For fields the contract always fills; protobuf cannot say so. */
export function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`the service left out ${what}`);
  return value;
}

export const toFilm = (film: Film): z.output<typeof filmSchema> => ({
  id: film.id,
  slug: film.slug,
  title: film.title,
  year: film.year,
  durationMin: film.durationMin,
  kind: film.kind === FilmKind.SERIES ? 'series' : 'film',
  genres: film.genres.map(({ slug, name }) => ({ slug, name })),
  rating: {
    votes: film.rating?.votes ?? 0,
    average: film.rating?.average ?? 0,
    weighted: film.rating?.weighted ?? 0,
  },
  releaseAt: iso(film.releaseAt),
  posterUrl: film.posterUrl ?? null,
  art: film.art ?? null,
  openLicence: film.openLicence,
});

export const toFilmDetails = (
  details: FilmDetails,
  stats: FilmStats | undefined,
): z.output<typeof filmDetailsSchema> => ({
  ...toFilm(required(details.film, 'the film')),
  // The rating service is the source; the catalogue's copy is a few seconds behind.
  ...(stats && {
    rating: { votes: stats.votes, average: stats.average, weighted: stats.weighted },
  }),
  originalTitle: details.originalTitle,
  tagline: details.tagline,
  overview: details.overview,
  credits: details.credits.map((credit) => ({ ...credit, character: credit.character ?? null })),
  externalRatings: details.externalRatings,
  trailerYoutubeId: details.trailerYoutubeId ?? null,
  histogram: stats?.histogram ?? null,
});

export const toReview = (
  review: Review,
  author: string | undefined,
): z.output<typeof reviewSchema> => ({
  id: review.id,
  author: author ?? null,
  body: review.body,
  vote: review.vote ?? null,
  createdAt: required(review.createdAt, 'createdAt').toISOString(),
  updatedAt: required(review.updatedAt, 'updatedAt').toISOString(),
});
