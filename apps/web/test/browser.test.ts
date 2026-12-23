import { beforeEach, expect, it, vi } from 'vitest';

/** In a page, an address without a host is on the site itself. Node has no page. */
const inPage = class extends Request {
  constructor(input: string | URL | Request, init?: RequestInit) {
    super(typeof input === 'string' ? new URL(input, 'https://seans.test') : input, init);
  }
};
const page = { cookie: '' };
const calls: { path: string; token: string | null; body: string }[] = [];
let answers: ((path: string) => Response)[] = [];

vi.stubGlobal('Request', inPage);
vi.stubGlobal('document', page);
vi.stubGlobal('fetch', async (input: Request | string) => {
  const request = typeof input === 'string' ? new Request(input, { method: 'POST' }) : input;
  const { pathname } = new URL(request.url);
  if (pathname === '/auth/refresh') {
    const accessToken = `token-${++renewals}`;
    return Response.json({ accessToken, expiresAt: new Date(Date.now() + 900_000) });
  }
  const token = request.headers.get('authorization');
  calls.push({ path: pathname, token, body: await request.text() });
  return answers.shift()?.(pathname) ?? Response.json({ countsAt: null });
});

let renewals = 0;
let api: typeof import('../src/shared/api/browser');
beforeEach(async () => {
  vi.resetModules();
  page.cookie = 'seans_session=ana';
  calls.length = 0;
  answers = [];
  renewals = 0;
  api = await import('../src/shared/api/browser');
});

const refused = () => Response.json({ error: { code: 'login_required' } }, { status: 401 });
const vote = () =>
  api.personalApi.PUT('/api/v1/films/{id}/vote', {
    params: { path: { id: 'f' } },
    body: { value: 9 },
  });

it('sends nothing for somebody who is not logged in', async () => {
  page.cookie = '';
  expect((await vote()).response.status).toBe(401);
  expect(calls).toEqual([]);
});

it('sends a refused request once more, whole, with a new token', async () => {
  answers = [refused];
  expect((await vote()).data).toEqual({ countsAt: null });
  const path = '/api/v1/films/f/vote';
  expect(calls).toEqual([
    { path, token: 'Bearer token-1', body: '{"value":9}' },
    { path, token: 'Bearer token-2', body: '{"value":9}' },
  ]);

  answers = [refused, refused];
  expect((await vote()).response.status).toBe(401);
  expect(calls).toHaveLength(4);
});

it('never sends it again in the name of somebody else', async () => {
  answers = [
    () => {
      page.cookie = 'seans_session=ion';
      return refused();
    },
  ];
  expect((await vote()).response.status).toBe(401);
  expect(calls).toHaveLength(1);
});
