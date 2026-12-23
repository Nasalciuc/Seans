import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';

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
    await renewal;
    const accessToken = `token-${++renewals}`;
    return Response.json({ accessToken, expiresAt: new Date(Date.now() + 900_000) });
  }
  request.signal.throwIfAborted();
  const token = request.headers.get('authorization');
  calls.push({ path: pathname, token, body: await request.text() });
  return answers.shift()?.(pathname) ?? Response.json({ countsAt: null });
});

let renewals = 0;
/** How long the login service takes. */
let renewal = Promise.resolve();
let api: typeof import('../src/shared/api/browser');
beforeEach(async () => {
  vi.resetModules();
  page.cookie = 'seans_session=ana';
  calls.length = 0;
  answers = [];
  renewals = 0;
  renewal = Promise.resolve();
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

it('knows whose request it was, also when somebody else came while the token was on its way', async () => {
  // The cookie changes after Ana's token has arrived, before the request takes it.
  const session = await import('../src/shared/api/session');
  session.subscribe(() => {
    page.cookie = 'seans_session=ion';
  });
  answers = [refused];
  expect((await vote()).response.status).toBe(401);
  expect(calls.map(({ token }) => token)).toEqual(['Bearer token-1']);
});

it('gives up after a while, on an answer and on a token', async () => {
  const patience = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(patience.signal);
  onTestFinished(() => void vi.restoreAllMocks());
  renewal = new Promise(() => {});
  const waiting = expect(vote()).rejects.toThrow('enough');
  patience.abort(new Error('enough'));
  await waiting;
  expect(calls).toEqual([]);

  // Everybody has the same limit, also who asks for what is public.
  const params = { query: { locale: 'ro' as const } };
  await expect(api.publicApi.GET('/api/v1/genres', { params })).rejects.toThrow('enough');
});
