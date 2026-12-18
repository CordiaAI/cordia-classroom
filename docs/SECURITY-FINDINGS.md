# Security findings (SEC1)

Review of 2026-12-17: the live database's Supabase advisors (security and performance), every backend
route, the web app's API routes and headers, outbound requests (SSRF) and secrets handling. Ranked by
severity. Each item says what it means, what fixes it, and its state.

This repository is public, so open items are described by what they affect, not how to exploit them.

## Summary

| Id | Severity | Finding | State |
|---|---|---|---|
| SEC1-0 | High | The live database is on Supabase's Free plan, which takes no automatic backups | Open: upgrade to Pro (owner decision, cost) |
| SEC1-1 | Medium | Per-student request limits could be sidestepped with made-up sign-in headers | Fixed in code (this PR); live after `fly deploy`. Residual with SEC1-2 |
| SEC1-2 | Medium | Request limits live in each server's memory, so they don't hold across machines or restarts | Open: needs a shared counter (decision) |
| SEC1-3 | Medium | No error monitoring: crashes are only visible in `fly logs` / Vercel logs | Open: needs an account choice (decision) |
| SEC1-4 | Medium | Leaked-password protection is off in Supabase Auth | Open: needs Pro (with SEC1-0), then one switch |
| SEC1-5 | Low | `is_classroom_member` answers for any user id, not only the caller | SQL ready: `supabase/migrations/20261217200100_sec1_classroom_member_self_only.sql` |
| SEC1-6 | Low | Tokens naming an unknown signing key fall back to a network check with Supabase | Open: refuse locally |
| SEC1-7 | Low | The API's HSTS header depends on `ENVIRONMENT=production` being set on Fly | Open: verify the Fly secret |
| SEC1-8 | Low | Calendar feed: a line break inside a link could add a field to the feed | Fixed in code (this PR) |
| SEC1-9 | Low | The backend reads and writes with the service role for every request | Accepted for now; see below |
| SEC1-10 | Low | `pg_net` is installed in the `public` schema | Accepted: two scheduled jobs use it |
| PERF-1 | Performance | 52 foreign keys without an index | SQL ready: `supabase/migrations/20261217200000_sec1_fk_indexes_rls_initplan.sql` |
| PERF-2 | Performance | 56 row-level-security rules re-check the user on every row | SQL ready: same file |

One High finding (SEC1-0, backups); no Critical findings in the code.

## Details

