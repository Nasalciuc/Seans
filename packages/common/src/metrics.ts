import * as prom from '@prometheus-io/client';

/**
 * Labels are routes, methods and codes. Never an id: one label with a film or an account
 * in it would create millions of time series.
 */
export const registry = new prom.Registry();
prom.collectDefaultMetrics({ register: registry });

const BUCKETS = [0.002, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

export const httpDuration = new prom.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP requests, by route template and status code',
  labelNames: ['route', 'method', 'code'],
  buckets: BUCKETS,
  registers: [registry],
});

export const grpcServerDuration = new prom.Histogram({
  name: 'grpc_server_duration_seconds',
  help: 'gRPC calls served, by method and status',
  labelNames: ['method', 'code'],
  buckets: BUCKETS,
  registers: [registry],
});

export const eventsPublished = new prom.Counter({
  name: 'events_published_total',
  help: 'Events handed to the broker, by type and outcome',
  labelNames: ['type', 'outcome'],
  registers: [registry],
});

export const eventsConsumed = new prom.Counter({
  name: 'events_consumed_total',
  help: 'Events handled, by type and outcome (ok, duplicate, retried, dead)',
  labelNames: ['type', 'outcome'],
  registers: [registry],
});

export const outboxOldest = new prom.Gauge({
  name: 'outbox_oldest_unpublished_seconds',
  help: 'Age of the oldest event still waiting for the broker',
  registers: [registry],
});

export const cacheRequests = new prom.Counter({
  name: 'cache_requests_total',
  help: 'Cache lookups, by cache and result (hit, stale, miss, error)',
  labelNames: ['cache', 'result'],
  registers: [registry],
});

export const rateLimited = new prom.Counter({
  name: 'rate_limited_total',
  help: 'Requests refused by a limit, by limit name',
  labelNames: ['limit'],
  registers: [registry],
});
