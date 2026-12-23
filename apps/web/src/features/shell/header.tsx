import Link from 'next/link';
import type { Locale, Messages } from '@/i18n';
import { SearchIcon } from '@/shared/ui/icons';
import { AccountLink } from './account-link';
import { LanguageLink } from './language-link';
import { Lights } from './lights';
import { NavLink } from './nav-link';

export function Header({ locale, t }: { locale: Locale; t: Messages }) {
  const { search } = t.client.header;
  return (
    <header className="flex items-center gap-x-4 gap-y-3 py-5 menu:gap-x-6">
      <Link
        href={`/${locale}`}
        className="flex items-baseline gap-1 font-display text-xl font-extrabold tracking-[-0.03em]"
      >
        seans
        <span aria-hidden="true" className="size-2.5 rounded-full bg-accent" />
      </Link>

      <nav aria-label={t.nav.main} className="hidden gap-1 menu:flex">
        <NavLink href={`/${locale}`} exact>
          {t.nav.programme}
        </NavLink>
        <NavLink href={`/${locale}/filme`}>{t.nav.films}</NavLink>
        <NavLink href={`/${locale}/top`}>{t.nav.top}</NavLink>
      </nav>

      {/* On a phone the icons, not the space around them, end where the text ends. */}
      <div className="-mr-3 ml-auto flex items-center gap-1 menu:mr-0 menu:gap-2">
        {/* A plain form: it finds films even before the scripts arrive. */}
        <search className="hidden lg:block">
          <form action={`/${locale}/cauta`}>
            <label className="relative block">
              <span className="sr-only">{search}</span>
              <span className="absolute top-3.5 left-4 text-muted">
                <SearchIcon />
              </span>
              <input
                type="search"
                name="q"
                placeholder={search}
                className="h-12 w-56 rounded-full border-[1.5px] border-line bg-surface pr-4 pl-11 placeholder:text-muted hover:border-muted focus:border-ink focus:outline-none focus-visible:outline-3"
              />
            </label>
          </form>
        </search>
        <Link
          href={`/${locale}/cauta`}
          aria-label={search}
          className="grid size-12 place-items-center rounded-full hover:bg-surface lg:hidden"
        >
          <SearchIcon />
        </Link>
        <Lights />
        <LanguageLink />
        {/* On a phone it is in the bar at the bottom. */}
        <div className="hidden menu:block">
          <AccountLink />
        </div>
      </div>
    </header>
  );
}
