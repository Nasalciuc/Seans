'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { fill, formatDuration, plural } from '../lib/text';
import { useNow } from '../lib/use-now';
import { useI18n } from './i18n';

const DAY = 86_400;
/** Read aloud at these moments, in seconds, and silent in between. */
const ANNOUNCED_MINUTES = [30, 10, 5, 1];

/** The time left, on split-flap digits like the board of an old station. */
export function Countdown({ to }: { to: string }) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const now = useNow();
  const left = now === null ? null : Math.floor(Date.parse(to) / 1000) - now;

  const over = left !== null && left <= 0;

  // The page has something new to show now. Not everyone asks for it in the same second, and
  // whoever gets a copy from before the release asks again: the new page has no countdown. Whoever
  // came later has only found an old page, and does not wait.
  useEffect(() => {
    if (!over) return;
    const isLate = Date.now() - Date.parse(to) > 60_000;
    let timer = setTimeout(ask, isLate ? 1000 : 2000 + Math.random() * 30_000);
    function ask() {
      router.refresh();
      timer = setTimeout(ask, 20_000 + Math.random() * 20_000);
    }
    return () => clearTimeout(timer);
  }, [over, to, router]);

  if (left !== null && left >= 2 * DAY) {
    return (
      <p className="font-semibold">{plural(locale, Math.floor(left / DAY), t.countdown.inDays)}</p>
    );
  }

  const parts = [
    { name: t.countdown.hours, value: left === null ? null : Math.floor(left / 3600) },
    { name: t.countdown.minutes, value: left === null ? null : Math.floor(left / 60) % 60 },
    { name: t.countdown.seconds, value: left === null ? null : left % 60 },
  ];
  const minutes = left === null ? null : Math.ceil(left / 60);
  const lastMinute = left !== null && left <= 60;

  return (
    <div className="grid gap-2">
      {!over && (
        <div className="grid gap-2" role="timer">
          <span className="text-sm font-semibold text-muted">{t.countdown.startsIn}</span>
          {/* For those who listen: to be found when they look for it, never read out by itself. */}
          <span className="sr-only">{minutes !== null && formatDuration(locale, minutes)}</span>
          <span
            aria-hidden="true"
            className="flex items-start gap-2.5 text-[1.75rem] sm:text-[2.125rem]"
          >
            {parts.map(({ name, value }) => (
              <span key={name} className="grid justify-items-center gap-1.5">
                <span className="flex gap-1">
                  {(value === null ? '  ' : String(value).padStart(2, '0'))
                    .split('')
                    .map((digit, i) => (
                      <span key={i} className="flap">
                        <span key={digit} className={value === null ? '' : 'flap-turn'}>
                          <span className={lastMinute ? 'text-[#FFB52E]' : ''}>{digit}</span>
                        </span>
                      </span>
                    ))}
                </span>
                <span className="text-xs text-muted">{name}</span>
              </span>
            ))}
          </span>
        </div>
      )}
      {/* The same element before and after, or the change would not be read aloud. */}
      <p aria-live="polite" className={over ? 'font-semibold text-live' : 'sr-only'}>
        {over && t.countdown.now}
        {!over && minutes !== null && ANNOUNCED_MINUTES.includes(minutes)
          ? fill(plural(locale, minutes, t.countdown.minutesLeft), { n: minutes })
          : ''}
      </p>
    </div>
  );
}
