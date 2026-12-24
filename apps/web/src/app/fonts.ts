import localFont from 'next/font/local';

/**
 * Each font is three files, and the browser takes only those whose letters are on the page.
 * The Latin file comes last in every list because it brings the metrics-adjusted fallback,
 * which has every letter and would hide the files after it.
 */
const unboundedRomanian = localFont({
  src: '../fonts/unbounded-romanian.woff2',
  variable: '--font-unbounded-romanian',
  weight: '200 900',
  declarations: [{ prop: 'unicode-range', value: 'U+0102-0103,U+0218-021B' }],
  adjustFontFallback: false,
  preload: false,
});
const unboundedCyrillic = localFont({
  src: '../fonts/unbounded-cyrillic.woff2',
  variable: '--font-unbounded-cyrillic',
  weight: '200 900',
  declarations: [
    { prop: 'unicode-range', value: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116' },
  ],
  adjustFontFallback: false,
  preload: false,
});
const unboundedLatin = localFont({
  src: '../fonts/unbounded-latin.woff2',
  variable: '--font-unbounded-latin',
  weight: '200 900',
});

const onestRomanian = localFont({
  src: '../fonts/onest-romanian.woff2',
  variable: '--font-onest-romanian',
  weight: '100 900',
  declarations: [{ prop: 'unicode-range', value: 'U+0102-0103,U+0218-021B' }],
  adjustFontFallback: false,
  preload: false,
});
const onestCyrillic = localFont({
  src: '../fonts/onest-cyrillic.woff2',
  variable: '--font-onest-cyrillic',
  weight: '100 900',
  declarations: [
    { prop: 'unicode-range', value: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116' },
  ],
  adjustFontFallback: false,
  preload: false,
});
const onestLatin = localFont({
  src: '../fonts/onest-latin.woff2',
  variable: '--font-onest-latin',
  weight: '100 900',
});

const jetbrainsDigits = localFont({
  src: '../fonts/jetbrains-mono-digits.woff2',
  variable: '--font-jetbrains-digits',
  weight: '100 800',
  adjustFontFallback: false,
  preload: false,
});

export const fontVariables = [
  unboundedRomanian,
  unboundedCyrillic,
  unboundedLatin,
  onestRomanian,
  onestCyrillic,
  onestLatin,
  jetbrainsDigits,
]
  .map((font) => font.variable)
  .join(' ');
