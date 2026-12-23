'use client';

import { usePathname, useRouter } from 'next/navigation';
import { loginLink } from '@/shared/lib/login-link';
import { useMyFilm } from '@/shared/lib/use-my-film';
import { useAccount } from '@/shared/lib/use-session';
import { button } from '@/shared/ui/button';
import { useI18n } from '@/shared/ui/i18n';
import { CheckIcon, PlusIcon } from '@/shared/ui/icons';
import { Problem } from '@/shared/ui/problem';
import { usePendingToggles, useToggleWatchlist } from './use-watchlist';

export function WatchlistButton({ filmId }: { filmId: string }) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const path = usePathname();
  const account = useAccount();
  const saved = useMyFilm(filmId).data?.inWatchlist ?? false;
  const listed = usePendingToggles().get(filmId) ?? saved;
  const toggle = useToggleWatchlist();

  const onClick = () => {
    if (account) toggle.mutate({ account, filmId, add: !listed });
    else router.push(loginLink(locale, path));
  };

  return (
    <div className="grid justify-items-start gap-2">
      <button
        type="button"
        aria-pressed={listed}
        onClick={onClick}
        className={button(listed ? 'chosen' : 'primary', 'min-w-52')}
      >
        {listed ? <CheckIcon /> : <PlusIcon />}
        {listed ? t.watchlist.added : t.watchlist.add}
      </button>
      <Problem error={toggle.error} />
    </div>
  );
}
