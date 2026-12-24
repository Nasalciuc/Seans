import type { Metadata } from 'next';
import Link from 'next/link';
import { GenrePills } from '@/features/catalogue/genre-pills';
import { Hero } from '@/features/programme/hero';
import { Week } from '@/features/programme/week';
import { WatchlistButton } from '@/features/watchlist/watchlist-button';
import { getEveryFilm, getFilm, getFilms, getGenres, getProgramme } from '@/shared/api/server';
import { describe, openPage, type PageParams } from '@/shared/lib/page';
import { addDays, dayOf, startOfDay } from '@/shared/lib/time';
import { TicketGrid } from '@/shared/ui/ticket';

export const revalidate = 30;

export async function generateMetadata(props: PageParams): Promise<Metadata> {
  const { locale, t } = await openPage(props);
  return describe(locale, '', { title: t.home.title, description: t.site.description });
}

export default async function ProgrammePage(props: PageParams) {
  const { locale, t } = await openPage(props);
  const today = dayOf(new Date());
  const [week, announced, catalogue, { genres }] = await Promise.all([
    getProgramme(locale, startOfDay(today), startOfDay(addDays(today, 7))),
    getEveryFilm({ locale, upcoming: 'true' }),
    getFilms({ locale, limit: 10 }),
    getGenres(locale),
  ]);

  const now = new Date().toISOString();
  const [next] = [...week.films, ...announced]
    .filter((film) => film.releaseAt !== null && film.releaseAt > now)
    .toSorted((a, b) => (a.releaseAt ?? '').localeCompare(b.releaseAt ?? ''));
  const film = next && (await getFilm(locale, next.slug));

  return (
    <>
      {film?.releaseAt ? (
        <Hero
          film={film}
          releaseAt={film.releaseAt}
          locale={locale}
          t={t}
          action={<WatchlistButton filmId={film.id} />}
        />
      ) : (
        <header className="grid gap-3 py-14">
          <h1 className="font-display text-2xl font-semibold">{t.home.quiet}</h1>
          <p className="max-w-[60ch] text-lg text-muted">{t.home.quietText}</p>
        </header>
      )}

      <Week films={week.films} today={today} locale={locale} t={t} />

      <section aria-labelledby="catalog" className="pt-16">
        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h2 id="catalog" className="font-display text-xl font-semibold">
            {t.home.fromCatalogue}
          </h2>
          <Link
            href={`/${locale}/filme`}
            className="font-semibold underline decoration-line decoration-2 underline-offset-4 hover:decoration-accent"
          >
            {t.home.whole}
          </Link>
        </div>
        <div className="mb-6">
          <GenrePills genres={genres} locale={locale} t={t} />
        </div>
        <TicketGrid films={catalogue.films} locale={locale} />
      </section>
    </>
  );
}
