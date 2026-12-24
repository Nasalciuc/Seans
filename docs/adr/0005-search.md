# 5. Search stays in Postgres

**Problem.** People write titles without diacritics, with typos, in Romanian or in Russian, and
also search for directors and actors. A search engine does this well, and is one more system to
run, feed and keep in step.

**Decision.** `pg_trgm` for typos in titles and full-text search for people and descriptions, over
text brought to the same form by one SQL function (no diacritics, no capitals). The document is
written in the same transaction as the film, so it is never out of step.

**What it costs.** The planner has to be told that random reads are cheap (`random_page_cost=1.1`).
With the default it prefers reading the whole table: 50–84 ms at 20,000 films instead of 5–13 ms.

**When to look again.** At a few hundred thousand films, or if search has to rank by popularity
and personal taste. The gateway's API would not change.