**SEC1-0 No automatic backups (High, open).** The Cordia organization is on the Free plan (checked
2026-12-17). Supabase backs up only Pro, Team and Enterprise projects daily
(https://supabase.com/docs/guides/platform/backups); on Free, a bad migration, a deleted table or a
platform incident has no restore point. Pro ($25 a month) adds 7 days of daily backups and also unlocks
SEC1-4. Until then, a nightly `supabase db dump` kept off-site is the stopgap the docs recommend.

**SEC1-1 Request limits keyed on the raw sign-in header (Medium, fixed).** `ai_rate_limit` in
`backend/rate_limit.py` counted requests per hash of the `Authorization` header, so an invented header got
a new window each time, including on the public copyright report form, and the table could grow until it
was cleared for everyone. Now the key is the student's id when the token's signature checks out against
Supabase's cached signing keys (`auth_utils.verified_user_id`, no per-request call to Supabase) and the
address otherwise. Routes that already had a per-address ceiling keep it. Trade-off: a token that can't be
checked locally (legacy HS256 tokens, or while the key list can't be fetched) counts against its address;
the live project signs with ES256 only. Still open (with SEC1-2): the copyright form's daily cap and the
table-size reset can be reached by a caller with many addresses; a shared counter fixes both.
Review fix: a token whose header named a different algorithm than its key made the server answer 500
instead of 401; verification now accepts only the key's own algorithm. Tests: `tests/test_cors_and_ai_limits.py`.

**SEC1-2 Limits per machine (Medium, open).** Fly runs 2 machines; each keeps its own counts, and a
restart forgets them, so a limit of 10 a minute is up to 20 in practice. Options: a counter table in
Postgres with one atomic upsert per request (the pattern `mcp_rate_counters` already uses), or a hosted
Redis (Upstash). Postgres needs no new vendor; Redis is faster at 100k concurrent. Decide with SCALE1.

**SEC1-3 No error monitoring (Medium, open).** Recommended: Sentry (free tier to start) on the backend
and web, with request bodies, cookies and headers stripped before sending (students include minors;
`services/log_scrub.py` already scrubs logs and the same rules should apply). Needs an account and a DSN
set as Fly and Vercel secrets.

**SEC1-4 Leaked-password protection off (Medium, open).** Supabase dashboard > Authentication >
Providers > Email > "Prevent use of leaked passwords". Only affects new passwords and password changes.
It is available on the Pro plan and above (https://supabase.com/docs/guides/auth/password-security).

**SEC1-5 Membership check answers about anyone (Low, SQL ready).** The function runs with full rights
and took any user id, so a signed-in account could ask whether someone else is in a classroom. The fix
answers only for the caller. The read rules that use it already pass the caller, so nothing a member
sees changes. The other four functions the advisor lists (`is_admin`, `is_class_member`,
`merge_study_progress`, `set_my_timezone`) only answer about, or write for, the caller, refuse
signed-out callers, and are meant to be called by the app: accepted.

**SEC1-6 Unknown signing keys (Low, open).** A token that names a key Supabase never issued can't be
checked locally, so `get_user_id` falls back to asking Supabase over the network. Fix: refuse such tokens
locally once the key list is known to be fresh.

**SEC1-7 API HSTS (Low, open).** `backend/main.py` sends `Strict-Transport-Security` only when
`ENVIRONMENT=production`. Fly already forces https, so this is defence in depth. Check with
`fly secrets list -a autostudy-ai | grep ENVIRONMENT`.

**SEC1-8 Calendar feed line breaks (Low, fixed).** The feed wrote a deadline's link as is; a carriage
return in it could start a new calendar field. Links now drop control characters and text fields turn
any line break into `\n`. Test: `tests/test_connectors.py`.

**SEC1-9 Service role everywhere (Low, accepted for now).** The backend talks to Supabase with the
service role, so a missing check in a route would reach any row. Every route goes through the gates in
`backend/access.py` (signed in, owner, member, admin) and the route scan found none without one. Longer
term, read paths can use the student's own token so row-level security is a second guard; this is a
larger change and belongs with Canvas LTI multi-tenancy.

**SEC1-10 pg_net in public (Low, accepted).** Moving it means dropping and recreating the extension,
which two scheduled jobs and one function depend on. Its functions already live in the `net` schema.

**PERF-1 / PERF-2.** Behaviour-preserving: indexes, and each rule's `auth.uid()` wrapped as
`(select auth.uid())`. Generated from the live rules on 2026-12-17.

## Informational (no action)

- 53 tables have row-level security on with no rules: the browser can't read them at all and only the
  server (service role) uses them. Intended.
- 13 indexes unused so far (mostly search indexes for features with little traffic): kept.
- `/openapi.json` is served in production: the route list is already public in this repository, and the
  deploy checks in `docs/aeo/queries/README.md` use it.
- `X-XSS-Protection: 1; mode=block` is a legacy header modern browsers ignore; the CSP does the work.

## Checked and fine

Supabase tokens are verified locally (ES256, audience, issuer, expiry), and connected-app tokens are
refused on app routes; CORS is an allowlist; the web CSP is enforced with `frame-ancestors 'none'`; request
bodies are capped (`backend/body_limit.py`); link reading resolves the host, refuses private and metadata
addresses, pins the checked address and re-checks every redirect (`services/url_fetch.py`); Canvas
addresses are validated; the Stripe webhook checks its signature; calendar feed tokens are HMAC-signed and
compared in constant time; wallpaper links are limited to the owner's folder; validation errors never echo
submitted values; no secrets are committed; CI runs pip-audit, bandit, npm audit and CodeQL; the API runs
as a non-root user.

## Authorized testing

Automated attack tools run only against a staging copy, never the live site or database, and only after
the owner approves. A safe target: a separate Supabase project seeded with fake accounts, a second Fly
app (`autostudy-ai-staging`) and a Vercel preview pointing at them, with no real student data and
separate keys (the S2 staging item).
