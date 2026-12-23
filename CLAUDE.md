# Seans: notes for whoever writes code here

A film release platform on microservices. Code, comments, commits and documents are in English;
the interface is in Romanian and Russian.

## Commands

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm boundaries   # before every commit
pnpm infra             # databases, queue and mailbox, for the next line
pnpm test:integration  # with the TEST_* variables from .github/workflows/ci.yaml

pnpm gen               # after a change in packages/contracts/proto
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

`pnpm boundaries` and `buf breaking` check what can be checked. If one of them fails, the rule is
probably right.

## Where things are

- `packages/common`: what every service does the same way (configuration, logs, metrics, gRPC,
  events, cache, limits, shutdown). Look here before writing a helper.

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
