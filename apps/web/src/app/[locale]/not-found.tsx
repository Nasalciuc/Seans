'use client';

import Link from 'next/link';
import { button } from '@/shared/ui/button';
import { Empty } from '@/shared/ui/empty';
import { useI18n } from '@/shared/ui/i18n';

export default function NotFound() {
  const { locale, t } = useI18n();
  return (
    <div className="py-16">
      <p aria-hidden="true" className="font-display text-3xl font-extrabold text-accent">
        404
      </p>
      <Empty wholePage title={t.notFound.title} text={t.notFound.text}>
        <Link href={`/${locale}`} className={button('primary')}>
          {t.notFound.back}
        </Link>
      </Empty>
    </div>
  );
}
