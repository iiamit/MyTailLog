# Security policy

MyTailLog holds aircraft maintenance records — tail numbers, serial numbers,
owner names, home base — which are treated as **sensitive personal data**. If you
find a way to reach data that isn't yours, or to act as someone else, I want to
know about it.

Thank you for taking the time to look.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Use either channel:

1. **[GitHub private vulnerability reporting](https://github.com/iiamit/MyTailLog/security/advisories/new)**
   — preferred. It's private, structured, and becomes a draft advisory we can fix
   and publish from.
2. **Email: mytaillog@iamit.org** — if you'd rather not use GitHub, or the report
   doesn't fit an advisory form.

Please include enough for me to reproduce it:

- what you found, and what an attacker could actually do with it,
- the steps, request/response pairs, or a short proof-of-concept,
- the URL or file/function involved, and roughly when you tested,
- anything you think makes it more or less severe than it looks.

A clear report about a small bug is more useful than a vague one about a big
bug. If you're unsure whether something counts, report it anyway.

## What to expect

This is a small, open-source project maintained by one person, so I'm not going
to promise a response time I can't keep. What I will do:

- **Acknowledge your report** as soon as I reasonably can — usually within a few
  days.
- **Tell you whether I've reproduced it**, and what I think the severity is.
- **Keep you updated** while it's being fixed, and let you know when it ships.
- **Credit you** in the advisory and changelog, unless you'd rather stay
  anonymous.

Serious issues — anything crossing the tenant boundary, exposing credentials, or
allowing account takeover — jump the queue ahead of everything else I'm working
on.

There is **no paid bug bounty.** This is a free tool with no revenue behind it.
What I can offer is a fast fix, public credit, and my genuine thanks.

**Disclosure:** please give me a reasonable chance to ship a fix before
publishing. I'm not going to hold you to an arbitrary embargo — if I've gone
quiet or I'm not taking it seriously, you're free to disclose. I'd just ask that
you tell me first.

## Scope

**In scope**

- **https://mytaillog.com** — the hosted application, including the OAuth 2.1
  authorization server and the `/api/v1` resource server.
- **This repository** — application code, SQL migrations and row-level-security
  policies, CI workflows, and anything that would let a malicious dependency or
  workflow reach production.

**Out of scope**

- **The underlying platforms** — Supabase, Google Cloud / Firebase App Hosting,
  and Anthropic. Report those to the respective vendor. A *misconfiguration on
  our side* of one of those platforms is very much in scope.
- **Vulnerabilities in third-party dependencies** with no demonstrated impact
  here — report upstream. If you can show it's exploitable *through MyTailLog*,
  that's in scope.
- **Self-hosted deployments** you've configured yourself (MIT-licensed; your
  environment, keys, and Supabase project are yours to secure).
- Volumetric denial of service, spam, or brute-forcing the live service.
- Social engineering, phishing, or physical attacks against me or any user.
- Missing hardening with no demonstrated impact (a header, a cookie flag, a
  version disclosure, an SPF/DMARC finding) — I'll read it, but it's likely to be
  triaged as low or informational.
- Reports produced solely by an automated scanner, with no analysis of whether
  the finding is actually reachable.

## Testing guidelines

The app is **multi-tenant**, so the rules here matter more than usual:

- **Test against your own account and your own aircraft.** Signup is free — make
  as many accounts as you need, and share aircraft between them to probe the
  sharing and OAuth consent boundaries.
- **Never access, modify, or retain another user's data.** If you find a way in,
  that *is* the finding — stop there, capture only the minimum needed to prove
  it, and report it. Don't go looking through what you can reach.
- If you do incidentally see someone else's data, tell me in the report and
  delete your copy.
- Don't run destructive tests, load/stress tests, or automated scanners against
  the live service.
- Use obviously-fake data for anything you create.

**Safe harbor:** if you follow this policy and act in good faith, I will treat
your research as authorized, won't pursue legal action, and will work with you.
If you're not sure whether something is allowed, ask first — mytaillog@iamit.org.

## Paths that bypass row-level security

The service client (`apps/web/src/lib/supabase/service.ts`) uses the secret key and
skips row-level security. These are the only modules allowed to import it. The
Semgrep rule `.semgrep/service-role.yml` holds the same list and fails on any other
import, and `apps/web/test/service-role-allowlist.test.mjs` fails when this table,
the rule and the code drift apart. Adding a file here is a security review: say what
checks access before the service client is used.

