import clsx from 'clsx';
import Link from 'next/link';
import type { Locale, Messages } from '@/i18n';
import type { Genre } from '@/shared/api/types';

export function GenrePills({
  genres,
  current,
  locale,
  t,
}: {
  genres: Genre[];
  current?: string;
  locale: Locale;
  t: Messages;
}) {
  const pill = (chosen: boolean) =>
    clsx(
      'block rounded-full px-4 py-2.5 whitespace-nowrap',
      chosen ? 'bg-ink font-semibold text-bg' : 'bg-surface hover:bg-line',
    );
  return (
    <nav aria-label={t.films.genres}>
      <ul className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-2 md:mx-0 md:flex-wrap md:px-0">
        <li>
          <Link
            href={`/${locale}/filme`}
            aria-current={current ? undefined : 'page'}
            className={pill(!current)}
          >
            {t.films.all}
          </Link>
        </li>
        {genres.map((genre) => (
          <li key={genre.slug}>
            <Link
              href={`/${locale}/filme/${genre.slug}`}
              prefetch={false}
              aria-current={genre.slug === current ? 'page' : undefined}
              className={pill(genre.slug === current)}
            >
              {genre.name}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
