'use client';

import { button } from '@/shared/ui/button';
import { Empty } from '@/shared/ui/empty';
import { useI18n } from '@/shared/ui/i18n';

export default function PageError({ reset }: { reset: () => void }) {
  const { t } = useI18n();
  return (
    <div className="py-16">
      <Empty title={t.errors.pageTitle} text={t.errors.pageText}>
        <button type="button" onClick={reset} className={button('primary')}>
          {t.errors.retry}
        </button>
      </Empty>
    </div>
  );
}
