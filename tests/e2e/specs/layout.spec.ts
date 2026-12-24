import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, expectProblem, newEmail, overflow, test } from '../support';

// Colours are read right after the lights change, so nothing may still be on its way.
test.use({ contextOptions: { reducedMotion: 'reduce' } });

const PAGES = [
  '/ro',
  '/ru',
  '/ro/filme',
  '/ru/filme',
  '/ro/film/sintel',
  '/ru/film/zece-minute-pana-la-marte',
  '/ro/film/ultimul-tramvai',
  '/ro/top',
  '/ro/cauta?q=casa',
  // Longer than the screen, and it is repeated in the answer.
  `/ro/cauta?q=${'casa'.repeat(20)}`,
  '/ro/intra',
  '/ru/lista',
];

/** Pairs of texts that lie one over the other, as in a box too narrow for both. */
const collisions = (page: Page) =>
  page.evaluate(() => {
    const lines: { text: Node; left: number; right: number; top: number; bottom: number }[] = [];
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = texts.currentNode;
      const element = text.parentElement;
      // Menus are scrolled, or stay in place while the page goes by.
      if (!element?.checkVisibility() || element.closest('.sr-only, nav')) continue;
      const cut = element.closest('.truncate')?.getBoundingClientRect().right ?? Infinity;
      const range = new Range();
      range.selectNode(text);
      for (const { left, right, top, height } of range.getClientRects()) {
        // A line is about twice as tall as its letters.
        const [from, to] = [top + height / 4, top + (height * 3) / 4];
        lines.push({ text, left, right: Math.min(right, cut), top: from, bottom: to });
      }
    }
    return lines.flatMap((a, i) =>
      lines
        .slice(i + 1)
        .filter((b) => b.text !== a.text)
        .filter((b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1)
        .filter((b) => Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top))
        .map((b) => `${a.text.nodeValue} | ${b.text.nodeValue}`),
    );
  });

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
      expect(await collisions(page), `${width}`).toEqual([]);
    }
  });
}

test('a title with a word longer than the screen does not make the page wider', async ({
  page,
}) => {
  await page.route('**/api/v1/search?*', async (route) => {
    const { films } = await (await route.fetch()).json();
    const title = 'Contrarevoluționar'.repeat(4);
    await route.fulfill({ json: { films: films.map((film: object) => ({ ...film, title })) } });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/ro/cauta?q=casa');
  await expect(page.getByRole('main').getByRole('listitem').first()).toContainText('Contrarev');
  expect(await overflow(page)).toBe(0);
  expect(await collisions(page)).toEqual([]);
});

test('there is room for the code too, on the narrowest phone', async ({ page }) => {
  await page.route('**/api/v1/auth/otp', (route) =>
    route.fulfill({ json: { challengeId: crypto.randomUUID(), resendAfterSeconds: 60 } }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/ro/intra');
  await page.getByLabel('Adresa de email').fill(newEmail());
  await page.getByRole('button', { name: 'Trimite codul' }).click();
  await expect(page.getByLabel('Codul din email')).toBeFocused();
  expect(await overflow(page)).toBe(0);
  await expectNoBarriers(page);
});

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

// The second is longer than any address we give, and the last one is in no language.
for (const path of ['/ro/film/nu-exista', `/ro/film/${'a'.repeat(101)}`, '/filme']) {
  test(`${path.slice(0, 18)} leads nowhere, to a page that everyone can use`, async ({
    page,
    problems,
  }) => {
    await page.goto(path);
    const title = page.getByRole('heading', { level: 1 });
    await expect(title).toHaveText('Filmul ăsta nu e în program');
    await expect(page.getByRole('link', { name: 'Înapoi la program' })).toBeVisible();
    await expectNoBarriers(page);
    await expectProblem(problems, new RegExp(`status of 404 .*${path}$`));
  });
}

test('an address that cannot be read is refused, and is no failure of ours', async ({
  request,
}) => {
  for (const path of ['/ro/film/%ff', '/api/v1/films/%ff']) {
    expect((await request.get(path)).status(), path).toBe(400);
  }
});
