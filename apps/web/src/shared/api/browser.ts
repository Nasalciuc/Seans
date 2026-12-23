import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from './schema.gen';
import { dropToken, getToken } from './session';

/** The same for everyone. Never sent with a token, or the CDN could not keep the answers. */
export const publicApi = createClient<paths>({ baseUrl: '' });

/** On behalf of the person logged in. */
export const personalApi = createClient<paths>({ baseUrl: '' });

const withToken: Middleware = {
  async onRequest({ request }) {
    const token = await getToken();
    if (token) request.headers.set('authorization', `Bearer ${token}`);
    return request;
  },
  async onResponse({ request, response }) {
    if (response.status !== 401 || request.headers.has('x-retried')) return response;
    // The key was changed, or the clock here is wrong. A new token settles it, once.
    dropToken();
    const token = await getToken();
    if (!token) return response;
    const retry = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      ...(bodies.has(request) && { body: bodies.get(request) ?? null }),
    });
    retry.headers.set('authorization', `Bearer ${token}`);
    retry.headers.set('x-retried', '1');
    return fetch(retry);
  },
};

/** A request's body can be read once, so the text is kept in case it has to be sent again. */
const bodies = new WeakMap<Request, string>();
const keepBody: Middleware = {
  async onRequest({ request }) {
    if (request.body) bodies.set(request, await request.clone().text());
    return undefined;
  },
};

personalApi.use(keepBody, withToken);
