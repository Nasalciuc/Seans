import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const page = { cookie: '' };
vi.stubGlobal('fetch', fetchMock);
vi.stubGlobal('document', page);

let session: typeof import('../src/shared/api/session');
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  fetchMock.mockReset();
  page.cookie = 'seans_session=1';
  session = await import('../src/shared/api/session');
});
afterEach(() => vi.useRealTimers());

const token = (accessToken: string, minutes = 15) =>
  Response.json({
    accessToken,
    expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
  });

it('never asks for a token for a visitor', async () => {
  page.cookie = 'theme=dark';
  expect(await session.getToken()).toBeNull();
  expect(session.getStatus()).toBe('visitor');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('asks once, whoever needs it, and again only when the token is about to expire', async () => {
  fetchMock.mockImplementation(async () => token(`t${fetchMock.mock.calls.length}`));
  expect(await Promise.all([session.getToken(), session.getToken()])).toEqual(['t1', 't1']);
  await vi.advanceTimersByTimeAsync(14 * 60_000);
  expect(await session.getToken()).toBe('t1');
  await vi.advanceTimersByTimeAsync(45_000);
  expect(await session.getToken()).toBe('t2');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('a closed session makes a visitor', async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
  page.cookie = 'seans_session=1';
  const answer = session.getToken();
  page.cookie = '';
  expect(await answer).toBeNull();
  expect(session.getStatus()).toBe('visitor');
});

it('a server that cannot answer does not', async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 503 }));
  const answer = expect(session.getToken()).rejects.toThrow('cannot be renewed now');
  await vi.runAllTimersAsync();
  await answer;
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(session.getStatus()).toBe('member');

  fetchMock.mockImplementation(async () => token('later'));
  expect(await session.getToken()).toBe('later');
});
