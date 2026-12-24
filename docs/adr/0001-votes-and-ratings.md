# 1. A vote is one statement, and ratings are added up later

**Problem.** Updating `film_stats` on every vote makes everyone who votes for the same film wait
for the same row. On the evening of a release, that is one row for the whole audience. Reading the
old vote first, then writing the new one, also counts a double click twice.

**Decision.** A vote is a single statement. It upserts the row in `votes` and appends what changed
to `vote_deltas`: minus one for the old value, plus one for the new. Postgres 18 can return `old`
and `new` from the same upsert, so two clicks at the same moment cannot both believe they are
first. Once a second, one instance takes an advisory lock, deletes the changes that are due and
adds their sums to `film_stats`.

**What it costs.** The average that `rating` gives is about a second old, more if the sums take
longer or fail. The lists take it from the catalogue, which is told of a change at most every five
seconds. It keeps the beginning of a list for a minute, or up to an hour if it cannot load another
one. What a page is kept for comes on top, and an open one asks again only after a vote of its
reader, or when they come back to it. They see their own vote at once, from their own data.

**What else came for free.** A change has a due time. Votes of accounts younger than an hour are
saved, but count when the account is an hour old, so accounts made in the minute of a premiere
change nothing in it. A script that waits gets through: this slows it down and no more. The hour is
the default of `NEW_ACCOUNT_DELAY_SECONDS`, and the demo has none. Made shorter, it changes nothing
for the votes that are already waiting: each remembers when it counts, and so does what replaces it.

**How we know.** `apps/rating/test/integration`: 10,000 votes, a hundred at a time, with double
clicks and changed minds, while three loops add up side by side, as three instances would. The
histogram comes out exactly as recounted from `votes`.
