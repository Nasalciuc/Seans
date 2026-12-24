# Seans: notes for whoever writes code here

A film release platform on microservices. Code, comments, commits and documents are in English;
the interface is in Romanian and Russian.

## Commands

```bash
pnpm secrets           # once: keys and passwords, in .secrets
pnpm infra             # only databases, queue and mailbox: emails at :8026
pnpm migrate && pnpm dev   # the services, from source

pnpm lint && pnpm typecheck && pnpm test && pnpm boundaries   # before every commit
pnpm test:integration  # needs `pnpm infra`

pnpm gen               # after a change in packages/contracts/proto
pnpm --filter @seans/users db:generate   # after a change in that service's schema.ts
```

## Rules that hold the system together

- A service touches only its own database. It meets the others through `@seans/contracts`.
- No transaction stays open across a network call.
- Handlers of events run twice sooner or later: they must end in the same state.
- An event that must not be lost is written in the same transaction as the data (outbox).
- Only the gateway retries, once, and only what can be repeated.
- Identity comes from gRPC metadata, set by the gateway. Never from a request body.
- No HTML depends on who is logged in. Personal data is fetched by the browser.
- A change in a contract must work with the previous version still running.
- A new secret goes into `tools/secrets.mjs`, the Zod schema and the `dev.env` of the service. It is
  read from a file.

`pnpm boundaries` and `buf breaking` check what can be checked. If one of them fails, the rule is
probably right.

## Where things are

- `packages/common`: what every service does the same way (configuration, logs, metrics, gRPC,
  events, cache, limits, shutdown). Look here before writing a helper.
- `apps/<service>/src`: `config.ts`, `schema.ts`, `*.repository.ts` (SQL), `*.service.ts`
  (decisions) and `*.controller.ts` (the door, thin). A service has only those it needs: `users`
  is a door with three queries behind it.

## Style

- The simplest thing that is correct. No layers, options or interfaces for later.
- Comments say why, not what. If a comment explains what, rename something.
- Errors for the caller are a `DomainError` with a stable reason; the site turns it into words.
- Tests run against real Postgres, Valkey and RabbitMQ. Only other services are faked.
- Interface texts: plain words, sentence case, an error says what to do next.

## Traps

- TypeScript is 7. dependency-cruiser still needs an older one, which it gets through
  `packageExtensions`.
- A package published less than a week ago cannot be installed (`minimumReleaseAge`). That is on
  purpose.
