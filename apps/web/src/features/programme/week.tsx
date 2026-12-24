import clsx from 'clsx';
import Link from 'next/link';
import type { Locale, Messages } from '@/i18n';
import type { Film } from '@/shared/api/types';
import { genreInText } from '@/shared/lib/text';
import { addDays, dayOf, formatTime, formatWeekday } from '@/shared/lib/time';

/** Seven days, as on the sheet pinned at the entrance of a cinema. */
export function Week({
  films,
  today,
  locale,
  t,
}: {
  films: Film[];
  /** The day the films were asked for. By now it can be past midnight. */
  today: string;
  locale: Locale;
  t: Messages;
}) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  return (
    <section aria-labelledby="saptamana">
      <div className="mb-5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="saptamana" className="font-display text-xl font-semibold">
          {t.home.week}
        </h2>
        <p className="text-sm text-muted">{t.home.clock}</p>
      </div>
      <ol className="-mx-5 flex snap-x snap-mandatory scroll-px-5 gap-3 overflow-x-auto px-5 pb-3 md:-mx-10 md:scroll-px-10 md:px-10 xl:mx-0 xl:grid xl:grid-cols-7 xl:overflow-visible xl:px-0">
        {days.map((day) => {
          const shown = films.filter((film) => film.releaseAt && dayOf(film.releaseAt) === day);
          const isToday = day === today;
          return (
            <li
              key={day}
              className="grid w-40 shrink-0 snap-start grid-cols-1 content-start gap-2.5 xl:w-auto"
            >
              <h3
                className={clsx(
                  'flex items-baseline gap-2 border-b-2 pb-2',
                  isToday ? 'border-accent' : 'border-line',
                )}
              >
                <span
                  className={clsx(
                    'font-display text-lg font-semibold tabular-nums',
                    isToday && 'text-accent',
                  )}
                >
                  {Number(day.slice(8))}
                </span>
                <span className={isToday ? 'font-semibold' : 'text-muted'}>
                  {isToday ? t.home.today : formatWeekday(locale, `${day}T12:00:00Z`)}
                </span>
              </h3>
              {shown.length === 0 && <p className="py-2 text-sm text-muted">{t.home.nothing}</p>}
              {shown.map((film) => (
                <Link
                  key={film.id}
                  href={`/${locale}/film/${film.slug}`}
                  prefetch={false}
                  className={clsx(
                    'grid grid-cols-1 gap-1 rounded-ticket px-3.5 py-3 transition-transform duration-150 hover:-translate-y-0.5',
                    isToday ? 'bg-accent text-on-accent' : 'bg-surface',
                  )}
                >
                  <span className="font-display text-lg font-semibold">
                    {film.releaseAt && formatTime(locale, film.releaseAt)}
                  </span>
                  <span className="text-sm leading-snug font-semibold">{film.title}</span>
                  <span className={clsx('text-xs', !isToday && 'text-muted')}>
                    {film.kind === 'series'
                      ? t.film.series
                      : film.genres[0] && genreInText(locale, film.genres[0].name)}
                  </span>
                </Link>
              ))}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
