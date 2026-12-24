import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { contentPolicy } from '../server/csp';

const page = (...scripts: string[]) =>
  `<!doctype html><html><body>${scripts.join('')}</body></html>`;
const hashOf = (code: string) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`;
const scriptsAllowed = (html: string) =>
  contentPolicy(html).header.match(/script-src ([^;]*)/)?.[1] ?? '';

describe('content policy', () => {
  it('names the scripts that carry the page’s data', () => {
    const data = 'self.__next_f.push([1,"1:\\"$Sreact.fragment\\"\\n"])';
    const start = '(self.__next_f=self.__next_f||[]).push([0])';
    const allowed = scriptsAllowed(page(`<script>${start}</script>`, `<script>${data}</script>`));
    expect(allowed).toBe(`'self' ${hashOf(start)} ${hashOf(data)}`);
  });

  it.each([
    ['a plain script', 'alert(1)'],
    ['code after the data', 'self.__next_f.push([1,"x"]);alert(1)'],
    ['code inside the data', 'self.__next_f.push([alert(1)])'],
    ['a second call', 'self.__next_f.push([1,"x"]),fetch("//evil.test")||self.x([1])'],
  ])('does not name %s', (_name, code) => {
    const { header, refused } = contentPolicy(page(`<script>${code}</script>`));
    expect(header).not.toContain('sha256');
    expect(refused).toHaveLength(1);
  });

  it('leaves files and data blocks alone', () => {
    const html = page(
      '<script src="/a.js" async=""></script>',
      '<script type="application/ld+json">{"name":"Sintel"}</script>',
    );
    expect(contentPolicy(html)).toMatchObject({ refused: [] });
    expect(scriptsAllowed(html)).toBe("'self'");
  });

  it('never allows inline scripts in general', () => {
    expect(scriptsAllowed(page())).not.toContain('unsafe');
  });
});
