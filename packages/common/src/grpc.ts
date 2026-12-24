import { setTimeout as sleep } from 'node:timers/promises';
import * as grpc from '@grpc/grpc-js';
import { type GrpcOptions, Transport } from '@nestjs/microservices';
import type { z } from 'zod';
import { currentContext } from './context.js';
import {
  DomainError,
  type ErrorCode,
  type ErrorDetails,
  forbidden,
  invalid,
  unauthenticated,
} from './errors.js';
import type { Role } from './tokens.js';

export type { Metadata } from '@grpc/grpc-js';
export type ServerCall = Pick<grpc.ServerUnaryCall<unknown, unknown>, 'cancelled'>;

/* ---------------------------------------------------------------- types -- */

// biome-ignore lint/suspicious/noExplicitAny: the generated definitions are invariant in both types
type UnaryDefinition = grpc.MethodDefinition<any, any>;
export type GrpcService = Record<string, UnaryDefinition>;

type Request<M> = M extends { requestSerialize: (value: infer T) => Buffer } ? T : never;
type Response<M> = M extends { responseDeserialize: (value: Buffer) => infer T } ? T : never;

export interface CallOptions {
  /** On whose behalf. Only the gateway sets it, after checking the token. */
  identity?: Identity | undefined;
  /** For all of it, the second try included. */
  deadlineMs?: number;
  /** One more try if the service is unreachable. Only for calls that are safe to repeat. */
  retry?: boolean;
}

/** The service's methods as promises. */
export type GrpcClient<S extends GrpcService> = {
  [M in keyof S]: (request: Request<S[M]>, options?: CallOptions) => Promise<Response<S[M]>>;
} & { close(): void };

/** What a controller must implement: one handler per method in the contract. */
export type GrpcHandlers<S extends GrpcService> = {
  [M in keyof S]: (
    request: Request<S[M]>,
    metadata: grpc.Metadata,
    call: ServerCall,
  ) => Promise<Response<S[M]>> | Response<S[M]>;
};

/* ------------------------------------------------------------- identity -- */

export interface Identity {
  accountId: string;
  role: Role;
  sessionId: string;
}

const text = (metadata: grpc.Metadata, key: string): string | undefined =>
  metadata.get(key)[0]?.toString() || undefined;

export function requireIdentity(metadata: grpc.Metadata): Identity {
  const accountId = text(metadata, 'x-account-id');
  const sessionId = text(metadata, 'x-session-id');
  if (!accountId || !sessionId) throw unauthenticated();
  return { accountId, sessionId, role: text(metadata, 'x-role') === 'admin' ? 'admin' : 'user' };
}

export function requireAdmin(metadata: grpc.Metadata): Identity {
  const identity = requireIdentity(metadata);
  if (identity.role !== 'admin') throw forbidden('admin_only');
  return identity;
}

export const requestIdOf = (metadata: grpc.Metadata) => text(metadata, 'x-request-id');

/**
 * For a change that needed something slow first. A caller that has given up may have asked for
 * something else since then, and the older wish must not be the last one to arrive.
 */
export function requireCaller({ cancelled }: ServerCall): void {
  if (cancelled) throw new DomainError('DEADLINE_EXCEEDED', 'caller_gone');
}

/** Services check their own input: the gateway is not the only possible caller. */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw invalid('invalid_request', {
    field: issue?.path.join('.') ?? '',
    message: issue?.message ?? '',
  });
}

/* --------------------------------------------------------------- errors -- */

const STATUS: Record<ErrorCode, grpc.status> = {
  INVALID_ARGUMENT: grpc.status.INVALID_ARGUMENT,
  UNAUTHENTICATED: grpc.status.UNAUTHENTICATED,
  PERMISSION_DENIED: grpc.status.PERMISSION_DENIED,
  NOT_FOUND: grpc.status.NOT_FOUND,
  ALREADY_EXISTS: grpc.status.ALREADY_EXISTS,
  FAILED_PRECONDITION: grpc.status.FAILED_PRECONDITION,
  RESOURCE_EXHAUSTED: grpc.status.RESOURCE_EXHAUSTED,
  UNAVAILABLE: grpc.status.UNAVAILABLE,
  DEADLINE_EXCEEDED: grpc.status.DEADLINE_EXCEEDED,
  INTERNAL: grpc.status.INTERNAL,
};
const CODES = new Map(Object.entries(STATUS).map(([code, status]) => [status, code as ErrorCode]));
const DETAILS_KEY = 'error-details-bin';

