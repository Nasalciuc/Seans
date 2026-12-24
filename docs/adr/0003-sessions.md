# 3. Sessions renew without writing

**Problem.** Access tokens live 15 minutes. If every renewal rotates the refresh token, every
renewal is a write, and a release brings everyone back in the same minute. If nothing rotates, a
stolen cookie works for 30 days and nobody notices.

The 15 minutes and the 30 days are defaults, and so are the day and the five minutes below:
`ACCESS_TTL_SECONDS`, `REFRESH_TTL_SECONDS`, `ROTATE_AFTER_SECONDS` and `ADMIN_ACCESS_TTL_SECONDS`.
To change one, add it to the environment of `auth` in `compose.yaml`.

**Decision.** The refresh token is signed and checked without the database. Only when it is older
than a day is it compared with what the database knows, and replaced: about one write a day for each
device in use, and one more when two of its tabs renew at the same moment. If it turns out to have
been replaced before, the session was copied, so all of it is closed.

There are two exceptions, and in both the token before the current one is traded for the current
one. The rotation was less than 60 seconds ago: two tabs can renew in the same second. Or, however
late the token comes, it was signed less than 60 seconds before or after the rotation: that is what
`auth` hands out when the connection to the database breaks and it cannot find out whether the
rotation was saved.

During a release, rotation can be suspended with a switch in Valkey, which works only if it was
given an expiry: `SET lever:auth:suspend-rotation 1 EX 3600`. Each instance of `auth` looks at it
every five seconds, or about every half a minute while the database does not answer, so it has to
be set at least that long before the release. An instance that cannot reach Valkey goes on as
before. While rotation is suspended, no copy is noticed either: that happens only at a rotation.

Which sessions are closed has to be known everywhere. Each instance keeps them in memory and asks
Postgres for new ones just as often. If the database is down, the last known list stays valid and
renewals keep working. There is no second store that could disagree with the first.

**What it costs.** An instance that has not heard yet that a session was closed still renews it:
for about five seconds, or until half a minute after the database answers again. An access token
signed in that time lives as long as any other, 15 minutes, or five for administrators.

A copy is noticed only when a token that was already replaced comes back. If only one of the two
holders goes on, even if that is the thief, nothing shows. And in the two exceptions above a copy
gets the current token like anybody else, so it can be noticed only at a later rotation.
