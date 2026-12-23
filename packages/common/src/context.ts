import { AsyncLocalStorage } from 'node:async_hooks';

/** Follows one request through logs, gRPC calls and events. */
export interface RequestContext {
  requestId: string;
  accountId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const runInContext = <T>(context: RequestContext, work: () => T): T =>
  storage.run(context, work);

export const currentContext = (): RequestContext | undefined => storage.getStore();

const REQUEST_ID = /^[\w-]{8,64}$/;

/** Accepts a caller's id only if it looks like one: it ends up in our logs. */
export const requestIdFrom = (value: unknown): string =>
  typeof value === 'string' && REQUEST_ID.test(value) ? value : crypto.randomUUID();