export function toGrpcStatus(error: DomainError): grpc.StatusObject {
  const metadata = new grpc.Metadata();
  if (Object.keys(error.details).length > 0) {
    metadata.set(DETAILS_KEY, Buffer.from(JSON.stringify(error.details)));
  }
  return { code: STATUS[error.code], details: error.reason, metadata };
}

/** `film_not_found`. What the library itself has to say, about the connection, is a sentence. */
const REASON = /^[a-z0-9]+(_[a-z0-9]+)*$/;

export function fromGrpcError(error: grpc.ServiceError): DomainError {
  const code = CODES.get(error.code) ?? 'INTERNAL';
  if (REASON.test(error.details)) return new DomainError(code, error.details, detailsOf(error));
  if (code === 'UNAVAILABLE') return new DomainError(code, 'service_unavailable');
  if (code === 'DEADLINE_EXCEEDED') return new DomainError(code, 'service_timeout');
  return new DomainError(code, 'internal');
}

/** Called deep inside the gRPC library: an exception here would end the process. */
function detailsOf({ metadata }: grpc.ServiceError): ErrorDetails {
  try {
    const details: unknown = JSON.parse(String(metadata.get(DETAILS_KEY)[0]));
    const isRecord = typeof details === 'object' && details !== null && !Array.isArray(details);
    return isRecord ? (details as ErrorDetails) : {};
  } catch {
    return {};
  }
}

/* --------------------------------------------------------------- client -- */

const DEFAULT_DEADLINE_MS = 3000;

export function createGrpcClient<S extends GrpcService>(
  service: S,
  url: string,
  channel: grpc.ClientOptions = {},
): GrpcClient<S> {
  const client = new grpc.Client(`dns:///${url}`, grpc.credentials.createInsecure(), {
    // One HTTP/2 connection would pin all traffic to a single replica.
    'grpc.service_config': JSON.stringify({ loadBalancingConfig: [{ round_robin: {} }] }),
    'grpc.keepalive_time_ms': 30_000,
    // Our services are next door. A proxy set for the outside world must not come in between.
    'grpc.enable_http_proxy': 0,
    ...channel,
  });

  const call = (
    method: UnaryDefinition,
    request: unknown,
    identity: Identity | undefined,
    deadline: number,
  ) =>
    new Promise<unknown>((resolve, reject) => {
      client.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        request,
        metadataFor(identity),
        { deadline },
        (error, response) => (error ? reject(fromGrpcError(error)) : resolve(response)),
      );
    });

  const methods = Object.entries(service).map(([name, method]) => [
    name,
    async (
      request: unknown,
      { identity, deadlineMs = DEFAULT_DEADLINE_MS, retry = false }: CallOptions = {},
    ) => {
      const deadline = Date.now() + deadlineMs;
      try {
        return await call(method, request, identity, deadline);
      } catch (error) {
        const unreachable = error instanceof DomainError && error.code === 'UNAVAILABLE';
        const pause = 50 + Math.random() * 100;
        if (!retry || !unreachable || Date.now() + pause >= deadline) throw error;
        await sleep(pause);
        // A busy process wakes up late, and even a call without any time left reaches the service.
        if (Date.now() >= deadline) throw error;
        return call(method, request, identity, deadline);
      }
    },
  ]);

  return { ...Object.fromEntries(methods), close: () => client.close() } as GrpcClient<S>;
}

function metadataFor(identity: Identity | undefined): grpc.Metadata {
  const metadata = new grpc.Metadata();
  const requestId = currentContext()?.requestId;
  if (requestId) metadata.set('x-request-id', requestId);
  if (identity) {
    metadata.set('x-account-id', identity.accountId);
    metadata.set('x-session-id', identity.sessionId);
    metadata.set('x-role', identity.role);
  }
  return metadata;
}

/* --------------------------------------------------------------- server -- */

export function grpcServerOptions(options: {
  package: string;
  services: Record<string, GrpcService>;
  port: number;
}): GrpcOptions {
  return {
    transport: Transport.GRPC,
    options: {
      package: options.package,
      // Generated by ts-proto, so no .proto file is parsed at runtime.
      packageDefinition: Object.fromEntries(
        Object.entries(options.services).map(([name, definition]) => [
          `${options.package}.${name}`,
          definition,
        ]),
      ),
      url: `0.0.0.0:${options.port}`,
      // A stopping instance finishes the calls it has. Only an import lasts longer, and it can
      // be repeated.
      gracefulShutdown: true,
      gracePeriod: 5000,
      channelOptions: {
        // Clients reconnect every few minutes, look the name up again and find new replicas.
        'grpc.max_connection_age_ms': 5 * 60_000,
        'grpc.max_connection_age_grace_ms': 10_000,
      },
    },
  };
}
