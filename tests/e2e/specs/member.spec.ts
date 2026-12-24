import type { Page } from '@playwright/test';
import {
  codeFrom,
  expect,
  expectProblem,
  login,
  newEmail,
  overflow,
  taken,
  test,
  votes,
  votesFor,
  watch,
} from '../support';

/** From now on the server is too busy for this, and only for this. */
const refuse = (page: Page, method: string, url: string) =>
  page.route(url, (route) =>
    route.request().method() === method ? route.fulfill({ status: 503 }) : route.continue(),
  );

/** Votes that this browser has not brought to the server yet. */
const votesWaiting = (page: Page) =>
  page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('seans.vote')));

test('a vote given before logging in is kept, saved and shown in the rating', async ({ page }) => {
  await page.goto('/ro/film/coffee-run');
  const before = await votesFor(page, 'coffee-run');

  await page.getByRole('radio', { name: /^9,/ }).click();
  await expect(page).toHaveURL(/\/ro\/intra\?dupa=/);
  await login(page);

  await expect(page).toHaveURL(/\/ro\/film\/coffee-run$/);
  await expect(page.getByRole('radio', { name: /^9,/ })).toBeChecked();
  // The promise of this phase: a vote changes the rating on the page in under ten seconds.
  await expect(page.getByText(votes())).toHaveText(votes(before + 1), { timeout: 10_000 });

  await page.reload();
  await expect(page.getByRole('radio', { name: /^9,/ })).toBeChecked();
});

test('a vote can be changed, and taken back by pressing it again', async ({ page }) => {
  await page.goto('/ro/intra?dupa=/ro/film/hero');
  await login(page);
  const before = await votesFor(page, 'hero');
  const shown = page.getByText(votes());
  const seat = (value: number) => page.getByRole('radio', { name: new RegExp(`^${value},`) });

  await seat(4).click();
  await expect(shown).toHaveText(votes(before + 1), { timeout: 10_000 });

  const changed = taken(page, 'PUT', /\/vote$/);
  await seat(8).click();
  await expect(page.getByText('Foarte bun')).toBeVisible();
  await changed;
  await page.reload();
  await expect(seat(8)).toBeChecked();

  const takenBack = taken(page, 'DELETE', /\/vote$/);
  await seat(8).click();
  await expect(seat(8)).not.toBeChecked();
  await takenBack;
  await expect(shown).toHaveText(votes(before), { timeout: 12_000 });
});

