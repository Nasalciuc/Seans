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

/** Begins again with each account: what went wrong for one person is not for the next. */
export function Watchlist() {
  return <List key={useAccount()} />;
}

function List() {
  const { locale, t } = useI18n();
  const account = useAccount();
  const list = useWatchlist();
  const pending = usePendingToggles();
  const { mutateAsync } = useToggleWatchlist();
  // Here and not in each ticket: a ticket goes away at once, and its problem would go with it.
  // And not from the mutation, which only knows about the last ticket.
  const [problem, setProblem] = useState<Error | null>(null);
  const remove = (filmId: string) => {
    if (!account) return;
    setProblem(null);
    mutateAsync({ account, filmId, add: false }).catch(setProblem);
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
  if (list.isPending) return <div className="min-h-96" aria-busy="true" />;

  const films = list.data?.films.filter((film) => pending.get(film.id) !== false);
  return (
    <div className="grid gap-6">
      {/* Also when there is an older list: what was added in the meantime is missing from it. */}
      {list.isError && (
        <Empty alert title={errorText(list.error, t, locale)}>
          <button type="button" onClick={() => list.refetch()} className={button('plain')}>
            {t.errors.retry}
          </button>
        </Empty>
      )}
      <Problem error={problem} />
      <div>
        {/* Always here, so that what appears in it is read aloud. */}
        <div role="status">
          {list.isSuccess && films?.length === 0 && (
            <Empty title={t.watchlist.empty} text={t.watchlist.emptyText}>
              <Link href={`/${locale}/filme`} className={button('primary')}>
                {t.watchlist.browse}
              </Link>
            </Empty>
          )}
        </div>
        <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4 xl:grid-cols-5">
          {films?.map((film) => (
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
      </div>
    </div>
  );
}
