import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Locale, Messages } from '@/i18n';
import type { FilmDetails } from '@/shared/api/types';
import { fill, formatDuration } from '@/shared/lib/text';
import {
  addDays,
  dayOf,
  formatDayMonth,
  formatShortDay,
  formatTime,
  formatWeekdayName,
} from '@/shared/lib/time';
import { button } from '@/shared/ui/button';
import { Countdown } from '@/shared/ui/countdown';
import { Poster } from '@/shared/ui/poster';

interface Props {
  film: FilmDetails;
  releaseAt: string;
  locale: Locale;
  t: Messages;
  /** The main button. It belongs to another feature, so the page passes it in. */
  action: ReactNode;
}

/** The next premiere. The hour is the largest thing on the site, because it is the point. */
export function Hero({ film, releaseAt, locale, t, action }: Props) {
  const when = fill(t.home[whenIs(releaseAt)], {
    weekday: formatWeekdayName(locale, releaseAt),
    date: formatDayMonth(locale, releaseAt),
  });

  return (
    <section
      aria-labelledby="premiera"
      className="grid grid-cols-1 items-center gap-x-12 gap-y-12 pt-8 pb-16 lg:grid-cols-[1.1fr_1fr] lg:pt-14 lg:pb-20"
    >
      <div className="grid justify-items-start gap-5">
        <p className="text-lg first-letter:uppercase">{when}</p>
        <p className="font-display text-[clamp(4.75rem,13.5vw,10.5rem)] leading-[0.82] font-extrabold tracking-[-0.05em] text-accent">
          {formatTime(locale, releaseAt)}
        </p>
        <h1
          id="premiera"
          className="max-w-full min-w-0 pt-2 font-display text-xl font-semibold sm:text-2xl"
        >
          {film.title}
        </h1>
        <p className="max-w-[min(44ch,100%)] min-w-0 text-lg text-muted">{film.tagline}</p>
        <Countdown to={releaseAt} />
        <div className="flex flex-wrap items-start gap-3 pt-3">
          {action}
          <Link href={`/${locale}/film/${film.slug}`} className={button('plain')}>
            {t.home.about}
          </Link>
        </div>
      </div>
      <TicketOfTheNight film={film} releaseAt={releaseAt} locale={locale} t={t} />
    </section>
  );
}

const EVENING = '18:00';

function whenIs(releaseAt: string): 'tonight' | 'laterToday' | 'tomorrow' | 'later' {
  const [today, day] = [dayOf(new Date()), dayOf(releaseAt)];
  if (day === today) return formatTime('ro', releaseAt) >= EVENING ? 'tonight' : 'laterToday';
  return day === addDays(today, 1) ? 'tomorrow' : 'later';
}

function TicketOfTheNight({ film, releaseAt, locale, t }: Omit<Props, 'action'>) {
  const director = film.credits.find((credit) => credit.role === 'director')?.person;
  const facts = [
    [t.home.premiere, `${film.genres[0]?.name}, ${formatDuration(locale, film.durationMin)}`],
    [t.home.day, formatShortDay(locale, releaseAt)],
    [t.home.hour, formatTime(locale, releaseAt)],
    [t.home.seat, t.home.yourSeat],
  ];
  return (
    <div className="mx-auto w-full max-w-md -rotate-2 drop-shadow-[0_24px_28px_rgb(60_40_20/0.28)]">
      <div className="ticket-top overflow-hidden rounded-t-ticket [--notch:13px]">
        <Poster {...film} eager className="aspect-[1/1.08]!">
          {director && fill(t.home.directedBy, { name: director.replaceAll(' ', '\u00a0') })}
        </Poster>
      </div>
      <dl className="ticket-stub grid grid-cols-2 gap-x-6 gap-y-3 rounded-b-ticket bg-surface px-7 pt-6 pb-7 [--notch:13px] sm:grid-cols-[1.5fr_1fr]">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-xs text-muted">{name}</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
        <div
          aria-hidden="true"
          className="col-span-full mt-1 h-9 bg-[repeating-linear-gradient(90deg,var(--ink)_0_2px,#0000_2px_5px,var(--ink)_5px_6px,#0000_6px_10px,var(--ink)_10px_13px,#0000_13px_15px)]"
        />
      </dl>
    </div>
  );
}