test('a vote survives a lost connection', async ({ page, context, problems }) => {
  await page.goto('/ro/intra?dupa=/ro/film/charge');
  const known = page.waitForResponse(/\/me\/films\//);
  await login(page);
  await known;
  await expect(page.getByRole('radio')).toHaveCount(10);
  await context.setOffline(true);
  await page.getByRole('radio', { name: /^7,/ }).click();
  await expect(page.getByText('Votul tău e salvat și pleacă singur')).toBeVisible();

  const sent = taken(page, 'PUT', /\/vote$/);
  await context.setOffline(false);
  await sent;
  await page.reload();
  await expect(page.getByRole('radio', { name: /^7,/ })).toBeChecked();
  await expectProblem(problems, /ERR_INTERNET_DISCONNECTED .*\/vote$/);
});

test('a vote in one tab shows in the other, and the later one stays', async ({ page, context }) => {
  await page.goto('/ro/intra?dupa=/ro/film/sprite-fright');
  await login(page);
  const other = await context.newPage();
  await other.goto(page.url());
  const seat = (tab: Page, value: number) =>
    tab.getByRole('radio', { name: new RegExp(`^${value},`) });
  await expect(other.getByRole('radio')).toHaveCount(10);

  await seat(page, 4).click();
  await expect(seat(other, 4)).toBeChecked();
  await seat(other, 9).click();
  await expect(seat(page, 9)).toBeChecked();

  // Either tab may have sent it. Once nothing is waiting, what we see comes from the server.
  await expect.poll(() => votesWaiting(page)).toEqual([]);
  for (const tab of [page, other]) {
    await tab.reload();
    await expect(seat(tab, 9)).toBeChecked();
  }
});

test('an answer from before the vote does not bring the old one back', async ({ page }) => {
  await page.goto('/ro/intra?dupa=/ro/film/charge');
  await login(page);
  const seat = page.getByRole('radio', { name: /^7,/ });
  await expect(seat).not.toBeChecked();

  // The first answer about this person and this film stays on the road until the vote is saved.
  const [answered, road] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  await page.route(
    '**/api/v1/me/films/*',
    async (route) => {
      const response = await route.fetch();
      answered.resolve();
      await road.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const asked = page.waitForRequest(/\/me\/films\//);
  await page.reload();
  const late = (await asked).response();
  await answered.promise;
  await seat.click();
  await expect.poll(() => votesWaiting(page)).toEqual([]);
  road.resolve();
  await (await late)?.finished();
  await expect(seat).toBeChecked();
  await page.reload();
  await expect(seat).toBeChecked();
});

test('a review is written, shown as text, changed and deleted', async ({ page, problems }) => {
  // The page for everyone may need most of a minute to show it.
  test.setTimeout(75_000);
  await page.goto('/ro/intra?dupa=/ro/film/wing-it');
  await login(page);
  // Another try finds the review of the one before it, which failed.
  const mark = crypto.randomUUID();
  const attack = '<img src=x onerror="document.title=\'spart\'"> și <script>alert(1)</script>';
  const text = `Scurt și vesel, cu un final bun. ${mark} ${attack} Bravo${'o'.repeat(200)}!`;
  const listed = (words: string) =>
    page.getByRole('main').getByRole('listitem').filter({ hasText: words });

  await page.getByRole('button', { name: 'Scrie o recenzie' }).click();
  await page.getByLabel('Recenzia ta').fill('Prea scurt');
  await expect(page.getByRole('button', { name: 'Publică recenzia' })).toBeDisabled();
  await page.getByLabel('Recenzia ta').fill(text);
  await page.getByRole('button', { name: 'Publică recenzia' }).click();
  await expect(listed(text)).toBeVisible();

  // The page made for everyone carries it too, and nothing in it runs.
  await expect
    .poll(async () => (await (await page.request.get('/ro/film/wing-it')).text()).includes(mark), {
      timeout: 45_000,
      intervals: [2000],
    })
    .toBe(true);
  await page.reload();
  await expect(listed(text)).toBeVisible();
  await expect(page).toHaveTitle(/^Din mers!/);
  // One long word must not make the page wider than a phone for everybody. The rest is done there.
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await overflow(page)).toBe(0);

  const changed = `La a doua vedere, finalul e și mai bun. ${mark}`;
  await page.getByRole('button', { name: 'Schimbă recenzia' }).click();
  await page.getByLabel('Recenzia ta').fill(changed);
  await page.getByRole('button', { name: 'Salvează schimbările' }).click();
  await expect(listed(changed)).toBeVisible();
  await expect(listed(text)).toHaveCount(0);

  await page.reload();
  await page.getByRole('button', { name: 'Schimbă recenzia' }).click();
  await expect(page.getByLabel('Recenzia ta')).toHaveValue(changed);
  // What the server has agreed to is shown even if it cannot be read again.
  await refuse(page, 'GET', '**/api/v1/me/films/*');
  await page.getByRole('button', { name: 'Șterge recenzia' }).click();
  await expect(page.getByRole('button', { name: 'Scrie o recenzie' })).toBeVisible();
  await expect(listed(mark)).toHaveCount(0);
  await expectProblem(problems, /status of 503 .*\/me\/films\/[\w-]+$/);
});

test('the list of films to see', async ({ page }) => {
  await page.goto('/ro/intra?dupa=/ro/film/trei-ierni');
  await login(page);
  const added = taken(page, 'PUT', /\/me\/watchlist\//);
  await page.getByRole('button', { name: 'Vreau să văd' }).click();
  await expect(page.getByRole('button', { name: 'E pe lista ta' })).toBeVisible();
  await added;

  await page.goto('/ro/lista');
  await expect(page.getByRole('link', { name: 'Trei ierni' })).toBeVisible();
  const removed = taken(page, 'DELETE', /\/me\/watchlist\//);
  await page.getByRole('button', { name: 'Scoate din listă: Trei ierni' }).click();
  await expect(page.getByRole('status').getByText('Lista e goală')).toBeVisible();
  await removed;
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Lista e goală' })).toBeVisible();
});

test('a list that cannot be read again does not pass for the latest one', async ({
  page,
  problems,
}) => {
  await page.goto('/ro/intra?dupa=/ro/lista');
  await login(page);
  await expect(page.getByRole('heading', { name: 'Lista e goală' })).toBeVisible();

  // Without a reload in between, so that the empty list is still in memory.
  await page.getByRole('navigation').getByRole('link', { name: 'Top' }).click();
  await page.getByRole('main').getByRole('link', { name: 'Primăvara' }).click();
  const added = taken(page, 'PUT', /\/me\/watchlist\//);
  await page.getByRole('button', { name: 'Vreau să văd' }).click();
  await added;
  await refuse(page, 'GET', '**/api/v1/me/watchlist?*');
  await page.getByRole('link', { name: 'Contul tău' }).click();
  await page.getByRole('link', { name: 'Vreau să văd' }).click();
  await expect(page.getByText('Lista poate să nu fie la zi')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Lista e goală' })).toHaveCount(0);

  await page.unroute('**/api/v1/me/watchlist?*');
  await page.getByRole('button', { name: 'Încearcă din nou' }).click();
  await expect(page.getByRole('link', { name: 'Primăvara' })).toBeVisible();
  await expect(page.getByText('Lista poate să nu fie la zi')).toHaveCount(0);
  await expectProblem(problems, /status of 503 .*\/me\/watchlist\?locale=ro$/);
});

test('in two tabs, the last press about the list is the one that counts', async ({
  page,
  context,
}) => {
  const add = (tab: Page) => tab.getByRole('button', { name: 'Vreau să văd' });
  const listed = (tab: Page) => tab.getByRole('button', { name: 'E pe lista ta' });
  const answers: string[] = [];
  context.on('response', (response) => {
    if (/\/me\/watchlist\/./.test(response.url())) answers.push(response.request().method());
  });
  await page.goto('/ro/intra?dupa=/ro/film/trei-ierni');
  await login(page);
  const other = await context.newPage();
  const known = other.waitForResponse(/\/me\/films\//);
  await other.goto('/ro/film/spring');
  await known;
  await add(page).click();
  await expect.poll(() => answers).toEqual(['PUT']);
  await page.goto('/ro/film/spring');
  await add(page).click();
  await expect.poll(() => answers).toEqual(['PUT', 'PUT']);

  // The first removal takes a while, so the second waits for it, and the other tab for both.
  await page.goto('/ro/lista');
  await page.route(
    '**/me/watchlist/*',
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    },
    { times: 1 },
  );
  await page.getByRole('button', { name: 'Scoate din listă: Trei ierni' }).click();
  await page.getByRole('button', { name: 'Scoate din listă: Primăvara' }).click();
  await add(other).click();
  await expect.poll(() => answers.slice(2)).toEqual(['DELETE', 'DELETE', 'PUT']);
  await other.reload();
  await expect(listed(other)).toBeVisible();
});

test('the next person at the same computer starts from nothing', async ({ page }) => {
  // Without a reload in between: what the first one left in memory is what matters here.
  const openTheBestFilm = async () => {
    await page.getByRole('navigation').getByRole('link', { name: 'Top' }).click();
    await page.getByRole('main').locator('a[href^="/ro/film/"]').first().click();
    // Offered only after the server has said what this person did here before.
    await expect(page.getByRole('button', { name: 'Scrie o recenzie' })).toBeVisible();
  };
  await page.goto('/ro/intra');
  await login(page);
  await openTheBestFilm();
  const saved = [taken(page, 'PUT', /\/vote$/), taken(page, 'PUT', /\/me\/watchlist\//)];
  await page.getByRole('radio', { name: /^3,/ }).click();
  await page.getByRole('button', { name: 'Vreau să văd' }).click();
  await expect(page.getByRole('button', { name: 'E pe lista ta' })).toBeVisible();
  await Promise.all(saved);

  await page.getByRole('link', { name: 'Contul tău' }).click();
  await page.getByRole('button', { name: 'Ieși din cont' }).click();
  await expect(page).toHaveURL(/\/ro$/);
  await page.getByRole('link', { name: 'Intră în cont' }).click();
  await login(page);
  await openTheBestFilm();
  await expect(page.getByRole('button', { name: 'Vreau să văd' })).toBeVisible();
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
});

test('when the server refuses, the page says so and shows what is true', async ({
  page,
  problems,
}) => {
  await page.goto('/ro/intra?dupa=/ro/film/spring');
  await login(page);
  const added = taken(page, 'PUT', /\/me\/watchlist\//);
  await page.getByRole('button', { name: 'Vreau să văd' }).click();
  await added;

  await refuse(page, 'DELETE', '**/api/v1/me/watchlist/*');
  await page.goto('/ro/lista');
  await page.getByRole('button', { name: 'Scoate din listă: Primăvara' }).click();
  await expect(page.getByText('Nu a mers.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Primăvara' })).toBeVisible();

  await refuse(page, 'DELETE', '**/auth/refresh');
  await page.goto('/ro/cont');
  await page.getByRole('button', { name: 'Ieși din cont' }).click();
  await expect(page.getByText('Nu a mers.')).toBeVisible();
  await expect(page.getByText('Intri cu')).toBeVisible();

  // Whatever else does not answer, one can always leave.
  await page.unroute('**/auth/refresh');
  await refuse(page, 'GET', '**/api/v1/me');
  await page.reload();
  await page.getByRole('button', { name: 'Ieși din cont' }).click();
  await expect(page).toHaveURL(/\/ro$/);
  await expect(page.getByRole('link', { name: 'Intră în cont' })).toBeVisible();

  await expectProblem(problems, /status of 503 .*\/me\/watchlist\/[\w-]+$/);
  await expectProblem(problems, /status of 503 .*\/auth\/refresh$/);
  await expectProblem(problems, /status of 503 .*\/api\/v1\/me$/);
});

test('name, devices and leaving', async ({ page, browser, problems }) => {
  const email = newEmail();
  await page.goto('/ro/intra?dupa=/ro/cont');
  await login(page, email);
  await expect(page.getByText(`Intri cu ${email}`)).toBeVisible();

  // Whoever is logged in has nothing to do on the login page.
  await page.goto('/ro/intra');
  await expect(page).toHaveURL(/\/ro\/cont$/);

  const name = page.getByLabel('Numele tău');
  const save = page.getByRole('button', { name: 'Salvează numele' });
  await refuse(page, 'PATCH', '**/api/v1/me');
  await name.fill('Ștefan');
  await save.click();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expectProblem(problems, /status of 503 .*\/api\/v1\/me$/);
  await page.unroute('**/api/v1/me');
  // What was wrong with that one says nothing about this one.
  await name.fill('Ștefan Țurcanu');
  await expect(name).toHaveAttribute('aria-invalid', 'false');
  await save.click();
  await expect(page.getByText('Numele e salvat')).toBeVisible();

  // A second device: another browser, the same person. It waits a minute for its own code,
  // unless it asks from another address, so the limit is met here on purpose.
  const second = await browser.newContext();
  watch(second, problems);
  const other = await second.newPage();
  await other.goto('/ro/intra');
  await other.getByLabel('Adresa de email').fill(email);
  await other.getByRole('button', { name: 'Trimite codul' }).click();
  await expect(other.getByText('Ți-am trimis deja un cod.')).toBeVisible();
  await expectProblem(problems, /status of 429 .*\/auth\/otp$/);
  await second.close();

  // So the second one in the list is only a story. Once it is closed, it is gone, also when the
  // list cannot be read again. Then the page says that it is an older one.
  const sessions = '**/api/v1/me/sessions';
  const now = new Date().toISOString();
  const device = (isCurrent: boolean) => ({
    id: crypto.randomUUID(),
    createdAt: now,
    lastSeenAt: now,
    userAgent: '',
    isCurrent,
  });
  const both = { sessions: [device(true), device(false)] };
  await page.route(sessions, (route) => route.fulfill({ json: both }));
  await page.route(`${sessions}/*`, (route) => route.fulfill({ status: 204 }));
  await page.reload();
  const disconnect = page.getByRole('button', { name: 'Deconectează', exact: true });
  await expect(disconnect).toBeVisible();
  await refuse(page, 'GET', sessions);
  await disconnect.click();
  await expect(disconnect).toHaveCount(0);
  await expect(page.getByText('(acesta)')).toBeVisible();
  await expect(page.getByText('Lista poate să nu fie la zi')).toBeVisible();
  await expectProblem(problems, /status of 503 .*\/me\/sessions$/);

  await page.getByRole('button', { name: 'Ieși din cont' }).click();
  await expect(page).toHaveURL(/\/ro$/);
  await expect(page.getByRole('link', { name: 'Intră în cont' })).toBeVisible();
  await page.goto('/ro/cont');
  await expect(page.getByText('Ca să-ți vezi contul, intră mai întâi.')).toBeVisible();
});

test('checks a code or asks for another, one at a time and once', async ({ page, problems }) => {
  await page.clock.install();
  await page.goto('/ro/intra');
  const address = page.getByLabel('Adresa de email');
  await address.fill(newEmail());
  const leaving = Promise.withResolvers<void>();
  await page.route(
    '**/api/v1/auth/otp',
    async (route) => {
      await leaving.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await page.getByRole('button', { name: 'Trimite codul' }).click();
  await expect(address, 'the code goes to the one that was sent').not.toBeEditable();
  leaving.resolve();
  const code = page.getByLabel('Codul din email');
  await expect(code).toBeVisible();
  // Only the clock of the page has moved. The server would still say no, so it is not asked.
  await page.clock.fastForward('01:05');
  const another = page.getByRole('button', { name: 'Trimite alt cod' });
  await expect(another).toBeEnabled();

  const [checked, sent] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  await page.route('**/api/v1/auth/verify', async (route) => {
    await checked.promise;
    await route.fulfill({
      status: 400,
      json: { error: { code: 'otp_wrong', details: { attemptsLeft: 4 } } },
    });
  });
  await code.fill('123456');
  await expect(another).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Folosește altă adresă' })).toBeDisabled();
  checked.resolve();
  await expect(another).toBeEnabled();
  await expect(code).toBeFocused();
  await expectProblem(problems, /status of 400 .*\/auth\/verify$/);

  let asked = 0;
  await page.route('**/api/v1/auth/otp', async (route) => {
    asked += 1;
    await sent.promise;
    await route.fulfill({ json: { challengeId: crypto.randomUUID(), resendAfterSeconds: 60 } });
  });
  await another.dblclick();
  await expect(code).toBeDisabled();
  sent.resolve();
  await expect(page.getByRole('button', { name: /^Alt cod peste/ })).toBeDisabled();
  await expect(code).toBeFocused();
  expect(asked).toBe(1);
});

test('a wrong code says how many tries are left', async ({ page, problems }) => {
  await page.clock.install();
  await page.goto('/ro/intra');
  await page.getByLabel('Adresa de email').fill('fara-domeniu@');
  await page.getByRole('button', { name: 'Trimite codul' }).click();
  await expect(page.getByText('Adresa nu pare completă.')).toBeVisible();

  const email = newEmail();
  await page.getByLabel('Adresa de email').fill(email);
  await expect(page.getByText('Adresa nu pare completă.')).toBeHidden();
  await page.getByRole('button', { name: 'Trimite codul' }).click();
  const wrong = (await codeFrom(email)) === '000000' ? '111111' : '000000';
  await page.getByLabel('Codul din email').fill(wrong);
  await expect(page.getByText('Mai ai 4 încercări.')).toBeVisible();
  await expect(page.getByLabel('Codul din email')).toBeFocused();

  // Whoever then asks for another code hears about that. Only the page believes a minute is over.
  await page.clock.fastForward('01:05');
  await page.getByRole('button', { name: 'Trimite alt cod' }).click();
  await expect(page.getByText('Ți-am trimis deja un cod.')).toBeVisible();
  await expect(page.getByText('Mai ai 4 încercări.')).toBeHidden();
  await expectProblem(problems, /status of 429 .*\/auth\/otp$/);
  await expectProblem(problems, /status of 400 .*\/auth\/verify$/);
});
