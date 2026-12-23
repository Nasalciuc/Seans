import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isLocale, type Locale, locales, type Messages, messagesFor } from '@/i18n';

export type PageParams<T = object> = { params: Promise<{ locale: string } & T> };

/** What every page needs first. An unknown language is a page that does not exist. */
export async function openPage<T>({
  params,
}: PageParams<T>): Promise<{ locale: Locale; t: Messages } & Omit<T, 'locale'>> {
  const { locale, ...rest } = await params;
  if (!isLocale(locale)) notFound();
  return { ...(rest as Omit<T, 'locale'>), locale, t: messagesFor(locale) };
}

/** Title, description and where the same page is in the other language. */
export function describe(
  locale: Locale,
  path: string,
  page: { title: string; description?: string },
): Metadata {
  return {
    ...page,
    alternates: {
      canonical: `/${locale}${path}`,
      languages: Object.fromEntries(locales.map((other) => [other, `/${other}${path}`])),
    },
    openGraph: { ...page, url: `/${locale}${path}`, siteName: 'Seans', type: 'website' },
  };
}
