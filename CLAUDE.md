# Seans: notes for whoever writes code here

A film release platform on microservices. `README.md` says what it is, `docs/adr` why it is this
way. Code, comments, commits and documents are in English; the interface is in Romanian and
Russian.

## Commands

```bash
pnpm start             # everything in Docker, with films: http://localhost:8080, emails at :8025
pnpm secrets           # once: keys and passwords for the next lines, in .secrets
pnpm infra             # only databases, queue and mailbox: emails at :8026
pnpm migrate && pnpm dev   # services and site from source: http://localhost:3000
pnpm seed              # films for `pnpm dev`; again on another day, it moves the premieres

pnpm lint && pnpm typecheck && pnpm test && pnpm boundaries   # before every commit
pnpm test:integration  # needs `pnpm infra`
pnpm e2e               # needs `pnpm start`, and a browser: see README.md

pnpm gen               # after a change in packages/contracts/proto
pnpm api               # after a change in the gateway's schemas or routes
pnpm --filter @seans/users db:generate   # after a change in that service's schema.ts
```

## Rules that hold the system together

- A service touches only its own database. It meets the others through `@seans/contracts`.
- No transaction stays open across a network call.
- Handlers of events run twice sooner or later: they must end in the same state.
- An event that must not be lost is written in the same transaction as the data (outbox).
- Of the services, only the gateway retries, once, and only what can be repeated.
- Identity comes from gRPC metadata, set by the gateway. Never from a request body.
- No HTML depends on who is logged in. Personal data is fetched by the browser.
- A change in a contract must work with the previous version still running.
- A new secret goes into `tools/secrets.mjs`, `compose.yaml`, the Zod schema and the `dev.env` of
  the service, and `READERS` in `tests/infra/compose.test.ts`. It is read from a file.

`tests/infra`, `pnpm boundaries` and `buf breaking` check what can be checked. If one of them
fails, the rule is probably right.

## Where things are

- `packages/common`: what every service does the same way (configuration, logs, metrics, gRPC,
  events, cache, limits, shutdown). Look here before writing a helper.
- `apps/<service>/src`: `config.ts`, `schema.ts`, `*.repository.ts` (SQL), `*.service.ts`
  (decisions) and `*.controller.ts` (the door, thin). A service has only those it needs: `users`
  is a door with three queries behind it.
- `apps/web/src`: `app` (pages), `features/*` (do not import each other), `shared`. Every
  sentence is in `i18n/ro.ts` and `i18n/ru.ts`, and the types fail if one is missing.
- `apps/web/server`: a small server around Next.js, for the content policy.

## Style

- The simplest thing that is correct. No layers, options or interfaces for later.
- Comments say why, not what. If a comment explains what, rename something.
- Errors for the caller are a `DomainError` with a stable reason; the site turns it into words.
- Tests run against real Postgres, Valkey and RabbitMQ. Only other services are faked.
- Interface texts: plain words, sentence case, an error says what to do next.

## Traps

- Next.js 16.5 is newer than most of what is written about it: its own documentation is in
  `apps/web/node_modules/next/dist/docs`. After an upgrade, look in the log of `web` for
  "inline scripts without a fingerprint".
- TypeScript is 7. Two tools still need an older one: `openapi-typescript` has it in its own
  package, dependency-cruiser through `packageExtensions`.
- A package published less than a week ago cannot be installed (`minimumReleaseAge`). That is on
  purpose.
- The fonts are cut down to the letters of the two languages. A new letter needs new files:
  `apps/web/src/fonts/README.md`.
