'use client';

import Link from 'next/link';
import { useState } from 'react';
import { loginLink } from '@/shared/lib/login-link';
import { useAccount } from '@/shared/lib/use-session';
import { button } from '@/shared/ui/button';
import { Empty } from '@/shared/ui/empty';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';
import { Problem } from '@/shared/ui/problem';
import { Ticket } from '@/shared/ui/ticket';
import { usePendingToggles, useToggleWatchlist, useWatchlist } from './use-watchlist';

export function Watchlist() {
  const { locale, t } = useI18n();
  const account = useAccount();
  const list = useWatchlist();
  const pending = usePendingToggles();
  const { mutateAsync } = useToggleWatchlist();
  // Here and not in each ticket: a ticket goes away at once, and its problem would go with it.
  // And not from the mutation, which only knows about the last ticket. It belongs to the person
  // who pressed: by the time it comes, somebody else may be looking at their own list.
  const [problem, setProblem] = useState<{ account: string; error: Error } | null>(null);
  const remove = (filmId: string) => {
    if (!account) return;
    setProblem(null);
    mutateAsync({ account, filmId, add: false }).catch((error) => setProblem({ account, error }));
  };

  if (account === null) {
    return (
      <Empty title={t.watchlist.loginFirst}>
        <Link href={loginLink(locale, `/${locale}/lista`)} className={button('primary')}>
          {t.header.login}
        </Link>
      </Empty>
    );
  }
  if (list.isError && !list.data) {
    return (
      <Empty alert title={errorText(list.error, t, locale)}>
        <button type="button" onClick={() => list.refetch()} className={button('plain')}>
          {t.errors.retry}
        </button>
      </Empty>
    );
  }
  if (!account || !list.data) return <div className="min-h-96" aria-busy="true" />;

  const films = list.data.films.filter((film) => pending.get(film.id) !== false);
  return (
    <div className="grid gap-6">
      <Problem error={problem?.account === account ? problem.error : null} />
      {films.length === 0 ? (
        <Empty title={t.watchlist.empty} text={t.watchlist.emptyText}>
          <Link href={`/${locale}/filme`} className={button('primary')}>
            {t.watchlist.browse}
          </Link>
        </Empty>
      ) : (
        <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4 xl:grid-cols-5">
          {films.map((film) => (
            <li key={film.id}>
              <Ticket film={film} locale={locale} />
              <button
                type="button"
                onClick={() => remove(film.id)}
                aria-label={`${t.watchlist.remove}: ${film.title}`}
                className={button('quiet', 'text-sm')}
              >
                {t.watchlist.remove}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
