import {
  type CanActivate,
  type ExecutionContext,
  mixin,
  type Type,
  UseGuards,
} from '@nestjs/common';
import { tooMany } from '@seans/common/errors';
import { type Limit, RateLimiter } from '@seans/common/rate-limit';
import type { FastifyRequest } from 'fastify';

/**
 * Counts per account where there is one, per address otherwise. Thousands of people can share
 * one address behind a mobile operator, so limits on addresses stay wide.
 *
 * On a route with `@Authenticated()`, write this decorator above it: they run from the bottom up,
 * and the account must be known first.
 */
export const Limited = (name: string, max: number, windowSeconds: number) =>
  UseGuards(limitGuard({ name, max, windowSeconds }));

function limitGuard(limit: Limit): Type<CanActivate> {
  class LimitGuard implements CanActivate {
    constructor(private readonly limiter: RateLimiter) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
      const request = context.switchToHttp().getRequest<FastifyRequest>();
      const result = await this.limiter.hit(limit, request.identity?.accountId ?? request.ip);
      if (!result.allowed) throw tooMany('too_many_requests', result.retryAfterSeconds);
      return true;
    }
  }
  Reflect.defineMetadata('design:paramtypes', [RateLimiter], LimitGuard);
  return mixin(LimitGuard);
}
