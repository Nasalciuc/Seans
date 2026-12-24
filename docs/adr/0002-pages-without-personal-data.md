# 2. Every page is the same for everyone

**Problem.** At a release, everyone opens the same two pages within a minute. If those pages
differ from person to person, every visit reaches our servers.

**Decision.** No HTML depends on who asks. A page is made at most once every 30 seconds and can
sit in a CDN. What is personal (my vote, my list) is a separate request, made by the browser after
the page is on the screen. The server that makes pages has no access to tokens at all: Traefik
takes the cookies off a request before it gets there.

**What it costs.**

- The header does not know who is logged in until a script runs, and until then it offers
  everybody to log in. The script need not ask anyone: a harmless cookie, `seans_session`, says
  that a session exists. Whoever was faster and is on the login page by then is sent on. The cookie
  holds a mark of the account, so a page that was left open notices when somebody else logs in.
- A strict content policy cannot use a nonce, because a shared page would share it too. Our small
  server reads each finished page and lists the hashes of its inline scripts, but only of those
  that carry nothing but data. The recipe in the Next.js documentation, with Subresource
  Integrity, blocks the framework's own inline scripts and the page never becomes interactive.

**How we know.** `tests/e2e/specs/safety.spec.ts` compares the page of a visitor with the page of
someone logged in, byte by byte, and tries to run a script that is not ours.
