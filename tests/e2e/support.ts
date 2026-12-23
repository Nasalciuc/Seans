import { test as base, expect, type Page } from '@playwright/test';

const MAILPIT = process.env.E2E_MAILPIT_URL ?? 'http://localhost:8025';

/**
 * Every page is watched while it is used: an error in the console, a script stopped by the
 * content policy or an exception fails the test, even if the screen looks right.
 */
export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(message.text());
      });
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export const newEmail = () =>
  `ana.${Date.now()}.${Math.random().toString(36).slice(2, 8)}@seans.test`;

/** Reads the code out of the email that really arrived. */
export async function codeFrom(email: string): Promise<string> {
  let code = '';
  await expect
    .poll(async () => {
      const query = encodeURIComponent(`to:"${email}"`);
      const response = await fetch(`${MAILPIT}/api/v1/search?query=${query}`);
      const { messages } = (await response.json()) as { messages: { Subject: string }[] };
      code = messages[0]?.Subject.match(/^\d{6}/)?.[0] ?? '';
      return code;
    })
    .toMatch(/^\d{6}$/);
  return code;
}

/** From the login page to wherever it leads. */
export async function login(page: Page, email = newEmail()): Promise<string> {
  await page.getByLabel('Adresa de email').fill(email);
  await page.getByRole('button', { name: 'Trimite codul' }).click();
  await page.getByLabel('Codul din email').fill(await codeFrom(email));
  await expect(page).not.toHaveURL(/\/intra/);
  return email;
}

/** The number right now. The page may still show the one from half a minute ago. */
export async function votesFor(page: Page, slug: string): Promise<number> {
  const response = await page.request.get(`/api/v1/films/${slug}?locale=ro`);
  return ((await response.json()) as { rating: { votes: number } }).rating.votes;
}
