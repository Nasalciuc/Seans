'use client';

import Link from 'next/link';
import { useSession } from '@/shared/lib/use-session';
import { button } from '@/shared/ui/button';
import { useI18n } from '@/shared/ui/i18n';

export function AccountLink() {
  const { locale, t } = useI18n();
  const member = useSession() === 'member';
  return (
    <Link
      href={member ? `/${locale}/cont` : `/${locale}/intra`}
      prefetch={false}
      // The width is kept, so the header does not jump when we learn who is here.
      className={button('plain', 'min-w-40')}
    >
      {member ? t.header.account : t.header.login}
    </Link>
  );
}
