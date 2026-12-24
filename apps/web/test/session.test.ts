import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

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

/** The server says whose it is: if a test does not, of whoever is in the cookie. */
const body = (accessToken: string, account = page.cookie.split('=')[1] ?? '') => ({
  accessToken,
  expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  account,
});
const token = (...issued: Parameters<typeof body>) => Response.json(body(...issued));

/** An answer that arrives when the test says so. */
const later = () => {
  let arrive = (_: Response) => {};
  fetchMock.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
  return (response: Response) => arrive(response);
};
const requestHasLeft = () => vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());

const forAna = () => session.getToken('ana');
const forIon = () => session.getToken('ion');

it('never asks for a token for a visitor', async () => {
  page.cookie = 'theme=dark';
  expect(session.getAccount()).toBeNull();
  expect(await session.getToken(null)).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('asks once, whoever needs it, and again only when the token is about to expire', async () => {
  fetchMock.mockImplementation(async () => token(`t${fetchMock.mock.calls.length}`));
  expect(await Promise.all([forAna(), forAna()])).toEqual(['t1', 't1']);
  await vi.advanceTimersByTimeAsync(14 * 60_000);
  expect(await forAna()).toBe('t1');
  await vi.advanceTimersByTimeAsync(45_000);
  expect(await forAna()).toBe('t2');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('a closed session makes a visitor', async () => {
  fetchMock.mockImplementation(async () => {
    page.cookie = '';
    return new Response(null, { status: 401 });
  });
  expect(await forAna()).toBeNull();
  expect(session.getAccount()).toBeNull();
});

/** Two tabs of one browser, without locks: what one of them learns, the other one hears. */
async function openTwoTabs() {
  const channels = new Set<EventTarget>();
  class Channel extends EventTarget {
    constructor() {
      super();
      channels.add(this);
    }
    postMessage(data: unknown) {
      for (const other of channels) {
        if (other !== this) other.dispatchEvent(Object.assign(new Event('message'), { data }));
      }
    }
  }
  vi.stubGlobal('window', Object.assign(new EventTarget(), { BroadcastChannel: Channel }));
  vi.stubGlobal('BroadcastChannel', Channel);
  onTestFinished(() => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('BroadcastChannel', undefined);
  });
  const tabs: (typeof session)[] = [];
  for (let i = 0; i < 2; i++) {
    vi.resetModules();
    tabs.push(await import('../src/shared/api/session'));
  }
  return tabs as [typeof session, typeof session];
}

it('a closed session takes nothing from the next person, and the page hears of them', async () => {
  const [here, there] = await openTwoTabs();
  const answerToAna = later();
  const ana = here.getToken('ana');
  await requestHasLeft();
  await there.logIn(async () => {
    page.cookie = ION;
    return body('of-ion');
  });
  const heard = vi.fn();
  here.subscribe(heard);
  answerToAna(new Response(null, { status: 401 }));
  expect(await ana).toBeNull();
  expect(heard).toHaveBeenCalled();
  for (const tab of [here, there]) expect(await tab.getToken('ion')).toBe('of-ion');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps a login for the account it belongs to, when two tabs log in at once', async () => {
  const [here, there] = await openTwoTabs();
  page.cookie = '';
  let enterCode = (_: ReturnType<typeof body>) => {};
  const slow = here.logIn(() => new Promise((resolve) => (enterCode = resolve)));
  await there.logIn(async () => {
    page.cookie = ION;
    return body('of-ion');
  });
  // The cookies of Ana came first, and were replaced. Her answer is read only now.
  enterCode(body('of-ana', 'ana'));
  await slow;
  fetchMock.mockImplementation(async () => token('again-of-ion'));
  expect(await here.getToken('ion')).toBe('again-of-ion');
  expect(await here.getToken('ana')).toBeNull();
});

it('a server that cannot answer does not', async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 503 }));
  const answer = expect(forAna()).rejects.toThrow('cannot be renewed now');
  await vi.runAllTimersAsync();
  await answer;
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(session.getAccount()).toBe('ana');

  fetchMock.mockImplementation(async () => token('later'));
  expect(await forAna()).toBe('later');
});

it('does not use the token of the person who was here before', async () => {
  fetchMock.mockImplementation(async () => token(`t${fetchMock.mock.calls.length}`));
  expect(await forAna()).toBe('t1');
  page.cookie = ION;
  expect(await forAna()).toBeNull();
  expect(await forIon()).toBe('t2');
  page.cookie = '';
  expect(await forIon()).toBeNull();
});

it('throws away an answer that comes after the person has left', async () => {
  const answerToAna = later();
  const waiting = forAna();
  await requestHasLeft();
  page.cookie = '';
  answerToAna(token('of-ana', 'ana'));
  expect(await waiting).toBeNull();
  page.cookie = ANA;
  fetchMock.mockImplementation(async () => token('new'));
  expect(await forAna()).toBe('new');
});

it('does not give the next person the answer meant for the last one', async () => {
  const answerToAna = later();
  const ana = forAna();
  await requestHasLeft();
  page.cookie = ION;
  fetchMock.mockImplementation(async () => token('of-ion'));
  const ion = forIon();
  answerToAna(token('of-ana', 'ana'));
  expect(await ana).toBeNull();
  expect(await ion).toBe('of-ion');
  expect(await forIon()).toBe('of-ion');
});

it('drops only the token that was refused', async () => {
  fetchMock.mockImplementation(async () => token(`t${fetchMock.mock.calls.length}`));
  await forAna();
  session.dropToken('older');
  expect(await forAna()).toBe('t1');
  session.dropToken('t1');
  expect(await forAna()).toBe('t2');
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
  expect(await forIon()).toBe('of-ion');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('does not say goodbye before the server has', async () => {
  fetchMock.mockImplementation(async () => token('t1'));
  await forAna();

  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(session.logOut('ana')).rejects.toMatchObject({ status: 503 });
  fetchMock.mockRejectedValueOnce(new TypeError('no network'));
  await expect(session.logOut('ana')).rejects.toMatchObject({ status: 0 });
  expect(await forAna()).toBe('t1');

  fetchMock.mockImplementationOnce(async () => {
    page.cookie = '';
    return new Response(null, { status: 204 });
  });
  await session.logOut('ana');
  expect(await forAna()).toBeNull();
});

it('does not log out in the middle of a renewal, which would bring the cookies back', async () => {
  browser.locks = locks;
  const answerRenewal = later();
  const waiting = forAna();
  fetchMock.mockImplementation(async () => {
    page.cookie = '';
    return new Response(null, { status: 204 });
  });
  const leaving = session.logOut('ana');
  await vi.advanceTimersByTimeAsync(50);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  answerRenewal(token('t1'));
  expect(await waiting).toBe('t1');
  await leaving;
  expect(await forAna()).toBeNull();
});

it('does not log out whoever has come in the meantime', async () => {
  const listener = vi.fn();
  session.subscribe(listener);
  page.cookie = ION;
  await session.logOut('ana');
  expect(fetchMock).not.toHaveBeenCalled();
  expect(session.getAccount()).toBe('ion');
  expect(listener).toHaveBeenCalled();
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
  const ana = forAna();
  await vi.advanceTimersByTimeAsync(50);
  enterCode();
  await login;
  expect(await ana).toBeNull();
  expect(await forIon()).toBe('of-ion');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('can forget a session that only this browser still believes in, but no other', () => {
  session.forgetSession('ion');
  expect(session.getAccount()).toBe('ana');
  session.forgetSession('ana');
  expect(session.getAccount()).toBeNull();
});
