# 6. Compose is closed by default

**Problem.** Docker opens a published port to the world even on a server where `ufw` says
otherwise. One `ports: "5432:5432"` copied from a tutorial puts the database on the internet. And
on one flat network, whoever breaks into any container can talk to all of them.

**Decision.**

- Only Traefik publishes a port. Development tools bind to `127.0.0.1`, in another file.
- Networks follow who needs whom. Next.js, which runs the most code we did not write, sees only
  Traefik and the public API. The gateway sees services, but no database. Only two services can
  call the outside world.
- Containers run as ordinary users, without capabilities, on read-only files.
- Secrets are files, because environment variables leak through `docker inspect` and crash
  reports. Each service has its own database and two roles: one that owns the tables, for
  migrations, and one that can only read and write rows.

These rules are tests (`tests/infra`), so a hurried change fails before it is merged.

**What is left open.** Services that share the data network can reach each other's gRPC port, and
they believe the identity written in the metadata. Closing this needs certificates between
services (mTLS), which this project does not have.
