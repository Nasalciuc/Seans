import type { MetadataRoute } from 'next';
import { locales } from '@/i18n';
import { getEveryFilm, getGenres } from '@/shared/api/server';

export const dynamic = 'force-dynamic';

/** Every public page, once, with its address in the other language. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const site = process.env.SITE_URL ?? 'http://localhost:3000';
  const paths = ['', '/filme', '/top'];
  const { genres } = await getGenres('ro');
  paths.push(...genres.map((genre) => `/filme/${genre.slug}`));

  const films = await getEveryFilm({ locale: 'ro' });
  paths.push(...films.map((film) => `/film/${film.slug}`));

  return paths.map((path) => ({
    url: `${site}/ro${path}`,
    alternates: {
      languages: Object.fromEntries(locales.map((locale) => [locale, `${site}/${locale}${path}`])),
    },
  }));
}
