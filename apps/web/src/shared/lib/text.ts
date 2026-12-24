import type { Locale } from '@/i18n';

/** Fills the `{gaps}` of a sentence. */
export const fill = (text: string, values: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (gap, name: string) => String(values[name] ?? gap));

export interface PluralForms {
  one: string;
  few: string;
  other: string;
  many?: string;
}

const rules = { ro: new Intl.PluralRules('ro'), ru: new Intl.PluralRules('ru') };

/** "un vot", "3 voturi", "20 de voturi": the language decides, not an `if`. */
export function plural(locale: Locale, n: number, forms: PluralForms): string {
  const form = forms[rules[locale].select(n) as keyof PluralForms] ?? forms.other;
  return fill(form, { n: formatNumber(locale, n) });
}

const numbers = {
  ro: new Intl.NumberFormat('ro-MD', { maximumFractionDigits: 1 }),
  ru: new Intl.NumberFormat('ru-MD', { maximumFractionDigits: 1 }),
};
export const formatNumber = (locale: Locale, n: number): string => numbers[locale].format(n);

const ratings = {
  ro: new Intl.NumberFormat('ro-MD', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  ru: new Intl.NumberFormat('ru-MD', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
};
export const formatRating = (locale: Locale, rating: number): string =>
  ratings[locale].format(rating);

/** A genre in the middle of a sentence: "dramă", but still "SF". */
export const genreInText = (locale: Locale, name: string): string =>
  name === name.toLocaleUpperCase(locale) ? name : name.toLocaleLowerCase(locale);

const HOURS = { ro: 'h', ru: 'ч' };
const MINUTES = { ro: 'min', ru: 'мин' };

export function formatDuration(locale: Locale, total: number): string {
  const [hours, minutes] = [Math.floor(total / 60), total % 60];
  const parts = [hours && `${hours} ${HOURS[locale]}`, minutes && `${minutes} ${MINUTES[locale]}`];
  return parts.filter(Boolean).join(' ');
}
