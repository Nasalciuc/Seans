'use client';

import { useLayoutEffect, useSyncExternalStore } from 'react';
import { useI18n } from '@/shared/ui/i18n';
import { LampIcon } from '@/shared/ui/icons';

const KEY = 'seans.theme';
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const isDark = () => document.documentElement.dataset.theme === 'sala';
function show(dark: boolean): void {
  const { dataset } = document.documentElement;
  if (dark) dataset.theme = 'sala';
  else delete dataset.theme;
  for (const listener of listeners) listener();
}
/** A little longer than the change of colours in `globals.css`. */
const DIMMING_MS = 1000;
let dimming: ReturnType<typeof setTimeout> | undefined;

/** Turns the lights of the room off and on. `public/theme.js` remembers the choice. */
export function Lights() {
  const { t } = useI18n();
  const dark = useSyncExternalStore(subscribe, isDark, () => false);

  // The page for a wrong address is made by the browser alone, which then skips the script.
  useLayoutEffect(() => {
    try {
      if (localStorage.getItem(KEY) === 'sala') show(true);
    } catch {
      // Storage can be switched off. The page is light then.
    }
  }, []);

  const toggle = () => {
    const root = document.documentElement;
    root.dataset.dimming = '';
    clearTimeout(dimming);
    dimming = setTimeout(() => delete root.dataset.dimming, DIMMING_MS);
    show(!dark);
    try {
      localStorage.setItem(KEY, dark ? 'foaier' : 'sala');
    } catch {
      // The choice lasts until the page is closed.
    }
  };

  const label = dark ? t.header.lightsOn : t.header.lightsOff;
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className="grid size-12 place-items-center rounded-full hover:bg-surface"
    >
      <LampIcon />
    </button>
  );
}
