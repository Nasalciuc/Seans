'use client';

import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { type KeyboardEvent, useState } from 'react';
import { publicApi } from '@/shared/api/browser';
import { unwrap } from '@/shared/api/error';
import type { FilmDetails } from '@/shared/api/types';
import { ratingsKey } from '@/shared/lib/ratings';
import { fill, formatRating, plural } from '@/shared/lib/text';
import type { Vote } from '@/shared/lib/votes-outbox';
import { button } from '@/shared/ui/button';
import { useI18n } from '@/shared/ui/i18n';
import { useVote } from './use-vote';

type Ratings = Pick<FilmDetails, 'rating' | 'histogram'>;

const VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export function RatingPanel({ film, madeAt }: { film: FilmDetails; madeAt: number }) {
  const { id, slug } = film;
  const { locale, t } = useI18n();
  const ratings = useQuery({
    queryKey: ratingsKey(id),
    queryFn: async (): Promise<Ratings> => {
      const params = { path: { slug }, query: { locale } };
      const fresh = await unwrap(publicApi.GET('/api/v1/films/{slug}', { params }));
      return { rating: fresh.rating, histogram: fresh.histogram };
    },
    initialData: { rating: film.rating, histogram: film.histogram },
    initialDataUpdatedAt: madeAt,
  });
  const { rating, histogram } = ratings.data;
  const { vote, cast, message } = useVote(id);

  return (
    <section aria-label={t.rating.average} className="grid gap-7">
      <div className="flex flex-wrap items-end gap-x-10 gap-y-6">
        <p className="grid gap-1.5">
          <span className="font-display text-3xl font-extrabold tracking-[-0.03em] tabular-nums">
            {rating.votes > 0 ? formatRating(locale, rating.average) : '–'}
          </span>
          <span className="text-muted">
            {rating.votes > 0 ? plural(locale, rating.votes, t.votes) : t.noVotes}
          </span>
        </p>
        {histogram && rating.votes > 0 && <Histogram counts={histogram} mine={vote} />}
      </div>
      <Scale vote={vote} onVote={cast} />
      <p aria-live="polite" className={clsx('text-sm', !message && 'hidden')}>
        {message}
      </p>
    </section>
  );
}

const STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * By themselves, the arrows would choose every seat on their way, and the first one would already
 * lead to the login. Here they only move, and the space bar chooses.
 */
function moveOnly(event: KeyboardEvent<HTMLInputElement>): void {
  const step = STEPS[event.key];
  if (!step) return;
  event.preventDefault();
  const seat = event.currentTarget;
  const seats = [...document.getElementsByName(seat.name)];
  seats.at((seats.indexOf(seat) + step) % seats.length)?.focus();
}

/** Ten numbered seats in a row. A second press on the same number takes the vote back. */
function Scale({ vote, onVote }: { vote: Vote; onVote: (vote: Vote) => void }) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState<number | null>(null);
  const spoken = hovered ?? vote;
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-3 font-semibold">{vote ? t.rating.yours : t.rating.ask}</legend>
      <div
        className="grid max-w-xl grid-cols-5 gap-1.5 sm:grid-cols-10"
        onPointerLeave={() => setHovered(null)}
      >
        {VALUES.map((value) => (
          <label
            key={value}
            onPointerEnter={(event) => event.pointerType === 'mouse' && setHovered(value)}
            className={clsx(
              'relative grid h-13 cursor-pointer place-items-center rounded-t-xl rounded-b-field font-display font-semibold tabular-nums',
              'transition-colors duration-100 has-focus-visible:outline-3 has-focus-visible:outline-offset-3 has-focus-visible:outline-accent',
              // Only its colour says which one is chosen, so it keeps it with high contrast too.
              value === vote && 'bg-accent text-on-accent forced-color-adjust-none',
              value !== vote && value <= (hovered ?? 0) && 'bg-ink text-bg',
              value !== vote && value > (hovered ?? 0) && 'bg-surface',
            )}
          >
            <input
              type="radio"
              name="nota"
              value={value}
              checked={value === vote}
              aria-label={`${value}, ${t.rating.words[value - 1]}`}
              onKeyDown={moveOnly}
              onChange={() => onVote(value)}
              onClick={() => value === vote && onVote(null)}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
            {value}
          </label>
        ))}
      </div>
      <div className="flex min-h-12 items-center gap-6">
        {spoken !== null && <span className="text-lg">{t.rating.words[spoken - 1]}</span>}
        {vote !== null && (
          <button type="button" onClick={() => onVote(null)} className={button('quiet', 'text-sm')}>
            {t.rating.remove}
          </button>
        )}
      </div>
    </fieldset>
  );
}

function Histogram({ counts, mine }: { counts: number[]; mine: Vote }) {
  const { locale, t } = useI18n();
  const highest = Math.max(...counts, 1);
  return (
    <ul aria-label={t.rating.distribution} className="flex h-24 items-end gap-1.5">
      {counts.map((count, index) => {
        const value = index + 1;
        const votes = plural(locale, count, t.votes);
        const label = fill(t.rating.share, { value, votes });
        return (
          <li
            key={value}
            title={label}
            className="grid h-full w-5 content-end justify-items-center gap-1"
          >
            <span
              style={{ height: `${(count / highest) * 72 + 2}px` }}
              className={clsx(
                'w-full rounded-t-sm transition-[height] duration-500',
                // High contrast leaves no background but those in the colours of the system.
                value === mine
                  ? 'bg-accent forced-colors:bg-[Highlight]'
                  : 'bg-ink/80 forced-colors:bg-[CanvasText]',
              )}
            />
            <span aria-hidden="true" className="text-xs text-muted tabular-nums">
              {value}
            </span>
            <span className="sr-only">{label}</span>
          </li>
        );
      })}
    </ul>
  );
}
