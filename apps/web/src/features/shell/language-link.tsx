'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { otherLocale } from '@/i18n/locales';
import { useI18n } from '@/shared/ui/i18n';

/** The same page in the other language, with the same search and filters. */
export function LanguageLink() {
  // What comes after the question mark is only known in the browser.
  return (
    <Suspense fallback={<LinkTo query="" />}>
      <LinkWithQuery />
    </Suspense>
  );
}

function LinkWithQuery() {
  const query = useSearchParams().toString();
  return <LinkTo query={query && `?${query}`} />;
}

/** A full load, not a `Link`: the whole document changes language. */
function LinkTo({ query }: { query: string }) {
  const { locale, t } = useI18n();
  const path = usePathname();
  const other = otherLocale(locale);
  const short = other === 'ru' ? 'РУ' : 'RO';
  return (
    <a
      href={path.replace(/^\/[^/]+/, `/${other}`) + query}
      hrefLang={other}
      lang={other}
      title={t.header.language}
      aria-label={`${short}, ${t.header.language}`}
      className="grid size-12 place-items-center rounded-full font-semibold hover:bg-surface"
    >
      {short}
    </a>
  );
}
