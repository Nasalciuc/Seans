import { expect, login, test } from '../support';

test('a page is the same for a visitor and for someone logged in', async ({ page, request }) => {
  await page.goto('/ro/intra?dupa=/ro/film/spring');
  const email = await login(page);
  // Asked for at the same moment. A page is made again now and then, so more than one try is fair.
  await expect(async () => {
    const [visitor, member] = await Promise.all(
      [request, page.request].map(async (who) => (await who.get('/ro/film/spring')).text()),
    );
    expect(member === visitor).toBe(true);
    expect(member).toContain('Primăvara');
    expect(member).not.toContain(email);
  }).toPass({ timeout: 10_000 });
});

test('a script that was not ours does not run', async ({ page, problems }) => {
  await page.goto('/ro');
  const ran = await page.evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'window.broken = true';
    document.body.append(script);
    return 'broken' in window;
  });
  expect(ran).toBe(false);
  const refused = () => problems.findIndex((p) => p.includes('Content Security Policy'));
  await expect.poll(refused).toBeGreaterThanOrEqual(0);
  // The one error that is expected. Any other stays, and fails the test.
  problems.splice(refused(), 1);
});

test('the refresh token is out of reach, and no token is stored', async ({ page, context }) => {
  await page.goto('/ro/intra');
  await login(page);
  const cookie = (await context.cookies()).find((c) => c.name === 'seans_refresh');
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/auth/refresh' });
  const visible = await page.evaluate(() => document.cookie + JSON.stringify(localStorage));
  expect(visible).not.toContain('seans_refresh');
  expect(visible).not.toMatch(/[\w-]{80,}\.[\w-]{40,}/);
});

test('another site cannot use someone’s session', async ({ page, request }) => {
  await page.goto('/ro/intra');
  await login(page);
  const answer = await page.request.post('/auth/refresh', {
    headers: { origin: 'https://evil.test' },
  });
  expect(answer.status()).toBe(403);
  // Whatever the browser says it wants, a page comes with its policy.
  for (const accept of ['text/html', '*/*']) {
    const framed = await request.get('/ro', { headers: { accept } });
    expect(framed.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  }
});

test('what is internal stays inside', async ({ request }) => {
  for (const path of ['/metrics', '/ready', '/api/metrics', '/auth/otp']) {
    const answer = await request.get(path);
    expect([404, 307], path).toContain(answer.status());
  }
  const missing = await request.get('/ro/film/nu-exista');
  expect(missing.status()).toBe(404);
});
