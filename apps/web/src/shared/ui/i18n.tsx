'use client';

import { createContext, type ReactNode, useContext } from 'react';
import type { ClientMessages, Locale } from '@/i18n';

interface I18n {
  locale: Locale;
  t: ClientMessages;
}
const Context = createContext<I18n | null>(null);

export function I18nProvider({ locale, t, children }: I18n & { children: ReactNode }) {
  return <Context value={{ locale, t }}>{children}</Context>;
}

export function useI18n(): I18n {
  const value = useContext(Context);
  if (!value) throw new Error('useI18n outside I18nProvider');
  return value;
}
