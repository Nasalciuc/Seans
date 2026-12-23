import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const page = { cookie: '' };
vi.stubGlobal('fetch', fetchMock);
vi.stubGlobal('document', page);
/** Node has them too. Without, another tab can change the cookies while an answer is on its way. */
const { locks } = navigator;
const browser: { locks?: typeof locks } = {};
vi.stubGlobal('navigator', browser);

const ANA = 'seans_session=ana';
const ION = 'seans_session=ion';

let session: typeof import('../src/shared/api/session');
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  fetchMock.mockReset();
  delete browser.locks;
  page.cookie = ANA;
  session = await import('../src/shared/api/session');
});
afterEach(() => vi.useRealTimers());

const body = (accessToken: string, minutes = 15) => ({
  accessToken,
  expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
});
const token = (accessToken: string, minutes = 15) => Response.json(body(accessToken, minutes));

/** An answer that arrives when the test says so. */
const later = () => {
  let arrive = (_: Response) => {};
  fetchMock.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
  return (response: Response) => arrive(response);
};
const requestHasLeft = () => vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());

it('never asks for a token for a visitor', async () => {
  page.cookie = 'theme=dark';
  expect(await session.getToken()).toBeNull();
  expect(session.getAccount()).toBeNull();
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
  fetchMock.mockImplementation(async () => {
    page.cookie = '';
    return new Response(null, { status: 401 });
  });
  expect(await session.getToken()).toBeNull();
  expect(session.getAccount()).toBeNull();
});

it('a server that cannot answer does not', async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 503 }));
  const answer = expect(session.getToken()).rejects.toThrow('cannot be renewed now');
  await vi.runAllTimersAsync();
  await answer;
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(session.getAccount()).toBe('ana');

  fetchMock.mockImplementation(async () => token('later'));
  expect(await session.getToken()).toBe('later');
});

it('does not use the token of the person who was here before', async () => {
  fetchMock.mockImplementation(async () => token(`t${fetchMock.mock.calls.length}`));
  expect(await session.getToken()).toBe('t1');
  page.cookie = ION;
  expect(await session.getToken()).toBe('t2');
  page.cookie = '';
  expect(await session.getToken()).toBeNull();
});

it('throws away an answer that comes after the person has left', async () => {
  const answerToAna = later();
  const waiting = session.getToken();
  await requestHasLeft();
  page.cookie = '';
  answerToAna(token('of-ana'));
  expect(await waiting).toBeNull();
  page.cookie = ANA;
  fetchMock.mockImplementation(async () => token('new'));
  expect(await session.getToken()).toBe('new');
});

it('does not give the next person the answer meant for the last one', async () => {
  const answerToAna = later();
  const ana = session.getToken();
  await requestHasLeft();
  page.cookie = ION;
  fetchMock.mockImplementation(async () => token('of-ion'));
  const ion = session.getToken();
  answerToAna(token('of-ana'));
  expect(await ana).toBeNull();
  expect(await ion).toBe('of-ion');
  expect(await session.getToken()).toBe('of-ion');
});

it('drops only the token that was refused', async () => {
  fetchMock.mockImplementation(async () => token(`t${fetchMock.mock.calls.length}`));
  await session.getToken();
  session.dropToken('older');
  expect(await session.getToken()).toBe('t1');
  session.dropToken('t1');
  expect(await session.getToken()).toBe('t2');
});

it('logs in with the answer, and tells the page', async () => {
  page.cookie = '';
  const listener = vi.fn();
  session.subscribe(listener);
  await session.logIn(async () => {
    page.cookie = ION;
    return body('of-ion');
  });
  expect(listener).toHaveBeenCalled();
  expect(await session.getToken()).toBe('of-ion');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('does not say goodbye before the server has', async () => {
  fetchMock.mockImplementation(async () => token('t1'));
  await session.getToken();

  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(session.logOut()).rejects.toMatchObject({ status: 503 });
  fetchMock.mockRejectedValueOnce(new TypeError('no network'));
  await expect(session.logOut()).rejects.toMatchObject({ status: 0 });
  expect(await session.getToken()).toBe('t1');

  fetchMock.mockImplementationOnce(async () => {
    page.cookie = '';
    return new Response(null, { status: 204 });
  });
  await session.logOut();
  expect(await session.getToken()).toBeNull();
});

it('does not log out in the middle of a renewal, which would bring the cookies back', async () => {
  browser.locks = locks;
  const answerRenewal = later();
  const waiting = session.getToken();
  fetchMock.mockImplementation(async () => {
    page.cookie = '';
    return new Response(null, { status: 204 });
  });
  const leaving = session.logOut();
  await vi.advanceTimersByTimeAsync(50);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  answerRenewal(token('t1'));
  expect(await waiting).toBe('t1');
  await leaving;
  expect(await session.getToken()).toBeNull();
});

it('gives nothing to whoever was here before a login that went first', async () => {
  browser.locks = locks;
  let enterCode = () => {};
  const login = session.logIn(
    () =>
      new Promise((resolve) => {
        enterCode = () => {
          page.cookie = ION;
          resolve(body('of-ion'));
        };
      }),
  );
  // Ana's renewal waits behind it, and by the time its turn comes there is a token, of Ion's.
  const ana = session.getToken();
  await vi.advanceTimersByTimeAsync(50);
  enterCode();
  await login;
  expect(await ana).toBeNull();
  expect(await session.getToken()).toBe('of-ion');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('can forget a session that only this browser still believes in', async () => {
  session.forgetSession();
  expect(session.getAccount()).toBeNull();
});
