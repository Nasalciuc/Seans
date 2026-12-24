import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messagesFor } from '../src/i18n';
import { alone } from '../src/shared/lib/alone';
import { backoff } from '../src/shared/lib/backoff';
import { deviceName } from '../src/shared/lib/device';
import { fill, formatDuration, formatRating, plural } from '../src/shared/lib/text';
import { addDays, dayOf, formatTime, startOfDay } from '../src/shared/lib/time';
import { widestWord } from '../src/shared/ui/title-width';

describe('plurals', () => {
  const { votes } = messagesFor('ro').client;
  it.each([
    [1, '1 vot'],
    [2, '2 voturi'],
    [19, '19 voturi'],
    [20, '20 de voturi'],
    [101, '101 voturi'],
    [1563, '1.563 de voturi'],
  ])('ro: %d', (n, expected) => expect(plural('ro', n, votes)).toBe(expected));

  it.each([
    [1, '1 голос'],
    [3, '3 голоса'],
    [11, '11 голосов'],
    [21, '21 голос'],
  ])('ru: %d', (n, expected) =>
    expect(plural('ru', n, messagesFor('ru').client.votes)).toBe(expected),
  );
});

describe('time in Chișinău', () => {
  it('knows which day it is there, not here', () => {
    expect(dayOf('2026-12-19T21:59:00Z')).toBe('2026-12-19');
    expect(dayOf('2026-12-19T22:01:00Z')).toBe('2026-12-20');
  });

  it('finds the moment a day starts, in winter and in summer', () => {
    expect(startOfDay('2026-12-20').toISOString()).toBe('2026-12-19T22:00:00.000Z');
    expect(startOfDay('2026-07-20').toISOString()).toBe('2026-07-19T21:00:00.000Z');
  });

  it('moves over the end of a month', () => expect(addDays('2026-12-30', 3)).toBe('2027-01-02'));
  it('shows hours', () => expect(formatTime('ro', '2026-12-19T18:00:00Z')).toBe('20:00'));
});

describe('text', () => {
  it('fills gaps and leaves unknown ones visible', () => {
    expect(fill('{a} și {b}', { a: 1 })).toBe('1 și {b}');
  });
  it('writes durations', () => {
    expect(formatDuration('ro', 108)).toBe('1 h 48 min');
    expect(formatDuration('ru', 120)).toBe('2 ч');
    expect(formatDuration('ro', 15)).toBe('15 min');
  });
  it('writes ratings with a comma', () => expect(formatRating('ro', 8.609)).toBe('8,6'));

  it('has every sentence in both languages, with the same gaps', () => {
    const flat = (value: object, path = ''): [string, string][] =>
      Object.entries(value).flatMap(([key, item]) =>
        typeof item === 'string' ? [[`${path}${key}`, item]] : flat(item, `${path}${key}.`),
      );
    const gaps = (text: string) => (text.match(/\{\w+\}/g) ?? []).toSorted().join();
    const russian = new Map(flat(messagesFor('ru')));
    for (const [key, text] of flat(messagesFor('ro'))) {
      expect(russian.has(key), key).toBe(true);
      // Plural forms may spell the number out: "un vot".
      if (!/\.(one|few|many|other)$/.test(key))
        expect(gaps(russian.get(key) ?? ''), key).toBe(gaps(text));
    }
  });
});

describe('names of devices', () => {
  const iPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15';
  it.each([
    [`${iPhone} (KHTML, like Gecko) CriOS/158.0.0.0 Mobile/15E148 Safari/604.1`, 'Chrome, iPhone'],
    [`${iPhone} (KHTML, like Gecko) FxiOS/161.0 Mobile/15E148 Safari/605.1.15`, 'Firefox, iPhone'],
    [`${iPhone} (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1`, 'Safari, iPhone'],
    [
      'Mozilla/5.0 (Linux; Android 10; K) Chrome/158.0.0.0 Safari/537.36 EdgA/158.0',
      'Edge, Android',
    ],
    ['curl/8.5.0', null],
  ])('%s', (userAgent, name) => expect(deviceName(userAgent)).toBe(name));
});

describe('the width of a title', () => {
  it('is that of its longest word', () =>
    expect(widestWord('Trei ierni')).toBe(widestWord('ierni')));
  it('counts words that must stay together as one', () =>
    expect(widestWord('Любовь\u00a0и\u00a0голуби')).toBeGreaterThan(2 * widestWord('Любовь')));
  it.each([
    // Measured with the font, in ems, with the spacing of the heading.
    ['Ceasornicarul', 8.72],
    ['Противостояние', 10.65],
    ['ПРОТИВОСТОЯНИЕ', 12.37],
  ])('has room for %s, and not much more', (title, measured) => {
    expect(widestWord(title)).toBeGreaterThan(measured);
    expect(widestWord(title)).toBeLessThan(measured * 1.15);
  });
});

describe('backoff', () => {
  it('grows, is random and has a ceiling', () => {
    expect(backoff(0, undefined, () => 1)).toBe(500);
    expect(backoff(3, undefined, () => 1)).toBe(4000);
    expect(backoff(20, undefined, () => 1)).toBe(15_000);
    expect(backoff(3, undefined, () => 0)).toBe(0);
  });
  it('never comes back before the server said, only later', () => {
    expect(backoff(0, 20, () => 0)).toBe(20_000);
    expect(backoff(0, 20, () => 1)).toBe(30_000);
  });
});

describe('one at a time', () => {
  const log: string[] = [];
  const work = (name: string, ms: number, error?: Error) => async () => {
    log.push(`${name} begins`);
    await new Promise((resolve) => setTimeout(resolve, ms));
    log.push(`${name} ends`);
    if (error) throw error;
    return name;
  };
  beforeEach(() => {
    log.length = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  // Node has locks as well.
  it.each([
    ['with locks', () => {}],
    ['without them', () => vi.stubGlobal('navigator', {})],
  ])('%s, in the order of the requests', async (_, prepare) => {
    prepare();
    const failing = alone('a', work('first', 20, new Error('no')));
    const others = [alone('a', work('second', 1)), alone('a', work('third', 1))];
    await expect(failing).rejects.toThrow('no');
    expect(await Promise.all(others)).toEqual(['second', 'third']);
    const names = ['first', 'second', 'third'];
    expect(log).toEqual(names.flatMap((name) => [`${name} begins`, `${name} ends`]));
  });

  it('does not make others wait', async () => {
    vi.stubGlobal('navigator', {});
    await Promise.all([alone('a', work('slow', 20)), alone('b', work('other', 1))]);
    expect(log).toEqual(['slow begins', 'other begins', 'other ends', 'slow ends']);
  });
});
