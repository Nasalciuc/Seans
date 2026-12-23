import type { Locale } from '@/i18n';

/** The login page, which brings the person back to where they were. */
export const loginLink = (locale: Locale, returnTo: string): string =>
  `/${locale}/intra?dupa=${encodeURIComponent(returnTo)}`;

/** Only a path on this site. Anything else could send someone, freshly logged in, elsewhere. */
export function returnPath(locale: Locale, value: string | null): string {
  return value && /^\/(ro|ru)(\/[\w/-]*)?$/.test(value) ? value : `/${locale}`;
}
