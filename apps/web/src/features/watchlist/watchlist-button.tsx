'use client';

import { usePathname, useRouter } from 'next/navigation';
import { loginLink } from '@/shared/lib/login-link';
import { useMyFilm } from '@/shared/lib/use-my-film';
import { useSession } from '@/shared/lib/use-session';
import { button } from '@/shared/ui/button';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';
import { CheckIcon, PlusIcon } from '@/shared/ui/icons';
import { useToggleWatchlist } from './use-watchlist';

export function WatchlistButton({ filmId }: { filmId: string }) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const path = usePathname();
  const session = useSession();
  const listed = useMyFilm(filmId).data?.inWatchlist ?? false;
  const toggle = useToggleWatchlist(filmId);

  const onClick = () => {
    if (session === 'member') toggle.mutate(!listed);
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
      {toggle.error && (
        <p role="alert" className="text-sm">
          {errorText(toggle.error, t, locale)}
        </p>
      )}
    </div>
  );
}
