import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from './schema.gen';
import { dropToken, getAccount, getToken } from './session';

/** The same for everyone. Never sent with a token, or the CDN could not keep the answers. */
export const publicApi = createClient<paths>({ baseUrl: '' });

/** On behalf of the person logged in. Without one, nothing is sent and the answer is 401. */
export const personalApi = createClient<paths>({ baseUrl: '' });

/** What it takes to send a request again. A body can be read only once, so the text is kept. */
interface Sent {
  account: string | null;
  token: string;
  body: string;
}
const sent = new WeakMap<Request, Sent>();

const onBehalfOfThePerson: Middleware = {
  async onRequest({ request }) {
    const token = await getToken();
    if (!token) return Response.json({ error: { code: 'login_required' } }, { status: 401 });
    sent.set(request, { account: getAccount(), token, body: await request.clone().text() });
    request.headers.set('authorization', `Bearer ${token}`);
    return request;
  },
  async onResponse({ request, response }) {
    const before = sent.get(request);
    if (response.status !== 401 || !before) return response;
    // The key was changed, or the clock here is wrong. A new token settles it, once.
    dropToken(before.token);
    const token = await getToken();
    // It was somebody else's request if another account is here by now.
    if (!token || getAccount() !== before.account) return response;
    const { url, method, headers, signal } = request;
    const retry = new Request(url, { method, headers, signal, body: before.body || null });
    retry.headers.set('authorization', `Bearer ${token}`);
    return fetch(retry);
  },
};

personalApi.use(onBehalfOfThePerson);
