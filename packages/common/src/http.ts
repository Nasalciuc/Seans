import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { requestIdFrom, runInContext } from './context.js';
import { DomainError, type ErrorCode } from './errors.js';
import type { Logger } from './logger.js';
import { httpDuration } from './metrics.js';

const HTTP_STATUS: Record<ErrorCode, number> = {
  INVALID_ARGUMENT: 400,
  UNAUTHENTICATED: 401,
  PERMISSION_DENIED: 403,
  NOT_FOUND: 404,
  ALREADY_EXISTS: 409,
  FAILED_PRECONDITION: 409,
  RESOURCE_EXHAUSTED: 429,
  UNAVAILABLE: 503,
  DEADLINE_EXCEEDED: 504,
  INTERNAL: 500,
};

export interface ErrorBody {
  error: { code: string; details?: Record<string, unknown> };
}

/** The one place where a failure becomes an HTTP answer. */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  constructor(private readonly logger: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    const { status, body } = this.describe(exception);
    if (status >= 500) this.logger.error({ err: exception, status }, 'request failed');
    const retryAfter = body.error.details?.retryAfterSeconds;
    if (typeof retryAfter === 'number') reply.header('retry-after', String(retryAfter));
    // "No such film" may stay in the CDN, or made-up addresses would all reach us.
    const cacheable =
      status === 404 && String(reply.getHeader('cache-control')).startsWith('public');
    if (!cacheable) reply.header('cache-control', 'private, no-store');
    reply.status(status).send(body);
  }

  private describe(exception: unknown): { status: number; body: ErrorBody } {
    if (exception instanceof DomainError) {
      const { code, reason, details } = exception;
      const hasDetails = Object.keys(details).length > 0;
      return {
        status: HTTP_STATUS[code],
        body: { error: { code: reason, ...(hasDetails && { details }) } },
      };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code = status === 404 ? 'route_not_found' : 'invalid_request';
      const response = exception.getResponse();
      const details = typeof response === 'object' ? { message: response } : { message: response };
      return { status, body: { error: { code, ...(status === 400 && { details }) } } };
    }
    return { status: 500, body: { error: { code: 'internal' } } };
  }
}

/**
 * @param trustedProxies who may tell us the visitor's address, in `X-Real-Ip`. Trusting everyone
 *   would let any client pick the address its rate limit is counted on.
 */
export function createFastifyAdapter(trustedProxies: string[]): FastifyAdapter {
  return new FastifyAdapter({
    trustProxy: trustedProxies.length > 0 ? trustedProxies : false,
    bodyLimit: 64 * 1024,
    requestTimeout: 20_000,
    // An address that cannot be read, or with a part of over 100 letters, is refused before there
    // is a route, and the filter above never hears of it.
    frameworkErrors: (_error: unknown, _request: unknown, reply: FastifyReply) => {
      reply.status(400).send({ error: { code: 'invalid_request' } } satisfies ErrorBody);
    },
  });
}

export async function configureHttp(app: NestFastifyApplication, logger: Logger): Promise<void> {
  await app.register(fastifyCookie);
  await app.register(fastifyHelmet, { contentSecurityPolicy: false });
  app.useGlobalFilters(new HttpErrorFilter(logger));

  const fastify = app.getHttpAdapter().getInstance();

  fastify.addHook('onRequest', (request: FastifyRequest, reply: FastifyReply, done: () => void) => {
    // Traefik already knows who the visitor is. The list that Fastify looks into has one more
    // address for every proxy in front of Traefik, and we do not know those.
    const visitor = request.raw.headers['x-real-ip'];
    if (visitor) request.raw.headers['x-forwarded-for'] = visitor;

    const requestId = requestIdFrom(request.headers['x-request-id']);
    reply.header('x-request-id', requestId);
    // Nothing is cached unless a route says it is the same for everyone.
    reply.header('cache-control', 'private, no-store');
    runInContext({ requestId }, done);
  });

  fastify.addHook('onResponse', async (request: FastifyRequest, reply: FastifyReply) => {
    const route = request.routeOptions.url ?? 'unknown';
    const { method } = request;
    const status = reply.statusCode;
    httpDuration.observe({ route, method, code: String(status) }, reply.elapsedTime / 1000);
    logger.debug({ route, method, status, ms: Math.round(reply.elapsedTime) }, 'request');
  });
}
