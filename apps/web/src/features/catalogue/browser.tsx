'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { usePathname, useSearchParams } from 'next/navigation';
import { startTransition, useOptimistic } from 'react';
import { publicApi } from '@/shared/api/browser';
import { unwrap } from '@/shared/api/error';
import type { FilmPage } from '@/shared/api/types';
import { button } from '@/shared/ui/button';
import { Empty } from '@/shared/ui/empty';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';
import { TicketGrid } from '@/shared/ui/ticket';

const SORTS = { nota: 'rating', an: 'year', recent: 'recent' } as const;
const KINDS = { filme: 'film', seriale: 'series' } as const;

const known = <T extends object>(options: T, value: string | null): keyof T | undefined =>
  value !== null && Object.hasOwn(options, value) ? (value as keyof T) : undefined;

/**
 * The filters live in the address, so a filtered list can be sent to a friend. The page comes
 * from the server with the unfiltered list; any filter asks the public API for another one.
 */
export function Browser({
  genre,
  first,
  madeAt,
}: {
  genre?: string;
  first: FilmPage;
  madeAt: number;
}) {
  const { locale, t } = useI18n();
  const path = usePathname();
  // What was chosen shows at once, and the address follows a moment later.
  const [address, showChosen] = useOptimistic<URLSearchParams>(useSearchParams());
  const sort = known(SORTS, address.get('ordine')) ?? 'nota';
  const kind = known(KINDS, address.get('tip'));
  const upcoming = address.get('premiere') === 'da';
  const filtered = sort !== 'nota' || kind !== undefined || upcoming;

  const everything = { pages: [first], pageParams: [''] };
  const films = useInfiniteQuery({
    queryKey: ['films', locale, genre, sort, kind, upcoming],
    queryFn: ({ pageParam }) =>
      unwrap(
        publicApi.GET('/api/v1/films', {
          params: {
            query: {
              locale,
              genre,
              sort: SORTS[sort],
              kind: kind && KINDS[kind],
              upcoming: String(upcoming),
              cursor: pageParam,
            },
          },
        }),
      ),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor,
    ...(!filtered && { initialData: everything, initialDataUpdatedAt: madeAt }),
    // The list from before, or the one that came with the page, until there is an answer.
    placeholderData: (previous) => previous ?? everything,
  });

  // Not through the router: it would ask the server for this page again, which is the same with
  // any filter, and wait for the answer.
  const show = (filters: URLSearchParams) =>
    startTransition(() => {
      showChosen(filters);
      history.replaceState(null, '', filters.size > 0 ? `${path}?${filters}` : path);
    });
  const change = (name: string, value: string | null) => {
    const next = new URLSearchParams(location.search);
    if (value === null) next.delete(name);
    else next.set(name, value);
    show(next);
  };

  const loaded = films.data?.pages.flatMap((page) => page.films);
  // A film whose rating has fallen since the first page comes again with the next one.
  const list = [...new Map(loaded?.map((film) => [film.id, film])).values()];
  const select =
    'h-12 min-w-0 rounded-full border-[1.5px] border-line bg-surface pr-3 pl-4 hover:border-muted';

  return (
    <div className="grid gap-7 *:min-w-0">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <label className="flex max-w-full items-center gap-3">
          <span className="text-sm text-muted">{t.catalogue.sort}</span>
          <select
            value={sort}
            onChange={(event) =>
              change('ordine', event.target.value === 'nota' ? null : event.target.value)
            }
            className={select}
          >
            <option value="nota">{t.catalogue.byRating}</option>
            <option value="an">{t.catalogue.byYear}</option>
            <option value="recent">{t.catalogue.byAge}</option>
          </select>
        </label>
        <label className="flex max-w-full items-center gap-3">
          <span className="text-sm text-muted">{t.catalogue.kind}</span>
          <select
            value={kind ?? ''}
            onChange={(event) => change('tip', event.target.value || null)}
            className={select}
          >
            <option value="">{t.catalogue.everything}</option>
            <option value="filme">{t.catalogue.onlyFilms}</option>
            <option value="seriale">{t.catalogue.onlySeries}</option>
          </select>
        </label>
        <label className="flex min-h-12 cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={upcoming}
            onChange={(event) => change('premiere', event.target.checked ? 'da' : null)}
            className="size-5 accent-(--accent)"
          />
          {t.catalogue.upcoming}
        </label>
      </div>

      {films.isError && (
        <Empty alert title={errorText(films.error, t, locale)}>
          <button type="button" onClick={() => films.refetch()} className={button('plain')}>
            {t.errors.retry}
          </button>
        </Empty>
      )}
      <div aria-busy={films.isFetching} className={films.isPlaceholderData ? 'opacity-50' : ''}>
        {/* Always here, so that what appears in it is read aloud. */}
        <div role="status">
          {films.isSuccess && !films.isPlaceholderData && list.length === 0 && (
            <Empty title={t.catalogue.empty} text={t.catalogue.emptyText}>
              <button
                type="button"
                onClick={() => show(new URLSearchParams())}
                className={button('plain')}
              >
                {t.catalogue.clear}
              </button>
            </Empty>
          )}
        </div>
        <TicketGrid films={list} locale={locale} />
      </div>
      {films.hasNextPage && (
        <button
          type="button"
          onClick={() => films.fetchNextPage()}
          disabled={films.isFetchingNextPage}
          className={button('plain', 'mx-auto mt-3')}
        >
          {t.catalogue.more}
        </button>
      )}
    </div>
  );
}
