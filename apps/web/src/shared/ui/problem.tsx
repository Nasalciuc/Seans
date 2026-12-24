'use client';

import { errorText } from './error-text';
import { useI18n } from './i18n';

/** What went wrong, next to the button that did it. Read aloud when it appears. */
export function Problem({ error }: { error: Error | null }) {
  const { locale, t } = useI18n();
  return (
    error && (
      <p role="alert" className="text-sm">
        {errorText(error, t, locale)}
      </p>
    )
  );
}
