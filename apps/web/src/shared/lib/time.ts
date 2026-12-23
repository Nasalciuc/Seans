import type { Locale } from '@/i18n';

/** The programme runs on Chișinău time, wherever the page is opened. */
const timeZone = 'Europe/Chisinau';
const tags: Record<Locale, string> = { ro: 'ro-MD', ru: 'ru-MD' };

const formatter = (options: Intl.DateTimeFormatOptions) => {
  const cache = new Map<Locale, Intl.DateTimeFormat>();
  return (locale: Locale, date: Date | string): string => {
    let format = cache.get(locale);
    if (!format) {
      format = new Intl.DateTimeFormat(tags[locale], { timeZone, ...options });
      cache.set(locale, format);
    }
    return format.format(new Date(date));
  };
};

/** 20:00 */
export const formatTime = formatter({ hour: '2-digit', minute: '2-digit', hour12: false });
/** sâmbătă, 19 decembrie */
export const formatDay = formatter({ weekday: 'long', day: 'numeric', month: 'long' });
/** sâmbătă */
export const formatWeekdayName = formatter({ weekday: 'long' });
/** 19 decembrie */
export const formatDayMonth = formatter({ day: 'numeric', month: 'long' });
/** 19 dec. */
export const formatShortDay = formatter({ day: 'numeric', month: 'short' });
/** sâm. */
export const formatWeekday = formatter({ weekday: 'short' });
/** 19 decembrie 2026 */
export const formatDate = formatter({ day: 'numeric', month: 'long', year: 'numeric' });

const isoDay = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short' });
const isoMoment = new Intl.DateTimeFormat('sv-SE', {
  timeZone,
  dateStyle: 'short',
  timeStyle: 'medium',
});

/** The calendar day in Chișinău, as "2026-12-19". */
export const dayOf = (date: Date | string): string => isoDay.format(new Date(date));

export const addDays = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The moment a day begins in Chișinău. */
export function startOfDay(day: string): Date {
  // Read midnight as if it were UTC, then correct by what a clock in Chișinău shows then.
  const guess = Date.parse(`${day}T00:00:00Z`);
  const shown = Date.parse(`${isoMoment.format(guess).replace(' ', 'T')}Z`);
  return new Date(2 * guess - shown);
}

export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
