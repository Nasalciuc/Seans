import type { ClientMessages, Locale } from '@/i18n';
import { ApiError } from '../api/error';
import { plural } from '../lib/text';

const KNOWN = ['otp_expired', 'otp_wait', 'otp_too_many', 'film_not_released'] as const;
const isKnown = (code: string): code is (typeof KNOWN)[number] =>
  (KNOWN as readonly string[]).includes(code);

/** Every failure the API can answer with, said so that a person knows what to do next. */
export function errorText(error: unknown, t: ClientMessages, locale: Locale): string {
  if (!(error instanceof ApiError)) return t.errors.generic;
  const { code, details } = error;
  if (error.status === 0) return navigator.onLine ? t.errors.generic : t.errors.offline;
  if (code === 'otp_wrong') return plural(locale, Number(details.attemptsLeft), t.errors.otp_wrong);
  if (code === 'watchlist_full') return t.watchlist.full;
  if (code === 'invalid_request') {
    if (details.field === 'email') return t.errors.email;
    if (details.field === 'code') return t.errors.code;
    if (details.field === 'displayName') return t.errors.displayName;
  }
  if (isKnown(code)) return t.errors[code];
  if (code === 'otp_unavailable' || code === 'otp_busy') return t.errors.otp_unavailable;
  if (error.status === 429) return t.errors.too_many_requests;
  return t.errors.generic;
}
