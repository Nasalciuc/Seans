import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';

/** In a page, an address without a host is on the site itself. Node has no page. */
const inPage = class extends Request {
  constructor(input: string | URL | Request, init?: RequestInit) {
    super(typeof input === 'string' ? new URL(input, 'https://seans.test') : input, init);
  }
};
const page = { cookie: '' };
const calls: { path: string; token: string | null; body: string }[] = [];
let answers: (() => Response | Promise<Response>)[] = [];

vi.stubGlobal('Request', inPage);
vi.stubGlobal('document', page);
vi.stubGlobal('fetch', async (input: Request | string) => {
  const request = typeof input === 'string' ? new Request(input, { method: 'POST' }) : input;
  const { pathname } = new URL(request.url);
  if (pathname === '/auth/refresh') {
    const accessToken = `token-${++renewals}`;
    await renewal;
    const [, account] = page.cookie.split('=');
    return Response.json({ accessToken, expiresAt: new Date(Date.now() + 900_000), account });
  }
  const token = request.headers.get('authorization');
  calls.push({ path: pathname, token, body: await request.text() });
  const { signal } = request;
  return Promise.race([
    answers.shift()?.() ?? Response.json({ countsAt: null }),
    new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    }),
  ]);
});

/** How many were asked for. */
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
/** Ana's. */
const vote = () =>
  api.personalApi('ana').PUT('/api/v1/films/{id}/vote', {
    params: { path: { id: 'f' } },
    body: { value: 9 },
  });

it('sends nothing for somebody who is not logged in', async () => {
  page.cookie = '';
  expect((await vote()).response.status).toBe(401);
  expect(calls).toEqual([]);
});

it('sends nothing in the name of whoever has come right after the press', async () => {
  const pressed = vote();
  page.cookie = 'seans_session=ion';
  expect((await pressed).response.status).toBe(401);
  expect([calls, renewals]).toEqual([[], 0]);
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

it('gives up after a while, on a token and on an answer', async () => {
  onTestFinished(() => void vi.restoreAllMocks());
  const never = new Promise<never>(() => {});
  const startLimit = () => {
    const limit = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    return () => limit.abort(new Error('enough'));
  };

  let timeIsUp = startLimit();
  renewal = never;
  const forToken = expect(vote()).rejects.toThrow('enough');
  await vi.waitFor(() => expect(renewals).toBe(1));
  timeIsUp();
  await forToken;
  expect(calls).toEqual([]);

  // Everybody has the same limit, also who asks for what is public.
  timeIsUp = startLimit();
  answers = [() => never];
  const params = { query: { locale: 'ro' as const } };
  const forAnswer = expect(api.publicApi.GET('/api/v1/genres', { params })).rejects.toThrow(
    'enough',
  );
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  timeIsUp();
  await forAnswer;
});
