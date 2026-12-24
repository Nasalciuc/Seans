import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, expectProblem, test } from '../support';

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

/** With the lights on and off. */
async function expectNoBarriers(page: Page): Promise<void> {
  for (const theme of ['foaier', 'sala']) {
    await page.evaluate((name) => {
      document.documentElement.dataset.theme = name;
    }, theme);
    const { violations } = await new AxeBuilder({ page }).analyze();
    const summary = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`);
    expect(summary, theme).toEqual([]);
  }
}

for (const path of PAGES) {
  test(`${path} fits the screen and can be used by everyone`, async ({ page }) => {
    await page.goto(path, { waitUntil: 'networkidle' });
    expect(await overflow(page)).toBe(0);
    await expectNoBarriers(page);

    // The narrowest phone, or a laptop on which the text was made four times larger. Then a
    // tablet held upright.
    for (const width of [320, 768]) {
      await page.setViewportSize({ width, height: 640 });
      await expect.poll(() => overflow(page)).toBe(0);
    }
  });
}

test('the menu is in the header only where there is room for it', async ({ page }) => {
  const header = page.locator('header');
  for (const path of ['/ro', '/ru']) {
    await page.setViewportSize({ width: 848, height: 640 });
    await page.goto(path);
    await expect(header.getByRole('navigation')).toBeVisible();
    expect(await header.evaluate((box) => box.scrollWidth - box.clientWidth), path).toBe(0);
    await page.setViewportSize({ width: 847, height: 640 });
    await expect(header.getByRole('navigation')).toBeHidden();
  }
});

test('so does the page of a film in the minute it comes out', async ({ page }) => {
  // For this page it is next year, and the premiere it was waiting for has just begun.
  await page.clock.setFixedTime(Date.now() + 365 * 24 * 60 * 60 * 1000);
  await page.goto('/ro/film/gradina-de-noapte');
  await expect(page.getByText('A apărut chiar acum')).toBeVisible();
  await expectNoBarriers(page);
});

test('an address that leads nowhere gets a page that everyone can use', async ({
  page,
  problems,
}) => {
  await page.goto('/ro/film/nu-exista');
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toHaveText('Filmul ăsta nu e în program');
  await expectNoBarriers(page);
  await expectProblem(problems, /status of 404 .*\/ro\/film\/nu-exista$/);
});
