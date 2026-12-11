# Keeping 24 hours or more of backend logs (O1)

**Why.** During the 2026-12-09 outage (23:46 to 02:19 UTC) the Fly log buffer (about the last 100 lines per
`fly logs` call, nothing kept for later) held no trace of the failing requests. The backend now writes a start line
for every POST, `/chat` and `/tutor/status`, a stack for any request running over 90 s, a 504 with a stack at the
60 s Tutor cap, and a traceback for every unhandled exception (see "What the log lines look like" below). Those only
help if they are still there hours later. Jude acts on this page; nothing here has been created.

## Options

| | Fly log shipper (`fly-log-shipper` app) to a free tier | Axiom free plan | Better Stack (Logtail) free plan |
|---|---|---|---|
| What it is | A small Fly app (Vector) that reads Fly's NATS log stream and forwards it to one or more sinks | A log store that the shipper (or an HTTP call) writes to | Same idea, with built-in alerting and uptime checks |
| Retention (free) | Depends on the sink | 30 days, 500 GB/month ingest | 3 days on the free tier at the time of writing (check the pricing page) |
| Cost | The shipper is a Fly machine: roughly $2 to 4 a month at the smallest size (`shared-cpu-1x`, 256 MB) | $0 | $0 |
| Limits | One more app to keep up | Fair-use free plan; the backend here logs a few MB a day | Free limits are lower than Axiom's |

Both free plans were checked from memory, not live: confirm the retention and limits on the vendor's pricing page
before relying on them.

**Recommendation: `fly-log-shipper` to Axiom's free plan.** It is the only option with 30 days of retention for $0
of vendor cost, and the shipper machine is a few dollars a month. Nothing in the backend changes; logs are read
on Axiom with a search. Better Stack is a good second choice if Jude wants the paging and uptime checks in the
same place, at the cost of keeping fewer days.

## Steps for Axiom (Jude)

1. Create an Axiom account (free plan) and a dataset named `cordia-backend`.
2. In Axiom, create an API token with ingest-only access to that dataset.
3. Create the shipper app (it is separate from `autostudy-ai`):
   ```
   fly launch --image ghcr.io/superfly/fly-log-shipper:latest --name cordia-log-shipper --no-deploy --region iad
   ```
4. Set its secrets. Names (the values stay in Fly; do not paste them into chat or a file):
   ```
   fly secrets set -a cordia-log-shipper \
     ORG=<your Fly org slug> \
     ACCESS_TOKEN=<a Fly token that can read logs: fly tokens create org> \
     AXIOM_TOKEN=<the ingest token> \
     AXIOM_DATASET=cordia-backend
   ```
5. Deploy it: `fly deploy -a cordia-log-shipper`. It needs no public port (remove the `[http_service]` block that
   `fly launch` writes, or leave `auto_stop_machines = false` and one machine).
6. Check it: make a request to the backend, then search the dataset for `Request start`.
7. Save these two searches in Axiom: `Unhandled request error` and `still running` (the 90 s watchdog).

## Steps for Better Stack (alternative)

1. Create a Logtail source (type "Fly.io") in Better Stack; copy its source token.
2. Create the shipper app as in step 3 above and set secrets `ORG`, `ACCESS_TOKEN`, `LOGTAIL_TOKEN=<source token>`.
3. `fly deploy -a cordia-log-shipper`, then search for `Request start`.

## What the log lines look like

```
Request start request_id=3f9a1c07d2be method=POST path=/chat user=9c1f0b2a7e44
Request still running request_id=3f9a1c07d2be method=POST path=/chat age=93.1s
  thread 140213: <file>:<line> in <function> ... (frames only, never local variables)
Requests in flight=3 threadpool=2/40
Tutor request passed the 60s cap request_id=3f9a1c07d2be method=POST path=/chat: answering 504
Unhandled request error request_id=3f9a1c07d2be method=GET path=/x   (followed by the traceback)
```

The id is the `X-Request-ID` the browser also sees, so a student's report can be matched to the log.

## The scheduled smoke test: cost, secrets, order of setup

