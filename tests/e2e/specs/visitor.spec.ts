import { expect, expectProblem, test } from '../support';

test('the programme opens with the next premiere, and the clock is running', async ({ page }) => {
  // It must not begin during the test, whatever the hour is here.
  await page.clock.install({ time: Date.now() - 6 * 60 * 60 * 1000 });
  await page.goto('/');
  await expect(page).toHaveURL(/\/ro$/);
  const premiere = page.getByRole('region').first();
  await expect(premiere.getByRole('heading', { level: 1 })).toBeVisible();
  const timer = premiere.getByRole('timer');
  // Its places are empty until the page knows what time it is.
  await expect(timer).toHaveText(/\d/);
  const before = await timer.innerText();
  await expect.poll(() => timer.innerText()).not.toBe(before);
  await expect(page.getByRole('heading', { name: 'Programul săptămânii' })).toBeVisible();
});

test('films can be found by genre, order and kind, and the address remembers', async ({ page }) => {
  // On the homepage they only lead to the catalogue: none of them is where the visitor is.
  const genres = page.getByRole('navigation', { name: 'Genuri' });
  const current = genres.locator('[aria-current]');
  await page.goto('/ro');
  await expect(genres).toBeVisible();
  await expect(current).toHaveCount(0);
  await genres.getByRole('link', { name: 'Toate' }).click();
  await expect(page).toHaveURL(/\/ro\/filme$/);
  await expect(current).toHaveText('Toate');
  await genres.getByRole('link', { name: 'Documentar' }).click();
  await expect(page).toHaveURL(/\/ro\/filme\/documentar$/);
  await expect(current).toHaveText('Documentar');
  await expect(page.getByRole('link', { name: 'Satul de sub lac' })).toBeVisible();

  await page.goto('/ro/filme');
  await page.getByLabel('Ce arăt').selectOption('Doar seriale');
  await expect(page).toHaveURL(/tip=seriale/);
  await expect(
    page.getByRole('main').getByRole('listitem').getByRole('link', { name: 'Linia 22' }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sintel' })).toHaveCount(0);

  await page.reload();
  await expect(page.getByLabel('Ce arăt')).toHaveValue('seriale');
  await page.getByRole('main').getByRole('link', { name: 'Linia 22' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Linia 22' })).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('Ce arăt')).toHaveValue('seriale');
  await expect(page.getByRole('link', { name: 'Linia 22' })).toBeVisible();

  // Another one right after the first. The page is not asked for again, or both would wait here
  // for ever, and the list for the first alone comes too late to be shown.
  await page.goto('/ro/filme');
  await page.route('**/ro/filme?*', () => {});
  const { promise: later, resolve: letItCome } = Promise.withResolvers<void>();
  const byYear = '**/api/v1/films?locale=ro&sort=year&upcoming=false&cursor=';
  await page.route(byYear, async (route) => {
    await later;
    await route.continue();
  });
  await page.getByLabel('Ordinea').selectOption('După an');
  await page.getByLabel('Ce arăt').selectOption('Doar seriale');
  await expect(page).toHaveURL(/\?ordine=an&tip=seriale$/);
  await expect(page.getByLabel('Ordinea')).toHaveValue('an');
  const tickets = page.getByRole('main').locator('a[href^="/ro/film/"]');
  await expect(tickets).toHaveCount(1);
  const late = page.waitForResponse(byYear);
  letItCome();
  await (await late).finished();
  // A page with nothing left to do has read that list as well.
  await page.evaluate(() => new Promise<void>((idle) => requestIdleCallback(() => idle())));
  await expect(tickets).toHaveCount(1);

  // A choice shows at once, and does not jump back until the address has changed.
  const premieres = page.getByLabel('Doar premierele care urmează');
  const press = (box: HTMLInputElement) => {
    box.click();
    return box.checked;
  };
  expect(await premieres.evaluate(press)).toBe(true);
  expect(await premieres.evaluate(press)).toBe(false);
  await expect(page).toHaveURL(/\?ordine=an&tip=seriale$/);

  // An empty answer is said, not only shown.
  await page.route('**/api/v1/films?*', (route) =>
    route.fulfill({ json: { films: [], nextCursor: null } }),
  );
  await page.getByLabel('Ordinea').selectOption('Adăugate recent');
  await expect(page.getByRole('status')).toContainText('Niciun film');
});

test('a list that was filtered before keeps its place until it comes', async ({ page }) => {
  const { promise: later, resolve: letItCome } = Promise.withResolvers<void>();
  await page.route('**/api/v1/films?*', async (route) => {
    await later;
    await route.continue();
  });
  await page.goto('/ro/filme?tip=seriale');
  const list = page.locator('main [aria-busy]');
  const tickets = list.getByRole('listitem');
  await expect(list).toHaveAttribute('aria-busy', 'true');
  await expect(tickets).toHaveCount(24);
  letItCome();
  await expect(list).toHaveAttribute('aria-busy', 'false');
  await expect(tickets.getByRole('link', { name: 'Linia 22' })).toBeVisible();
  await expect(tickets.getByRole('link', { name: 'Sintel' })).toHaveCount(0);
});

test('the list goes on when asked, with every film only once', async ({ page }) => {
  await page.goto('/ro/filme');
  const tickets = page.getByRole('main').locator('a[href^="/ro/film/"]');
  await expect(tickets).toHaveCount(24);

  // The last one has lost a few points since, so the next page begins with it.
  const path = await tickets.last().getAttribute('href');
  const answer = await page.request.get(`/api/v1/films/${path?.split('/').at(-1)}?locale=ro`);
  const last = (await answer.json()) as { slug: string };
  expect(path).toBe(`/ro/film/${last.slug}`);
  await page.route('**/api/v1/films?*', async (route) => {
    const response = await route.fetch();
    const next = (await response.json()) as { films: unknown[] };
    next.films.unshift(last);
    await route.fulfill({ response, json: next });
  });
  await page.getByRole('button', { name: 'Arată mai multe' }).click();
  await expect.poll(() => tickets.count()).toBeGreaterThan(24);
  await expect(page.getByRole('main').locator(`a[href="${path}"]`)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Arată mai multe' })).toHaveCount(0);
});

test('a page asks for newer data only if it was made long ago', async ({ page }) => {
  const HOUR_MS = 60 * 60 * 1000;
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/')) asked.push(pathname.replace(/[\da-f-]{36}/, '{id}'));
  });
  // For this visitor it has just been made, even if it waited here since another test.
  await page.clock.setFixedTime(Date.now() - HOUR_MS);
  for (const path of ['/ro/film/sintel', '/ro/filme']) {
    await page.goto(path, { waitUntil: 'networkidle' });
  }
  expect(asked).toEqual([]);

  await page.clock.setFixedTime(Date.now() + HOUR_MS);
  await page.goto('/ro/film/sintel');
  const [film, reviews] = ['/api/v1/films/sintel', '/api/v1/films/{id}/reviews'];
  await expect.poll(() => asked.toSorted()).toEqual([film, reviews]);
  await page.goto('/ro/filme');
  await expect.poll(() => asked.at(-1)).toBe('/api/v1/films');
});

test('nobody finds yesterday’s page behind a link', async ({ request }) => {
  const page = await request.get('/ro');
  // What the browser asks for when somebody presses a link to it.
  const behindLink = await request.get('/ro', { headers: { rsc: '1' } });
  expect(behindLink.headers()['content-type']).toBe('text/x-component');
  for (const answer of [page, behindLink]) {
    const copies = answer.headers()['cache-control'];
    expect(copies).toContain('max-age=0, s-maxage=30');
    expect(copies).not.toContain('stale-while-revalidate');
  }
});

test('search forgives typos and works in both languages', async ({ page }) => {
  await page.goto('/ro/cauta');
  const box = page.getByLabel('Titlu, regizor sau actor');
  await box.pressSequentially('ceasornicrul');
  await expect(page.getByRole('link', { name: /Ceasornicarul/ })).toBeVisible();
  await box.fill('последний трамвай');
  await expect(page.getByRole('link', { name: /Ultimul tramvai/ })).toBeVisible();
  await box.fill('qqqqqq');
  await expect(page.getByRole('heading', { name: /Nu am găsit nimic/ })).toBeVisible();

  // On a narrow screen the search is a link, here to the page that is already open.
  await expect(page).toHaveURL(/q=qqqqqq$/);
  await page.setViewportSize({ width: 800, height: 900 });
  await page.getByRole('link', { name: 'Caută un film' }).click();
  await expect(box).toHaveValue('');
  await expect(page.getByRole('heading', { name: /Nu am găsit nimic/ })).toHaveCount(0);
});

test('what was found before does not pass for the answer to new words', async ({ page }) => {
  await page.goto('/ro/cauta?q=sintel');
  const list = page.getByRole('main').getByRole('list');
  await expect(list).toContainText('Sintel');
  await expect(list).toHaveAttribute('aria-busy', 'false');

  const { promise: later, resolve: letItCome } = Promise.withResolvers<void>();
  await page.route('**/api/v1/search?*', async (route) => {
    await later;
    await route.continue();
  });
  await page.getByLabel('Titlu, regizor sau actor').fill('ceasornicarul');
  await expect(list).toHaveAttribute('aria-busy', 'true');
  letItCome();
  await expect(list).toContainText('Ceasornicarul');
  await expect(list).toHaveAttribute('aria-busy', 'false');
});

test('a search that did not work can be tried again', async ({ page, problems }) => {
  const search = '**/api/v1/search?*';
  await page.route(search, (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto('/ro/cauta?q=sintel');
  await expect(page.getByText('Nu a mers.')).toBeVisible();
  await page.unroute(search);
  await page.getByRole('button', { name: 'Încearcă din nou' }).click();
  await expect(page.getByRole('link', { name: /Sintel/ })).toBeVisible();
  await expect(page.getByText('Nu a mers.')).toHaveCount(0);
  await expectProblem(problems, /status of 503 .*\/api\/v1\/search\?/);
});

test('the other language is one press away, on the same page', async ({ page }) => {
  await page.goto('/ro/film/sintel');
  await page.getByRole('link', { name: 'Русская версия' }).click();
  await expect(page).toHaveURL(/\/ru\/film\/sintel$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await expect(page.getByRole('heading', { name: 'Синтел', level: 1 })).toBeVisible();

  await page.goto('/ro/filme?tip=seriale');
  await page.getByRole('link', { name: 'Русская версия' }).click();
  await expect(page).toHaveURL(/\/ru\/filme\?tip=seriale$/);

  // Search engines hear about both.
  const sitemap = await (await page.request.get('/sitemap.xml')).text();
  for (const locale of ['ro', 'ru']) {
    expect(sitemap).toMatch(new RegExp(`<loc>[^<]*/${locale}/film/sintel</loc>`));
  }
});

test('with the keyboard, the arrows only look at the seats and the space bar takes one', async ({
  page,
}) => {
  // Before the scripts have run, the keys do what the browser wants.
  await page.goto('/ro/film/sintel', { waitUntil: 'networkidle' });
  const seat = (value: number) => page.getByRole('radio', { name: new RegExp(`^${value},`) });
  await seat(1).focus();
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft']) {
    await page.keyboard.press(key);
  }
  await expect(seat(3)).toBeFocused();
  await expect(seat(3)).not.toBeChecked();
  await page.keyboard.press('Space');
  // It waits here for the login, and it is the only one.
  await expect(page).toHaveURL(/\/ro\/intra\?dupa=/);
  const votes = await page.evaluate(() =>
    Object.entries(localStorage).flatMap(([key, vote]) =>
      key.startsWith('seans.vote') ? vote : [],
    ),
  );
  expect(votes).toEqual(['3']);
});

test('a film still to come cannot be rated yet', async ({ page }) => {
  await page.goto('/ro/film/gradina-de-noapte');
  await expect(
    page.getByText('Notele și recenziile se deschid după premieră.'),
    'after a week without `pnpm seed`, this film is out as well',
  ).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
});

test('whoever finds a page from before the premiere gets the new one at once', async ({ page }) => {
  const nextMonth = Date.now() + 30 * 24 * 60 * 60 * 1000;
  await page.clock.install({ time: nextMonth });
  // From here on, time passes only when we say so.
  await page.clock.pauseAt(nextMonth + 1000);
  await page.goto('/ro/film/gradina-de-noapte');
  await expect(page.getByText('A apărut chiar acum')).toBeVisible();
  const again = page.waitForRequest(
    (request) => request.url().includes('/gradina-de-noapte') && request.headers().rsc === '1',
    { timeout: 5000 },
  );
  await page.clock.runFor(1500);
  await again;
});

test('the lights go down for every text at once', async ({ page }) => {
  // The button works as soon as the scripts of the page do.
  await page.goto('/ro/film/sintel', { waitUntil: 'networkidle' });
  const lights = page.getByRole('button', { name: 'Stinge lumina' });
  const wrong = await lights.evaluate((button: HTMLElement) => {
    const colour = (element: Element) => getComputedStyle(element).color;
    // One plain word in each colour of a text, and with it all that look the same.
    const groups = ['--ink', '--muted'].map((name) => {
      const word = document.body.appendChild(document.createElement('span'));
      word.style.color = `var(${name})`;
      const texts = [...document.querySelectorAll('body *')].filter(
        (element) => colour(element) === colour(word),
      );
      return { name, word, texts };
    });
    button.click();
    // Each stopped at its own half, so it does not matter how busy this computer is.
    const changes = document.documentElement.getAnimations() as CSSTransition[];
    for (const change of changes) {
      change.pause();
      change.currentTime = Number(change.effect?.getComputedTiming().duration) / 2;
    }
    return groups.flatMap(({ name, word, texts }) => {
      if (!changes.some(({ transitionProperty }) => transitionProperty === name)) {
        return `${name} does not change slowly`;
      }
      const late = texts.filter((text) => text.isConnected && colour(text) !== colour(word));
      return late.map((text) => text.outerHTML.slice(0, 80));
    });
  });
  expect(wrong).toEqual([]);
});

test('the lights stay off after a reload, without a white flash', async ({ page, problems }) => {
  await page.goto('/ro');
  await page.getByRole('button', { name: 'Stinge lumina' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'sala');

  // What the page looks like when the browser is about to draw it for the first time.
  await page.addInitScript(() => {
    requestAnimationFrame(() => {
      const { theme } = document.documentElement.dataset;
      Object.assign(window, { firstFrame: theme ?? 'light' });
    });
  });
  await page.reload();
  await page.waitForFunction(() => 'firstFrame' in window);
  expect(await page.evaluate('firstFrame')).toBe('sala');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'sala');
  await expect(page.getByRole('button', { name: 'Aprinde lumina' })).toBeVisible();

  // This page is made by the browser alone, and the script in its head does not run.
  await page.goto('/ro/nu-exista');
  await expect(page.getByRole('button', { name: 'Aprinde lumina' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'sala');
  await expectProblem(problems, /status of 404 .*\/ro\/nu-exista$/);
});
