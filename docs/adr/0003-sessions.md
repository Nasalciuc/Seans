# 3. Sessions renew without writing

**Problem.** Access tokens live 15 minutes. If every renewal rotates the refresh token, every
renewal is a write, and a release brings everyone back in the same minute. If nothing rotates, a
stolen cookie works for 30 days and nobody notices.

**Decision.** The refresh token is signed and checked without the database. It is replaced only
when it is older than a day: about one write a day for each device in use, and one more when two of
its tabs renew at the same moment. If an already replaced token shows up again, the session was
copied, so all of it is closed.

During a release, rotation can be suspended with a switch in Valkey, which works only if it was
given an expiry: `SET lever:auth:suspend-rotation 1 EX 3600`. Each instance of `auth` looks at it
every five seconds, or about every half a minute while the database does not answer, so it has to
be set at least that long before the release. An instance that cannot reach Valkey goes on as
before. While rotation is suspended, no copy is noticed either: that happens only at a rotation.

There are two exceptions, and in both the token before the current one is traded for the current
one. For 60 seconds after a rotation, because two tabs can renew in the same second. And later, if
the token was signed in the very minute of the rotation: that is what `auth` hands out when the
connection to the database breaks and it cannot find out whether the rotation was saved. This
second trade comes a day later. Until then the token is young, and a young token is not compared
with anything.

Closed sessions are the exception that has to be known everywhere. Each instance keeps them in
memory and asks Postgres for new ones just as often. If the database is down, the last known list
stays valid and renewals keep working. There is no second store that could disagree with the first.

**What it costs.** Closing a session stops renewals after about five seconds, or half a minute
after the database answers again, because until then an instance knows only what it read last.
Everything else stops with the last access token: after 15 minutes at most, or five for
administrators, if `ACCESS_TTL_SECONDS` and `ADMIN_ACCESS_TTL_SECONDS` are left as they are.

A copied token that is used within those 60 seconds is taken for another tab. It is noticed at a
later rotation, a day or more after, unless the two happen to renew within the same minute again.
