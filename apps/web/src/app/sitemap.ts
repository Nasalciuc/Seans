import type { MetadataRoute } from 'next';
import { locales } from '@/i18n';
import { getEveryFilm, getGenres } from '@/shared/api/server';

export const dynamic = 'force-dynamic';

/** Every public page in every language, each with the addresses of all of them. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const site = process.env.SITE_URL ?? 'http://localhost:3000';
  const paths = ['', '/filme', '/top'];
  const { genres } = await getGenres('ro');
  paths.push(...genres.map((genre) => `/filme/${genre.slug}`));

  const films = await getEveryFilm({ locale: 'ro' });
  paths.push(...films.map((film) => `/film/${film.slug}`));

  return paths.flatMap((path) => {
    const languages = Object.fromEntries(
      locales.map((locale) => [locale, `${site}/${locale}${path}`]),
    );
    return Object.values(languages).map((url) => ({ url, alternates: { languages } }));
  });
}
