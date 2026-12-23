import type { Locale, Messages } from '@/i18n';
import { CalendarIcon, FilmIcon, PersonIcon, TopIcon } from '@/shared/ui/icons';
import { TabLink } from './nav-link';

/** On a phone, and on a tablet held upright, the menu sits under the thumb. */
export function TabBar({ locale, t }: { locale: Locale; t: Messages }) {
  return (
    <nav
      aria-label={t.nav.main}
      className="fixed inset-x-0 bottom-0 z-10 flex border-t border-line bg-bg pb-[env(safe-area-inset-bottom)] menu:hidden"
    >
      <TabLink href={`/${locale}`} exact icon={<CalendarIcon />}>
        {t.nav.programme}
      </TabLink>
      <TabLink href={`/${locale}/filme`} icon={<FilmIcon />}>
        {t.nav.films}
      </TabLink>
      <TabLink href={`/${locale}/top`} icon={<TopIcon />}>
        {t.nav.top}
      </TabLink>
      <TabLink href={`/${locale}/cont`} icon={<PersonIcon />}>
        {t.account.title}
      </TabLink>
    </nav>
  );
}
