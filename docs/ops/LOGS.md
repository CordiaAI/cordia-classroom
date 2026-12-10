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

## What the scheduled smoke test costs

`.github/workflows/tutor-smoke.yml` runs every 10 minutes against production: one Claude Haiku turn on the test
account (plus the light-tier status call; the crisis message and the 2,500-character message in the same run send nothing to a model), about 144 turns a day. At Haiku prices that is cents a day. A failed run
is emailed by GitHub to the account that last edited the cron line. The secrets are `CORDIA_SMOKE_EMAIL` and
`CORDIA_SMOKE_PASSWORD` (GitHub Actions secrets and Fly secrets); the test account's own Tutor limits apply, so it
should be on a plan that allows about 144 Tutor turns a day, or the workflow cron should be slowed.

## The smoke account and crisis counts

The smoke test sends "im suicidal" on every run (to prove the crisis reply). So the server can leave that account out
of crisis counts, set the Fly secret `CORDIA_SMOKE_USER_ID` to the test account's user id (Supabase auth user id; not a
password). Its crisis events are then written to `usage_events` as `tutor_crisis_reply_smoke` instead of
`tutor_crisis_reply`; the student-facing reply is unchanged. Unset means no exclusion. Nothing in this repo reads
`tutor_crisis_reply` yet (no view, function, alert, email or queue), so anything built on it later should count that
feature only. Each run also deletes the chats it created (through `DELETE /chats/{id}`, as the smoke account).
