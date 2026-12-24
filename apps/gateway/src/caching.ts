import {
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { Observable } from 'rxjs';

/**
 * The answer is the same for everyone, so a CDN may keep it, and give the old one while it asks
 * for another. Some browsers do that too, unless they are told `no-cache`, as our site does. If
 * the origin is down, the CDN keeps serving the old answer for up to a day.
 */
export const PublicCache = (seconds: number) => {
  const value = `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${seconds}, stale-if-error=86400`;
  return UseInterceptors({
    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
      context.switchToHttp().getResponse<FastifyReply>().header('cache-control', value);
      return next.handle();
    },
  } satisfies NestInterceptor);
};
