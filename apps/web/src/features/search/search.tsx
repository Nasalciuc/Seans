'use client';

import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useDeferredValue, useEffect, useRef, useState } from 'react';
import { publicApi } from '@/shared/api/browser';
import { unwrap } from '@/shared/api/error';
import type { Film } from '@/shared/api/types';
import { fill, formatRating, genreInText, plural } from '@/shared/lib/text';
import { button, field } from '@/shared/ui/button';
import { Empty } from '@/shared/ui/empty';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';
import { Poster } from '@/shared/ui/poster';

const SHORTEST = 3;
const PAUSE_MS = 250;

/** The address bar itself: what React knows of it can be one step behind. */
const inAddress = () => new URLSearchParams(location.search).get('q') ?? '';

export function Search() {
  const { locale, t } = useI18n();
  const path = usePathname();
  const asked = useSearchParams().get('q') ?? '';
  const [text, setText] = useState(asked);
  const [query, setQuery] = useState(asked.trim());
  const written = useRef(asked);

  // Wait for a pause in typing, then keep the address in step with what is shown.
  useEffect(() => {
    const before = written.current;
    const timer = setTimeout(() => {
      // Somebody has just gone back, forward or to another page. That address is not ours to change.
      if (location.pathname !== path || inAddress() !== before) return;
      const next = text.trim();
      setQuery(next);
      written.current = next;
      history.replaceState(null, '', next ? `${path}?q=${encodeURIComponent(next)}` : path);
    }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text, path]);

  // And the other way round, when it was not us who changed it but a link on this very page.
  useEffect(() => {
    const now = inAddress();
    if (now === written.current) return;
    written.current = now;
    setText(now);
    setQuery(now.trim());
  }, [asked]);

  const search = useQuery({
    queryKey: ['search', locale, query.toLowerCase()],
    enabled: query.length >= SHORTEST,
    queryFn: () =>
      unwrap(publicApi.GET('/api/v1/search', { params: { query: { locale, q: query } } })),
    placeholderData: (previous) => previous,
  });
  const films = useDeferredValue(query.length >= SHORTEST ? search.data?.films : undefined);
  // What was found for the words before stays until the new answer comes, and looks old.
  const isOld = films !== undefined && search.isPlaceholderData;

  return (
    <div className="grid gap-8">
      <form action={path} onSubmit={(event) => event.preventDefault()} className="grid gap-2">
        <label htmlFor="q" className="font-semibold">
          {t.search.label}
        </label>
        <input
          id="q"
          name="q"
          type="search"
          // biome-ignore lint/a11y/noAutofocus: the page has one purpose, and this is it
          autoFocus
          autoComplete="off"
          enterKeyHint="search"
          maxLength={80}
          value={text}
          onChange={(event) => setText(event.target.value)}
          className={`${field} h-16 max-w-2xl text-lg`}
        />
        <p className={clsx('text-sm text-muted', isOld && 'opacity-50')} aria-live="polite">
          {films ? plural(locale, films.length, t.search.results) : t.search.hint}
        </p>
      </form>
      {search.isError && (
        <Empty alert title={errorText(search.error, t, locale)}>
          <button type="button" onClick={() => search.refetch()} className={button('plain')}>
            {t.errors.retry}
          </button>
        </Empty>
      )}
      {films?.length === 0 && !search.isFetching && (
        <Empty title={fill(t.search.empty, { query })} text={t.search.emptyText} />
      )}
      {films && films.length > 0 && (
        <ul
          aria-busy={isOld}
          className={clsx('grid gap-x-10 md:grid-cols-2', isOld && 'opacity-50')}
        >
          {films.map((film) => (
            <Result key={film.id} film={film} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Result({ film }: { film: Film }) {
  const { locale } = useI18n();
  return (
    <li className="border-t border-line">
      <Link
        href={`/${locale}/film/${film.slug}`}
        className="grid grid-cols-[4rem_1fr_auto] items-center gap-5 py-4 hover:bg-surface"
      >
        <div className="overflow-hidden rounded-field">
          <Poster {...film} />
        </div>
        <span className="min-w-0">
          <span className="block font-semibold">{film.title}</span>
          <span className="block text-sm text-muted">
            {film.year}, {film.genres.map((genre) => genreInText(locale, genre.name)).join(', ')}
          </span>
        </span>
        {film.rating.votes > 0 && (
          <span className="pr-3 font-display text-lg font-semibold tabular-nums">
            {formatRating(locale, film.rating.average)}
          </span>
        )}
      </Link>
    </li>
  );
}
