import createClient from 'openapi-fetch';
import type { Locale } from '@/i18n';
import { unwrap } from './error';
import type { paths } from './schema.gen';

/** Public pages are made again at most this often, in seconds. */
const REVALIDATE = 30;

/**
 * For pages, on the server. No token, ever: a page is the same for everyone, so a CDN can hold
 * it. If the gateway is down while a page is being made again, Next keeps serving the old one.
 */
const api = createClient<paths>({
  baseUrl: process.env.GATEWAY_URL ?? 'http://127.0.0.1:4000',
  fetch: (request: Request) =>
    fetch(request, { next: { revalidate: REVALIDATE }, signal: AbortSignal.timeout(5000) }),
});

type ListQuery = NonNullable<paths['/api/v1/films']['get']['parameters']['query']>;

export const getFilms = (query: ListQuery) =>
  unwrap(api.GET('/api/v1/films', { params: { query } }));

export const getProgramme = (locale: Locale, from: Date, to: Date) =>
  unwrap(
    api.GET('/api/v1/programme', {
      params: { query: { locale, from: from.toISOString(), to: to.toISOString() } },
    }),
  );

export const getGenres = (locale: Locale) =>
  unwrap(api.GET('/api/v1/genres', { params: { query: { locale } } }));

export const getFilm = (locale: Locale, slug: string) =>
  unwrap(api.GET('/api/v1/films/{slug}', { params: { path: { slug }, query: { locale } } }));

export const getReviews = (filmId: string) =>
  unwrap(
    api.GET('/api/v1/films/{id}/reviews', {
      params: { path: { id: filmId }, query: { limit: 10 } },
    }),
  );
