import createClient from 'openapi-fetch';
import type { Locale } from '@/i18n';
import { unwrap } from './error';
import type { paths } from './schema.gen';
import type { Film } from './types';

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

/**
 * Every film of a list, page after page. In the order in which they were added, the only one
 * that never changes: in any other, a film could move past the page that is being read.
 */
export async function getEveryFilm(query: Pick<ListQuery, 'locale' | 'upcoming'>) {
  const films: Film[] = [];
  let cursor: string | undefined;
  do {
    const page = await getFilms({ ...query, sort: 'recent', limit: 60, cursor });
    films.push(...page.films);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return films;
}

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
