'use client';

import Link from 'next/link';
import type { Film } from '@/shared/api/types';
import { loginLink } from '@/shared/lib/login-link';
import { useSession } from '@/shared/lib/use-session';
import { button } from '@/shared/ui/button';
import { Empty } from '@/shared/ui/empty';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';
import { Ticket } from '@/shared/ui/ticket';
import { useToggleWatchlist, useWatchlist } from './use-watchlist';

export function Watchlist() {
  const { locale, t } = useI18n();
  const session = useSession();
  const list = useWatchlist();

  if (session === 'visitor') {
    return (
      <Empty title={t.watchlist.loginFirst}>
        <Link href={loginLink(locale, `/${locale}/lista`)} className={button('primary')}>
          {t.header.login}
        </Link>
      </Empty>
    );
  }
  if (list.isError) return <Empty title={errorText(list.error, t, locale)} />;
  if (!list.data) return <div className="min-h-96" aria-busy="true" />;
  if (list.data.films.length === 0) {
    return (
      <Empty title={t.watchlist.empty} text={t.watchlist.emptyText}>
        <Link href={`/${locale}/filme`} className={button('primary')}>
          {t.watchlist.browse}
        </Link>
      </Empty>
    );
  }
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4 xl:grid-cols-5">
      {list.data.films.map((film) => (
        <Item key={film.id} film={film} />
      ))}
    </ul>
  );
}

function Item({ film }: { film: Film }) {
  const { locale, t } = useI18n();
  const toggle = useToggleWatchlist(film.id);
  return (
    <li>
      <Ticket film={film} locale={locale} />
      <button
        type="button"
        onClick={() => toggle.mutate(false)}
        aria-label={`${t.watchlist.remove}: ${film.title}`}
        className={button('quiet', 'text-sm')}
      >
        {t.watchlist.remove}
      </button>
    </li>
  );
}
