import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '@seans/common/errors';
import { z } from 'zod';
import { CONFIG, type Config } from './config.js';
import type { FilmInput, Locale } from './films.repository.js';

/** Where film descriptions come from. TMDB today; the rest of the service does not know. */
export abstract class MetadataProvider {
  abstract film(externalId: number): Promise<FilmInput>;
}

const IMAGES = 'https://image.tmdb.org/t/p/w500';
const TIMEOUT_MS = 5000;
const CAST_SHOWN = 8;
const LOCALES: Locale[] = ['ro', 'ru'];

/** TMDB's genre numbers and our slugs. */
const GENRES: Record<number, string> = {
  12: 'aventura',
  14: 'fantastic',
  16: 'animatie',
  18: 'drama',
  27: 'groaza',
  28: 'actiune',
  35: 'comedie',
  36: 'istoric',
  37: 'western',
  53: 'thriller',
  80: 'crima',
  99: 'documentar',
  878: 'sf',
  9648: 'mister',
  10402: 'muzical',
  10749: 'romantic',
  10751: 'familie',
  10752: 'razboi',
};

/** Only the fields we use. If TMDB changes one of them, the import says so instead of guessing. */
const movieSchema = z.object({
  id: z.int(),
  original_title: z.string().min(1),
  title: z.string(),
  overview: z.string().default(''),
  tagline: z.string().nullish(),
  release_date: z.string().regex(/^\d{4}-/),
  runtime: z.int().positive(),
  poster_path: z.string().nullish(),
  vote_average: z.number(),
  vote_count: z.int(),
  genres: z.array(z.object({ id: z.int() })),
  credits: z.object({
    cast: z.array(z.object({ name: z.string(), character: z.string().nullish() })),
    crew: z.array(z.object({ name: z.string(), job: z.string() })),
  }),
  videos: z.object({
    results: z.array(z.object({ site: z.string(), type: z.string(), key: z.string() })),
  }),
  translations: z.object({
    translations: z.array(
      z.object({
        iso_639_1: z.string(),
        data: z.object({
          title: z.string().nullish(),
          overview: z.string().nullish(),
          tagline: z.string().nullish(),
        }),
      }),
    ),
  }),
});
type Movie = z.output<typeof movieSchema>;

@Injectable()
export class TmdbProvider extends MetadataProvider {
  constructor(@Inject(CONFIG) private readonly config: Config) {
    super();
  }

  async film(tmdbId: number): Promise<FilmInput> {
    const { TMDB_TOKEN: token, TMDB_API_URL: api } = this.config;
    if (!token) throw new DomainError('FAILED_PRECONDITION', 'tmdb_not_configured');

    const url = `${api}/movie/${tmdbId}?append_to_response=credits,videos,translations`;
    const { status, body } = await ask(url, token);
    if (status === 404) throw new DomainError('NOT_FOUND', 'tmdb_film_not_found');
    if (status !== 200) throw new DomainError('UNAVAILABLE', `tmdb_answered_${status}`);

    const movie = movieSchema.safeParse(parseJson(body));
    if (!movie.success) {
      const field = movie.error.issues[0]?.path.join('.') ?? '';
      throw new DomainError('FAILED_PRECONDITION', 'tmdb_film_incomplete', { field });
    }
    return toInput(movie.data);
  }
}

/** An answer that stops halfway is as good as none, so the text is read here as well. */
async function ask(url: string, token: string): Promise<{ status: number; body: string }> {
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: response.status, body: await response.text() };
  } catch {
    throw new DomainError('UNAVAILABLE', 'tmdb_unavailable');
  }
}

/** What is not JSON becomes `undefined`, and the schema refuses it. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toInput(movie: Movie): FilmInput {
  const year = Number(movie.release_date.slice(0, 4));
  const directors = movie.credits.crew.filter((person) => person.job === 'Director');
  const trailer = movie.videos.results.find((v) => v.site === 'YouTube' && v.type === 'Trailer');
  const genres = movie.genres.flatMap(({ id }) => GENRES[id] ?? []);
  const title = movie.title || movie.original_title;

  return {
    // The number keeps remakes and films with the same name apart.
    slug: `${slugify(title)}-${movie.id}`,
    tmdbId: movie.id,
    originalTitle: movie.original_title,
    year,
    durationMin: movie.runtime,
    kind: 'film',
    genres: genres.length > 0 ? genres : ['drama'],
    translations: LOCALES.map((locale) => {
      const found = movie.translations.translations.find((t) => t.iso_639_1 === locale)?.data;
      return {
        locale,
        title: found?.title || title,
        tagline: found?.tagline || movie.tagline || '',
        overview: found?.overview || movie.overview,
      };
    }),
    credits: [
      ...directors.map(({ name }) => ({ person: name, role: 'director' })),
      ...movie.credits.cast.slice(0, CAST_SHOWN).map(({ name, character }) => ({
        person: name,
        role: 'actor',
        character: character || undefined,
      })),
    ],
    externalRatings:
      movie.vote_count > 0
        ? [{ source: 'tmdb', value: movie.vote_average, votes: movie.vote_count }]
        : [],
    posterUrl: movie.poster_path ? `${IMAGES}${movie.poster_path}` : undefined,
    trailerYoutubeId: trailer?.key,
    openLicence: false,
  };
}

export const slugify = (title: string): string =>
  title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-$/, '') || 'film';