| Module | What checks access first |
| --- | --- |
| **Public share links (the token is the key)** | |
| `apps/web/src/lib/recordRoom.ts` | Record rooms (`/r`): token hash lookup, live and unrevoked, every read scoped to the room's aircraft and selections |
| `apps/web/src/lib/share/room.ts` | Record room summary and dossier: same token check, plus the room's include flags |
| `apps/web/src/app/(v1)/r/[token]/page.tsx` | Record room page: token check, rate limit, reads scoped to the room's aircraft |
| `apps/web/src/lib/publicLinkGate.ts` | Mechanic link gate in the proxy: shared rate limit, then the token lookup (410 when ended) |
| `apps/web/src/app/(v1)/m/[token]/page.tsx` | Mechanic link page (`/m`): token check, reads scoped to the link's aircraft and squawks |
| `apps/web/src/app/(v1)/m/[token]/photo/[photoId]/route.ts` | Mechanic link photo: rate limit, token check, photo must belong to a squawk the link names |
| `apps/web/src/app/(v1)/sample-room/route.ts` | The public sample room: reads only the aircraft named in `app_setting` |
| `apps/web/src/app/(v1)/transfer/[token]/page.tsx` | Ownership transfer claim preview: token hash lookup only |
| `apps/web/src/app/(v1)/print/entry/[entryId]/page.tsx` | Signed entry print view: HMAC print token bound to the entry id |
| `apps/web/src/app/api/calendar/[token]/route.ts` | Private calendar feed: feed token lookup, rate limited |
| `apps/web/src/app/api/onboarding/unsubscribe/route.ts` | One-click unsubscribe: signed token verified by the RPC |
| **OAuth provider and the `/api/v1` resource server** | |
| `apps/web/src/lib/oauth/adapter.ts` | oidc-provider's storage (grants, codes, sessions); no user input reaches a query unhashed |
| `apps/web/src/lib/oauth/resource.ts` | `/api/v1`: access token verified, then the caller's per-aircraft or account-wide grant |
| `apps/web/src/app/(v1)/oauth/consent/[uid]/page.tsx` | Consent page: reads the client's display name (owned by the developer, not the user) |
| `apps/web/src/app/(v1)/oauth/consent/[uid]/decide/route.ts` | Consent decision: after the signed-in owner approves, reads the client's display name for the grant notice email |
| `apps/web/src/app/api/v1/aircraft/route.ts` | `/api/v1/aircraft`: OAuth grant check via `lib/oauth/resource.ts` |
| `apps/web/src/app/api/v1/aircraft/[id]/airworthiness/route.ts` | Same grant check, scoped to the granted aircraft |
| `apps/web/src/app/api/v1/aircraft/[id]/equipment/route.ts` | Same grant check, scoped to the granted aircraft |
| `apps/web/src/app/api/v1/aircraft/[id]/hours/route.ts` | Same grant check (and the write scope for writes) |
| `apps/web/src/app/api/v1/aircraft/[id]/oil/route.ts` | Same grant check, scoped to the granted aircraft |
| `apps/web/src/app/api/v1/aircraft/[id]/weightbalance/route.ts` | Same grant check, scoped to the granted aircraft |
| **Scheduled jobs (Bearer `CRON_SECRET`)** | |
| `apps/web/src/app/api/cron/daily/route.ts` | Cron secret |
| `apps/web/src/app/api/cron/ad-catalog/route.ts` | Cron secret |
| `apps/web/src/app/api/cron/adsb/route.ts` | Cron secret |
| `apps/web/src/app/api/cron/backup/route.ts` | Cron secret |
| `apps/web/src/app/api/cron/gaps/route.ts` | Cron secret |
| `apps/web/src/app/api/cron/onboarding/route.ts` | Cron secret |
| `apps/web/src/lib/extraction/queue.ts` | The background page reader, run from authenticated cron routes |
| `apps/web/src/lib/extraction/documentQueue.ts` | Leased document reader; editor-only enqueue, current requester access rechecked before model calls and publication, same-aircraft sources, and version-fenced results |
| **Admin (`profile.is_admin`, checked with the signed-in client first)** | |
| `apps/web/src/app/(v1)/admin/page.tsx` | Admin flag |
| `apps/web/src/app/(v1)/admin/actions.ts` | Admin flag, re-checked in every action |
| **The signed-in user acting on their own rows (filtered by their verified id)** | |
| `apps/web/src/lib/supabase/middleware.ts` | Copies the first-touch source onto a brand-new profile (`signup_source` is not user-writable) |
| `apps/web/src/lib/actions/profile.ts` | Saves the user's own encrypted AI key through the private-schema RPC |
| `apps/web/src/app/api/account/delete/route.ts` | Deletes the caller's own account and files |
| `apps/web/src/app/api/me/reminders/test/route.ts` | Reads the caller's own device tokens |
| `apps/web/src/app/api/push/test/route.ts` | Reads the caller's own device tokens |
| `apps/web/src/app/api/growth/summary/route.ts` | Records a growth event for the caller only |
| `apps/web/src/app/api/growth/install-source/route.ts` | Sets the caller's own `signup_source` (not user-writable), only while empty and on an account under a day old |
| `apps/web/src/app/api/myflightbook/callback/route.ts` | Stores the caller's MyFlightBook tokens in the private schema |
| `apps/web/src/lib/myflightbook.ts` | Reads and refreshes the caller's MyFlightBook tokens (private schema) |
| `apps/web/src/app/api/backup/[provider]/callback/route.ts` | Stores the caller's backup destination tokens (state bound to the session) |
| `apps/web/src/app/api/aircraft/[id]/backup/run/route.ts` | Schedules a backup through the service-role RPC, after the caller's access check on the aircraft |
| `apps/web/src/lib/settings/loadSettings.ts` | Names of OAuth clients and tails for the caller's own grants |
| `apps/web/src/app/api/sync/v2/pull/route.ts` | Reads the retention watermark (`sync_retention`, service-role only) after the RLS-scoped pull |
| **Writes that must not be user-writable (access checked first with the user's client)** | |
| `apps/web/src/lib/storage.ts` | Blob bytes: every caller checks the RLS row (read) or edit access (write) first |
| `apps/web/src/lib/entry-signing-challenge.ts` | Signed-entry challenges, after the signer and aircraft checks |
| `apps/web/src/lib/extraction/aiConsent.ts` | Reads account-bound AI grants and pre-existing-account exemptions; authenticated callers pass trusted user IDs, and AI dispatch rechecks permission |
| `apps/web/src/app/api/settings/ai-consent/route.ts` | Authenticates the session or Bearer token, rejects foreign origins, validates the current disclosure and named providers, and writes grants only for that authenticated account through the atomic service-only RPC |
| `apps/web/src/lib/extraction/aiContext.ts` | The AI usage ledger and budget (token counts come from the provider's response) |
| `apps/web/src/lib/writes/compliance.ts` | Writes verified AD references (`ad_reference`, server-only), after the caller's edit check |
| `apps/web/src/app/api/aircraft/[id]/transfer/route.ts` | Ownership transfer or leaving a shared aircraft, after the caller's own access check; revokes the aircraft's live links |
| `apps/web/src/app/(v2)/v2/aircraft/[id]/details/actions.ts` | The same transfer-or-leave flow from the details page, after the caller's own access check |
| `apps/web/src/app/(v1)/page.tsx` | The home page's anonymous view counter (no identifiers stored) |
| `apps/web/src/app/api/cta/create-account/route.ts` | The create-account click counter (no identifiers stored) |
| **Operator scripts (run by hand, never deployed)** | |
| `apps/web/scripts/reencode-page-images.ts` | Operator maintenance script |

## Supported versions

MyTailLog is a **continuously deployed hosted service**, not a released library.
There are no maintained release branches:

| Version | Supported |
| --- | --- |
| `main` (what's live at mytaillog.com) | ✅ |
| Any older commit, tag, fork, or self-hosted copy | ❌ |

Fixes land on `main` and deploy to production. Calendar-based versions
(`APP_VERSION`, shown in the app header) mark notable changes in
[`CHANGELOG.md`](CHANGELOG.md) — they are not separately supported.

## How the app is defended

Useful context if you're deciding where to look:

- **Row-level security is the enforcement boundary.** Access to every aircraft
  and every child record is decided by Postgres RLS policies, not by application
  code. An RLS-isolation regression suite runs in CI on every pull request.
- **The OAuth resource server authorizes explicitly.** RLS does *not* apply to
  OAuth access tokens, so `/api/v1` checks the caller's per-aircraft or
  account-wide grant on every request.
- **Third-party secrets are encrypted at rest** (AES-256-GCM) and decrypted only
  server-side, never sent to the browser. Ciphertext lives in a Postgres schema
  that isn't exposed over the REST API and is reachable only through
  `SECURITY DEFINER` functions granted to the server role.
- **RLS-bypassing (service-role) code is listed and gated.** About fifty server
  modules use the service client, each for a reason below, and each checks access
  itself before it reads or writes (a cron secret, an admin flag, a link token, an
  OAuth grant, or the signed-in user's own id). The full list is in
  [Paths that bypass row-level security](#paths-that-bypass-row-level-security);
  a Semgrep rule fails CI when a module not on it imports the service client.
- **Defense in depth on responses:** Content-Security-Policy, HSTS,
  X-Frame-Options, X-Content-Type-Options, Referrer-Policy and Permissions-Policy;
  redirect origins are pinned to a configured value rather than a request header.
- **Supply chain:** Semgrep and Dependabot run in CI, and every GitHub Action is
  pinned to a full commit SHA.

None of that is a claim of perfection — it's a map. If you've found a hole in it,
please tell me.
