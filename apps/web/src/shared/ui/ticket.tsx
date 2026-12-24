import Link from 'next/link';
import type { Locale } from '@/i18n';
import type { Film } from '../api/types';
import { formatRating, genreInText } from '../lib/text';
import { formatShortDay, formatTime } from '../lib/time';
import { Poster } from './poster';

/**
 * A film as a ticket: the poster, a perforation and a stub. The stub says when the film is
 * shown, if that is still ahead, and otherwise how much people liked it.
 */
export function Ticket({ film, locale, eager }: { film: Film; locale: Locale; eager?: boolean }) {
  const upcoming = film.releaseAt !== null && new Date(film.releaseAt) > new Date();
  return (
    <Link
      href={`/${locale}/film/${film.slug}`}
      // A page of tickets would otherwise ask for 24 pages nobody opened.
      prefetch={false}
      className="group block rounded-ticket transition-transform duration-150 hover:-translate-y-0.5"
    >
      <div className="ticket-top overflow-hidden rounded-t-ticket">
        <Poster {...film} {...(eager && { eager })} />
      </div>
      {/* On the narrowest phone the hour goes below the year: there is no room next to it. */}
      <div className="ticket-stub flex min-h-18 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-b-ticket bg-surface px-4 pt-3.5 pb-3 text-ink">
        <span className="min-w-0 flex-[1_1_2.5rem] text-sm text-muted">
          {/* Our own posters carry the title, but as a picture. */}
          <span className={film.posterUrl ? 'block truncate font-semibold text-ink' : 'sr-only'}>
            {film.title}
          </span>
          {film.genres[0] && (
            <span className="block truncate">{genreInText(locale, film.genres[0].name)}</span>
          )}
          <span className="block">{film.year}</span>
        </span>
        {upcoming && film.releaseAt ? (
          <span className="ml-auto shrink-0 text-right">
            <span className="block text-xs text-muted">
              {formatShortDay(locale, film.releaseAt)}
            </span>
            <span className="font-display text-lg font-semibold text-accent">
              {formatTime(locale, film.releaseAt)}
            </span>
          </span>
        ) : (
          film.rating.votes > 0 && (
            <span className="shrink-0 font-display text-lg font-semibold">
              {formatRating(locale, film.rating.average)}
            </span>
          )
        )}
      </div>
    </Link>
  );
}

/** Two on a phone, five on a wide screen. */
export function TicketGrid({ films, locale }: { films: Film[]; locale: Locale }) {
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4 xl:grid-cols-5">
      {films.map((film, index) => (
        <li key={film.id}>
          <Ticket film={film} locale={locale} eager={index < 5} />
        </li>
      ))}
    </ul>
  );
}
