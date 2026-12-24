import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import type { Locale, Messages } from '@/i18n';
import { getFilms, getGenres } from '@/shared/api/server';
import { TicketGrid } from '@/shared/ui/ticket';
import { Browser } from './browser';
import { GenrePills } from './genre-pills';

/** One page for all films and one for each genre: the same screen, each with its own address. */
export async function Catalogue({
  genre,
  locale,
  t,
}: {
  genre?: string;
  locale: Locale;
  t: Messages;
}) {
  const { genres } = await getGenres(locale);
  const current = genres.find(({ slug }) => slug === genre);
  if (genre && !current) notFound();
  const first = await getFilms({ locale, genre });
  return (
    <div className="grid gap-7 pt-8 *:min-w-0 lg:pt-12">
      <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em]">
        {current?.name ?? t.films.title}
      </h1>
      <GenrePills genres={genres} current={genre ?? null} locale={locale} t={t} />
      {/* The address is only known in the browser. Until then, and without scripts, the list. */}
      <Suspense fallback={<TicketGrid films={first.films} locale={locale} />}>
        <Browser {...(genre && { genre })} first={first} madeAt={Date.now()} />
      </Suspense>
    </div>
  );
}