`.github/workflows/tutor-smoke.yml` runs every 10 minutes against production (about 144 runs a day). Each run is
one Tutor turn on the test account (one Claude Haiku answer) plus a few small light calls around it: the status
lines, the chat title, and maybe a memory note. The crisis message and the 2,500-character message in the same run
send nothing to a model. At Haiku prices that is cents a day. The run is held to 200 s (`OVERALL_SECONDS`) inside a
6-minute job timeout, and runs never overlap (`concurrency`).

**Where each secret goes**
- GitHub Actions secrets: `CORDIA_SMOKE_EMAIL`, `CORDIA_SMOKE_PASSWORD` and `CORDIA_SMOKE_USER_ID` (the same user id
  the backend has). The backend never reads the email or password; do not put them on Fly. The smoke script checks,
  right after sign-in and before anything else, that the signed-in account's id equals `CORDIA_SMOKE_USER_ID`; on a
  mismatch, or when it is unset, it prints `FAIL guard: signed-in account is not the configured smoke account` and
  stops with nothing sent and nothing deleted (its cleanup deletes every chat in the account, so it must never run as a
  real student). `scripts/deploy.sh` also needs all three in its environment.
- Fly secrets (the backend reads these two): `CORDIA_SMOKE_USER_ID` (the test account's Supabase user id) and
  `UNLIMITED_USER_IDS` (comma-separated; add the same id to it).

**Why `UNLIMITED_USER_IDS`.** Tutor turns are capped per month by plan (Free 10, Pro 300, top plan 1000), and the
smoke test makes about 4,300 a month. Without the id in `UNLIMITED_USER_IDS` the account runs out of turns within a
day or days, and the test then fails with `FAIL e: 402 limit_reached (smoke account out of Tutor turns, not an
outage)`. That line means the setup is wrong, not that the service is down. `scripts/deploy.sh` refuses to deploy
unless both Fly secret names exist (it cannot read their values; `FORCE=1` skips that check).

**Order.** (1) Create the test account. (2) Set the two Fly secrets and redeploy. (3) Create the three GitHub secrets.
(4) Only then merge the workflow (PR #320): until the GitHub secrets exist, every scheduled run fails and emails.
A failed scheduled run is emailed by GitHub to the account that last edited the cron line; no address is in the repo.

**The test account's chats.** Each run deletes every chat in that account's own list at the end (it is dedicated to
this test), even if a step failed; a chat left from an earlier failed cleanup is removed with a `WARN` line.

**Crisis counts.** The run sends "im suicidal" to prove the crisis reply. With `CORDIA_SMOKE_USER_ID` set the account's
events are written to `usage_events` as `tutor_crisis_reply_smoke` instead of `tutor_crisis_reply`; the student-facing
reply is unchanged. Unset, empty or whitespace means no exclusion. Nothing in this repo reads `tutor_crisis_reply` yet
(no view, function, alert, email or queue); anything built later should count that feature only. If the speed check
of the crisis step needs its one retry, the retry is a second crisis message and a second event (also under the smoke
name when the variable is set).

**Crisis screen errors (L1b).** The Tutor's crisis screen fails open: if it raises, the message is answered normally. That
is now loud. Each failure logs `Tutor crisis screen failed request_id=<id> kind=<ErrorType>` at ERROR (the error type
only, never the student's text), adds to `crisis_screen_errors=N` on the one-minute `Requests in flight=` line (per
machine, normally 0), and writes one counts-only `usage_events` row, feature `tutor_crisis_screen_error` (no user, no
text), so the count is shared by every Fly machine. Step `j` of the smoke test reads it through
`GET /tutor/crisis-screen-errors`, which answers only the smoke account (`CORDIA_SMOKE_USER_ID` must be set on Fly too;
anyone else gets 404) with `{"crisis_screen_errors_last_25m": N}`. N above 0, a 404, a 503 or no answer fails the run, and
GitHub emails the failure. The window is 25 minutes (`SCREEN_ERROR_WINDOW_MINUTES`), wider than the 10-minute cron, because GitHub runs scheduled
workflows late and skips some: one error may fail two or three runs, but never none. Deploy the backend before the next scheduled run: until the route exists every run fails step `j`.
Search Axiom for `Tutor crisis screen failed` to find the request.
