import {
  applyDecorators,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { forbidden, unauthenticated } from '@seans/common/errors';
import type { Identity } from '@seans/common/grpc';
import { AccessTokenVerifier } from '@seans/common/tokens';
import type { FastifyRequest } from 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    identity?: Identity;
  }
}

const requestOf = (context: ExecutionContext) =>
  context.switchToHttp().getRequest<FastifyRequest>();

/** Checks the token here, with a public key: no call, no database. */
@Injectable()
class TokenGuard implements CanActivate {
  constructor(private readonly tokens: AccessTokenVerifier) {}

  canActivate(context: ExecutionContext): boolean {
    const request = requestOf(context);
    const [scheme, token] = request.headers.authorization?.split(' ') ?? [];
    const claims = scheme === 'Bearer' && token ? this.tokens.verify(token) : null;
    if (!claims) throw unauthenticated();
    const { accountId, role, sessionId } = claims;
    request.identity = { accountId, role, sessionId };
    return true;
  }
}

@Injectable()
class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (requestOf(context).identity?.role !== 'admin') throw forbidden('admin_only');
    return true;
  }
}

export const Authenticated = () => applyDecorators(UseGuards(TokenGuard), ApiBearerAuth());
export const AdminOnly = () => applyDecorators(UseGuards(TokenGuard, AdminGuard), ApiBearerAuth());

/** Only on routes marked `@Authenticated()` or `@AdminOnly()`. */
export const CurrentUser = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { identity } = requestOf(context);
  if (!identity) throw new Error('@CurrentUser() on a route without a guard');
  return identity;
});
