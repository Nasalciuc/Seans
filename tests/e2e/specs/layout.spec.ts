import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test } from '../support';

// Colours are read right after the lights change, so nothing may still be on its way.
test.use({ contextOptions: { reducedMotion: 'reduce' } });

const PAGES = [
  '/ro',
  '/ru',
  '/ro/filme',
  '/ro/film/sintel',
  '/ru/film/zece-minute-pana-la-marte',
  '/ro/film/ultimul-tramvai',
  '/ro/top',
  '/ro/cauta?q=casa',
  '/ro/intra',
];

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const path of PAGES) {
  test(`${path} fits the screen and can be used by everyone`, async ({ page }) => {
    await page.goto(path, { waitUntil: 'networkidle' });
    expect(await overflow(page)).toBe(0);

    for (const theme of ['foaier', 'sala']) {
      await page.evaluate((name) => {
        document.documentElement.dataset.theme = name;
      }, theme);
      const { violations } = await new AxeBuilder({ page }).analyze();
      const summary = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`);
      expect(summary, theme).toEqual([]);
    }

    // The narrowest phone, or a laptop on which the text was made four times larger.
    await page.setViewportSize({ width: 320, height: 640 });
    await expect.poll(() => overflow(page)).toBe(0);
  });
}
