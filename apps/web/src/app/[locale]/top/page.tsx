import type { Metadata } from 'next';
import Link from 'next/link';
import { getFilms } from '@/shared/api/server';
import type { Film } from '@/shared/api/types';
import { describe, openPage, type PageParams } from '@/shared/lib/page';
import { formatDuration, formatRating, genreInText, plural } from '@/shared/lib/text';
import { Poster } from '@/shared/ui/poster';

export const revalidate = 30;

export async function generateMetadata(props: PageParams): Promise<Metadata> {
  const { locale, t } = await openPage(props);
  return describe(locale, '/top', { title: t.top.title, description: t.top.description });
}

export default async function TopPage(props: PageParams) {
  const { locale, t } = await openPage(props);
  const { films } = await getFilms({ locale, sort: 'rating', limit: 50 });
  const rated = films.filter((film) => film.rating.votes > 0);
  const votesFor = (film: Film) => plural(locale, film.rating.votes, t.client.votes);
  return (
    <div className="pt-8 lg:pt-12">
      <header className="mb-10 grid gap-3">
        <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em]">{t.top.title}</h1>
        <p className="max-w-[62ch] text-muted">{t.top.how}</p>
      </header>
      <ol className="border-t border-line">
        {rated.map((film, index) => (
          <li key={film.id} className="border-b border-line">
            <Link
              href={`/${locale}/film/${film.slug}`}
              prefetch={false}
              className="grid grid-cols-[2rem_3rem_1fr_auto] items-center gap-x-3 py-3.5 hover:bg-surface sm:grid-cols-[5rem_3.5rem_1fr_auto] sm:gap-x-6 sm:pr-4"
            >
              <span className="text-right font-display text-lg font-extrabold tracking-[-0.04em] tabular-nums sm:text-2xl">
                {index + 1}
              </span>
              <div className="overflow-hidden rounded-field">
                <Poster {...film} eager={index < 8} />
              </div>
              <span className="min-w-0">
                <span className="block font-semibold sm:text-lg">{film.title}</span>
                <span className="block text-sm text-muted">
                  {film.year}, {film.genres[0] && genreInText(locale, film.genres[0].name)},{' '}
                  <span className="whitespace-nowrap">
                    {formatDuration(locale, film.durationMin)}
                  </span>
                </span>
                {/* On a phone the titles need the room that the votes would take on the right. */}
                <span className="block text-sm text-muted sm:hidden">{votesFor(film)}</span>
              </span>
              <span className="text-right">
                <span className="block font-display text-lg font-semibold tabular-nums">
                  {formatRating(locale, film.rating.average)}
                </span>
                <span className="block text-xs text-muted max-sm:hidden">{votesFor(film)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}
