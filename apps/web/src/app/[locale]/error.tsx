'use client';

import { button } from '@/shared/ui/button';
import { Empty } from '@/shared/ui/empty';
import { useI18n } from '@/shared/ui/i18n';

/** `retry` asks the server for the page again. */
export default function PageError({ retry }: { retry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="py-16">
      <Empty wholePage title={t.errors.pageTitle} text={t.errors.pageText}>
        <button type="button" onClick={() => retry()} className={button('primary')}>
          {t.errors.retry}
        </button>
      </Empty>
    </div>
  );
}
