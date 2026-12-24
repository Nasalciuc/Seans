# Seans

A site where films have an hour. It shows this week's programme, counts down to the next premiere
and opens ratings and reviews once the film is out. Behind it is a set of small services built for
the moment when everyone arrives at once.

![The programme: tonight's premiere, its hour and a countdown](docs/images/programme.png)

<p>
  <img src="docs/images/film-dark.png" width="640" alt="A film page with the lights off">
  <img src="docs/images/phone.png" width="195" alt="The programme on a phone">
</p>

## Run it

You need Docker, [Node 26](https://nodejs.org) and [pnpm 12](https://pnpm.io).

```bash
pnpm install
pnpm start
```

- <http://localhost:8080> is the site.
- <http://localhost:8025> is the mailbox where login codes arrive.
- <http://localhost:8080/api/docs> is the API.

`pnpm stop` turns it off. `docker compose down -v` also deletes the data. You need that second one
if you delete `.secrets` or clone the repository again: the databases remember the old passwords.

### Five minutes with it

1. Open a film that is already out, such as Sintel, and rate it before logging in. The vote waits,
   you log in with the code from the mailbox, and the vote leaves by itself. Within a few seconds it
   is counted with the others.
2. Open the browser's tools, go offline and rate another film. Come back online.
3. Search for `ceasornicrul`, without diacritics and with a typo, or for `последний трамвай`.
4. Press the lamp. Switch to Russian.
5. Stop something: `docker compose stop rating redis-cache rabbitmq`. The pages still open.

## How it is built

```mermaid
flowchart LR
  browser([Browser]) --> traefik[Traefik]
  traefik -->|pages| web["web<br/>Next.js"]
  traefik -->|/api| gateway["gateway<br/>REST"]
  traefik -->|/auth/refresh| auth
  web -->|public API| gateway
  gateway -->|gRPC| auth
  gateway -->|gRPC| users
  gateway -->|gRPC| catalog
  gateway -->|gRPC| rating
  rating -->|a film it has not heard of| catalog
  auth -. login code .-> mq{{RabbitMQ}}
  rating -. new average .-> mq
  catalog -. release date .-> mq
  mq -.-> notification --> smtp([Email])
  mq -.-> catalog
  mq -.-> rating
```

| Service        | Owns                                                                                   |
| -------------- | -------------------------------------------------------------------------------------- |
| `web`          | The pages. The same HTML for everyone, so a CDN can hold it.                           |
| `gateway`      | The only public API. Checks tokens and limits, asks the services, adds the answers up. |
| `auth`         | Accounts, one-time codes, sessions.                                                    |
| `users`        | Names and languages.                                                                   |
| `catalog`      | Films, the programme, search, import from TMDB.                                        |
| `rating`       | Votes, averages, reviews, the list of films to see.                                    |
| `notification` | Emails, and which of them have already left.                                           |

NestJS 12 on Fastify, Next.js 16, TypeScript 7, Postgres 18 (one database per service), Valkey,
RabbitMQ, Protobuf, Traefik. One repository with pnpm and Turborepo.

### What happens to a vote

```mermaid
sequenceDiagram
  participant B as Browser
  participant G as gateway
  participant R as rating
  participant P as Postgres
  B->>B: write it down, show it at once
  B->>G: PUT /api/v1/films/{id}/vote
  G->>R: PutVote
  R->>P: one statement: the vote and what it changed
  R-->>B: saved
  loop once a second
    R->>P: add up what changed
  end
  B->>G: has the average moved?
  G-->>B: 8.1, 642 votes
```

Nobody waits for the row that holds the average, so a popular film does not slow its own voters
down. The reasons for this and for five other choices are in [docs/adr](docs/adr/README.md).

### If something is down

| Stopped       | What people notice                                                              |
| ------------- | ------------------------------------------------------------------------------- |
| `redis-cache` | Lists and films come a little later. The database answers instead.              |
| `redis-state` | Nobody can log in. Those who are already in can vote and write.                 |
| `rabbitmq`    | The same, and the averages in lists stay as they were until it is back.         |
| `auth`        | Nobody can log in. Once an access token has expired, votes wait in the browser. |
| `rating`      | Films open with the last known average. Votes wait in the browser.              |
| `catalog`     | Pages already made stay up. New ones say that they could not load.              |

## Tests

```bash
pnpm lint && pnpm typecheck && pnpm boundaries
pnpm test                 # logic, and the rules about Docker Compose

pnpm infra                # databases, queue and mailbox; the demo may run next to them
pnpm test:integration     # against those

pnpm --filter @seans/e2e exec playwright install chromium    # once; on Linux add --with-deps
pnpm start && pnpm e2e    # in that browser, against the whole system
```

Wait ten minutes before you run the last line again: one address gets only so many login codes.

Some of the questions they answer:

- 10,000 votes, a hundred at a time, with double clicks and changed minds: is the histogram exact?
- An event arrives twice, or late: does anything change?
- A replica is added while the others work: does it get its share?
- Can anything except Traefik be reached from outside? Can a script in a review run?
- Does an accessibility checker find anything, in both colour themes, on a laptop and on a phone?

## Development

```bash
pnpm secrets                 # once: keys and passwords, in .secrets
pnpm infra                   # databases, queue and mailbox (http://localhost:8026)
pnpm migrate && pnpm dev     # everything else from source, on http://localhost:3000
```

`pnpm dev` keeps running. In another terminal, `pnpm seed` brings the films.

Real films, in the demo that `pnpm start` runs: put a free token from
[TMDB](https://www.themoviedb.org/settings/api) in `.secrets/tmdb_token`, then
`docker compose restart catalog && docker compose run --rm tmdb 500`.

On a server, run `node tools/secrets.mjs`. Write the address of your mail provider over the one in
`.secrets/smtp_url`, and that of the proxy in front of the site in `infra/traefik/traefik.yaml`.
Then:

```bash
PORT=127.0.0.1:8080 SITE_URL=https://… MAIL_FROM='Seans <…>' ADMIN_EMAILS=… \
  docker compose -f compose.yaml up -d --build
```

`MAIL_FROM` is an address from which your provider lets you send, or no login code will arrive.

The site itself speaks only HTTP. It expects a proxy in front of it, to handle HTTPS and to send the
visitor's address in `X-Real-IP`. With this `PORT`, only a proxy on the same machine reaches it. For
one on another machine, write a private address and let nobody but the proxy in. That takes
[rules made for Docker](https://docs.docker.com/engine/network/packet-filtering-firewalls/), because
it goes around `ufw`. Without a `PORT`, the site is open to everyone, and logins could go around
HTTPS. And if Traefik does not know the proxy when it starts, every visitor seems to come from the
same place and shares the same limits.

## What is not here yet

- **Watching films together.** The next phase: video services in Go, synchronized releases and
  halls with seats.
- **Certificates between services.** Inside the private network they trust each other.
- **A second factor for administrators**, moderation of reviews, changing the email address.
- **Traces and dashboards.** The services have `/metrics` and, like `web`, write logs in JSON.
  Nothing collects them.

## Credits

The films with an open licence are by the [Blender Foundation](https://studio.blender.org), under
CC BY. The others are invented. This product uses the TMDB API but is not endorsed or certified by
TMDB. Fonts: Unbounded, Onest and JetBrains Mono, under the SIL Open Font License.
