import type { MetadataRoute } from 'next';
import { locales } from '@/i18n';
import { getFilms, getGenres } from '@/shared/api/server';

export const dynamic = 'force-dynamic';

/** Every public page, once, with its address in the other language. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const site = process.env.SITE_URL ?? 'http://localhost:3000';
  const paths = ['', '/filme', '/top'];
  const { genres } = await getGenres('ro');
  paths.push(...genres.map((genre) => `/filme/${genre.slug}`));

  let cursor: string | undefined;
  do {
    const page = await getFilms({ locale: 'ro', limit: 60, cursor });
    paths.push(...page.films.map((film) => `/film/${film.slug}`));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);

  return paths.map((path) => ({
    url: `${site}/ro${path}`,
    alternates: {
      languages: Object.fromEntries(locales.map((locale) => [locale, `${site}/${locale}${path}`])),
    },
  }));
}
