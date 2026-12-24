/** How wide the capitals of Unbounded 800 are, in ems, measured from the font. */
const WIDTHS: [number, string][] = [
  [0.35, "IÎ!:.,'’-\u00a0"],
  [0.55, '1'],
  [0.7, 'Г?–'],
  [0.78, 'LF7'],
  [0.83, 'EJPTZȚ5ЕЁРТЬ'],
  [0.88, 'RSȘKU234689БЗКЯ'],
  [0.93, 'BCDXYВХЧУПС0'],
  [0.98, 'AĂÂGHNOQVАИЙНОЭ&'],
  [1.05, 'ДЛЦЪ'],
  [1.17, 'Ы'],
  [1.27, 'MМФ'],
  [1.4, 'WШЮЖ'],
  [1.47, 'Щ'],
];
const byLetter = new Map(WIDTHS.flatMap(([width, letters]) => [...letters].map((l) => [l, width])));

const widthOf = (word: string) =>
  [...word.toUpperCase()].reduce((total, letter) => total + (byLetter.get(letter) ?? 1), 0);

/** The width of the longest word: a title breaks at its ordinary spaces, never inside a word. */
export const widestWord = (title: string): number => Math.max(...title.split(' ').map(widthOf));

/**
 * The size, in hundredths of the width, at which the longest word of a heading fits. Its small
 * letters take at most 0.87 of what capitals would, with the narrow spacing of our headings.
 */
export const fittingSize = (title: string): number => 100 / (0.87 * widestWord(title));
