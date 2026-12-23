# 3. Sessions renew without writing

**Problem.** Access tokens live 15 minutes. If every renewal rotates the refresh token, every
renewal is a write, and a release brings everyone back in the same minute. If nothing rotates, a
stolen cookie works for 30 days and nobody notices.

**Decision.** The refresh token is signed and checked without the database. It is replaced only
when it is older than a day: one write per person per day. If an already replaced token shows up
again, the session was copied, so all of it is closed. During a release, rotation can be suspended
with a switch in Valkey that expires by itself.

Closed sessions are the exception that has to be known everywhere. Each instance of `auth` keeps
them in memory and asks Postgres for new ones every five seconds. If the database is down, the
last known list stays valid and renewals keep working. There is no second store that could
disagree with the first.

**What it costs.** Closing a session takes effect within five seconds for renewals, and within the
15 minutes of the last access token for everything else (five minutes for administrators).
