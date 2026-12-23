import { expect, test } from '../support';

test('the programme opens with the next premiere, and the clock is running', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/ro$/);
  const premiere = page.getByRole('region').first();
  await expect(premiere.getByRole('heading', { level: 1 })).toBeVisible();
  const timer = premiere.getByRole('timer');
  const before = await timer.innerText();
  await expect.poll(() => timer.innerText()).not.toBe(before);
  await expect(page.getByRole('heading', { name: 'Programul săptămânii' })).toBeVisible();
});

test('films can be found by genre, order and kind, and the address remembers', async ({ page }) => {
  await page.goto('/ro/filme');
  await page.getByRole('link', { name: 'Documentar', exact: true }).click();
  await expect(page).toHaveURL(/\/ro\/filme\/documentar$/);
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
  await expect(page.getByRole('link', { name: 'Linia 22' })).toBeVisible();
});

test('the list goes on when asked', async ({ page }) => {
  await page.goto('/ro/filme');
  const tickets = page.getByRole('main').locator('a[href^="/ro/film/"]');
  await expect(tickets).toHaveCount(24);
  await page.getByRole('button', { name: 'Arată mai multe' }).click();
  await expect.poll(() => tickets.count()).toBeGreaterThan(24);
  await expect(page.getByRole('button', { name: 'Arată mai multe' })).toHaveCount(0);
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
});

test('the other language is one press away, on the same page', async ({ page }) => {
  await page.goto('/ro/film/sintel');
  await page.getByRole('link', { name: 'Русская версия' }).click();
  await expect(page).toHaveURL(/\/ru\/film\/sintel$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await expect(page.getByRole('heading', { name: 'Синтел', level: 1 })).toBeVisible();
});

test('a film still to come cannot be rated yet', async ({ page }) => {
  await page.goto('/ro/film/gradina-de-noapte');
  await expect(page.getByText('Notele și recenziile se deschid după premieră.')).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
});

test('the lights stay off after a reload, without a white flash', async ({ page }) => {
  await page.goto('/ro');
  await page.getByRole('button', { name: 'Stinge lumina' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'sala');
  await page.reload({ waitUntil: 'commit' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'sala');
  await expect(page.getByRole('button', { name: 'Aprinde lumina' })).toBeVisible();
});
