import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from './schema.gen';
import { type Account, dropToken, getToken } from './session';

/** Longer than the gateway takes for anything here. A dead connection says nothing for minutes. */
const TIMEOUT_MS = 15_000;

const inTime: Middleware = {
  onRequest: ({ request }) => new Request(request, { signal: AbortSignal.timeout(TIMEOUT_MS) }),
};

/**
 * The same for everyone. Never sent with a token, or the CDN could not keep the answers. The
 * browser asks every time: the copy it has may be from before a change made on this very page.
 */
export const publicApi = createClient<paths>({ baseUrl: '', cache: 'no-cache' });
publicApi.use(inTime);

/**
 * In the name of this account and of no other. If it is not the one logged in by now, nothing is
 * sent and the answer is 401, as for a visitor.
 */
export function personalApi(account: Account) {
  const client = createClient<paths>({ baseUrl: '' });
  client.use(inTime, inTheNameOf(account));
  return client;
}

/** What it takes to send a request again. A body can be read only once, so the text is kept. */
interface Sent {
  token: string;
  body: string;
}

function inTheNameOf(account: Account): Middleware {
  const sent = new WeakMap<Request, Sent>();
  return {
    async onRequest({ request }) {
      const token = await tokenFor(account, request);
      if (!token) return Response.json({ error: { code: 'login_required' } }, { status: 401 });
      sent.set(request, { token, body: await request.clone().text() });
      request.headers.set('authorization', `Bearer ${token}`);
      return request;
    },
    async onResponse({ request, response }) {
      const before = sent.get(request);
      if (response.status !== 401 || !before) return response;
      // The key was changed, or the clock here is wrong. A new token settles it, once.
      dropToken(before.token);
      const token = await tokenFor(account, request);
      if (!token) return response;
      const { url, method, headers, signal } = request;
      const retry = new Request(url, { method, headers, signal, body: before.body || null });
      retry.headers.set('authorization', `Bearer ${token}`);
      return fetch(retry);
    },
  };
}

/** Waits no longer than the request does. The renewal itself goes on: others wait for it too. */
async function tokenFor(account: Account, { signal }: Request): Promise<string | null> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    getToken(account).then(resolve, reject);
  });
}
