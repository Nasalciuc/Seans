import { createHash } from 'node:crypto';

/**
 * The content policy of a page, with the fingerprints of the scripts written inside it.
 *
 * Next puts its data in inline scripts. A static page cannot carry a nonce, because everyone
 * gets the same copy, and allowing every inline script would defeat the policy. So each page
 * names its own scripts by hash, but only those that carry nothing but data: a known prefix
 * around a value that parses as JSON. Anything else, such as a script smuggled in through a
 * review, gets no fingerprint and the browser refuses to run it.
 */
const DATA_SCRIPTS = [
  /^\(self\.__next_f=self\.__next_f\|\|\[\]\)\.push\((.*)\);?$/s,
  /^self\.__next_f\.push\((.*)\);?$/s,
  /^\(globalThis\["TURBOPACK"\] \|\| \(globalThis\["TURBOPACK"\] = \[\]\)\)\.push\((.*)\);?$/s,
];

const SCRIPT = /<script\b([^>]*)>(.*?)<\/script>/gs;
const NOT_CODE = /\btype="(application\/(ld\+)?json|speculationrules)"/;

export interface Policy {
  header: string;
  /** Inline scripts that will be blocked. After an upgrade of Next, this is the thing to watch. */
  refused: string[];
}

export function contentPolicy(html: string): Policy {
  const hashes: string[] = [];
  const refused: string[] = [];
  for (const [, attributes = '', code = ''] of html.matchAll(SCRIPT)) {
    if (/\bsrc=/.test(attributes) || NOT_CODE.test(attributes)) continue;
    if (isOnlyData(code))
      hashes.push(`'sha256-${createHash('sha256').update(code).digest('base64')}'`);
    else refused.push(code.slice(0, 120));
  }
  const directives = [
    "default-src 'self'",
    ["script-src 'self'", ...new Set(hashes)].join(' '),
    // Posters are drawn in the film's own colours, set as custom properties on the element.
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: https://image.tmdb.org",
    'frame-src https://www.youtube-nocookie.com',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  return { header: directives.join('; '), refused };
}

function isOnlyData(code: string): boolean {
  for (const pattern of DATA_SCRIPTS) {
    const argument = pattern.exec(code)?.[1];
    if (argument === undefined) continue;
    try {
      JSON.parse(argument);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
