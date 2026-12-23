import type { Locale } from './locales';
import { type Messages, ro } from './ro';
import { ru } from './ru';

export { isLocale, type Locale, locales } from './locales';
export type { Messages } from './ro';
export type ClientMessages = Messages['client'];

const messages: Record<Locale, Messages> = { ro, ru };

/** On the server only. The browser gets the `client` part of one language, from the layout. */
export const messagesFor = (locale: Locale): Messages => messages[locale];
