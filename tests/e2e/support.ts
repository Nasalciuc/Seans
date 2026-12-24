import { type BrowserContext, test as base, expect, type Page } from '@playwright/test';

const MAILPIT = process.env.E2E_MAILPIT_URL ?? 'http://localhost:8025';

/** Writes down what goes wrong in every page of a browser: exceptions, and errors in the console. */
export function watch(context: BrowserContext, problems: string[]): void {
  context.on('weberror', (event) => problems.push(`exception: ${event.error().message}`));
  context.on('console', (message) => {
    if (message.type() !== 'error') return;
    problems.push(`${message.text()} ${message.location().url}`);
  });
}

/**
 * Every page is watched while it is used: a failed request, a script stopped by the content
 * policy or an exception fails the test, even if the screen looks right.
 */
export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ context }, use) => {
      const problems: string[] = [];
      watch(context, problems);
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

/** By how much the page is wider than the screen. */
export const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Something the test itself has caused. It has to be there, and only it is forgiven. */
export async function expectProblem(problems: string[], expected: RegExp): Promise<void> {
  await expect.poll(() => problems.some((problem) => expected.test(problem))).toBe(true);
  const others = problems.filter((problem) => !expected.test(problem));
  problems.splice(0, problems.length, ...others);
}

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

/** "302 voturi", but "350 de voturi". */
export const votes = (count: number | string = '\\d+') => new RegExp(`^${count}( de)? voturi$`);

/** A change that the server has taken. The page shows it earlier, while it is still on its way. */
export const taken = (page: Page, method: 'PUT' | 'DELETE', path: RegExp) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === method && path.test(response.url()) && response.ok(),
  );
