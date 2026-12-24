'use client';

import { button } from './button';
import { Empty } from './empty';
import { errorText } from './error-text';
import { useI18n } from './i18n';

interface Question {
  data: unknown;
  error: Error | null;
  refetch: () => unknown;
}

/**
 * In place of a list that could not be read. If an older one is still shown below, nothing that
 * somebody did has failed, so it only says that the list may be out of date.
 */
export function NoAnswer({ to: { data, error, refetch } }: { to: Question }) {
  const { locale, t } = useI18n();
  if (!error) return null;
  const again = (
    <button type="button" onClick={() => refetch()} className={button(data ? 'quiet' : 'plain')}>
      {t.errors.retry}
    </button>
  );
  if (!data) {
    return (
      <Empty alert title={errorText(error, t, locale)}>
        {again}
      </Empty>
    );
  }
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-5 text-sm">
      <p>{t.errors.olderList}</p>
      {again}
    </div>
  );
}
