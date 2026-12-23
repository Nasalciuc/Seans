import type { Metadata, StatusObject } from '@grpc/grpc-js';
import {
  type ArgumentsHost,
  applyDecorators,
  type CallHandler,
  Catch,
  Controller,
  type ExecutionContext,
  type NestInterceptor,
  type RpcExceptionFilter,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { finalize, Observable, tap, throwError } from 'rxjs';
import { requestIdFrom, runInContext } from './context.js';
import { DomainError } from './errors.js';
import { type GrpcService, requestIdOf, toGrpcStatus } from './grpc.js';
import { InjectLogger } from './infra.js';
import type { Logger } from './logger.js';
import { grpcServerDuration } from './metrics.js';

/** Expected failures travel to the caller. The rest are logged here and stay here. */
@Catch()
class GrpcErrorFilter implements RpcExceptionFilter<unknown> {
  constructor(@InjectLogger() private readonly logger: Logger) {}

  catch(exception: unknown, _host: ArgumentsHost): Observable<StatusObject> {
    if (exception instanceof DomainError) return throwError(() => toGrpcStatus(exception));
    this.logger.error({ err: exception }, 'call failed');
    return throwError(() => toGrpcStatus(new DomainError('INTERNAL', 'internal')));
  }
}

/** Continues the caller's request id and measures every call. */
class GrpcCallInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const metadata = context.switchToRpc().getContext<Metadata>();
    const requestId = requestIdFrom(requestIdOf(metadata));
    const stop = grpcServerDuration.startTimer({ method: context.getHandler().name });
    // What it stays if the caller gives up: then neither an answer nor an error comes through.
    let code = 'CANCELLED';

    return new Observable((subscriber) =>
      runInContext({ requestId }, () =>
        next
          .handle()
          .pipe(
            tap({
              next: () => {
                code = 'OK';
              },
              error: (error) => {
                code = error instanceof DomainError ? error.code : 'INTERNAL';
              },
            }),
            finalize(() => stop({ code })),
          )
          .subscribe(subscriber),
      ),
    );
  }
}

/**
 * Binds every method of a contract to the controller method with the same name. Together with
 * `implements GrpcHandlers<typeof XService>`, a forgotten method fails to compile.
 */
export function GrpcController(service: string, definition: GrpcService): ClassDecorator {
  return (target) => {
    const { prototype } = target as unknown as { prototype: object };
    for (const method of Object.keys(definition)) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, method);
      if (!descriptor) throw new Error(`${target.name} is missing ${service}.${method}`);
      GrpcMethod(service, method)(prototype, method, descriptor);
    }
    applyDecorators(
      Controller(),
      UseFilters(GrpcErrorFilter),
      UseInterceptors(GrpcCallInterceptor),
    )(target);
  };
}
