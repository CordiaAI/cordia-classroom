# Keeping 24 hours or more of backend logs (O1)

**Why.** During the 2026-12-09 outage (23:46 to 02:19 UTC) the Fly log buffer (about the last 100 lines per
`fly logs` call, nothing kept for later) held no trace of the failing requests. The backend now writes a start line
for every POST, `/chat` and `/tutor/status`, an end line for each (status, duration, model time against server time), a stack for any request running over 90 s, a 504 with a stack at the
60 s Tutor cap, and a traceback for every unhandled exception (see "What the log lines look like" below). Those only
help if they are still there hours later. Jude acts on this page; nothing here has been created.

## Options

| | Fly log shipper (`fly-log-shipper` app) to a free tier | Axiom free plan | Better Stack (Logtail) free plan |
|---|---|---|---|
| What it is | A small Fly app (Vector) that reads Fly's NATS log stream and forwards it to one or more sinks | A log store that the shipper (or an HTTP call) writes to | Same idea, with built-in alerting and uptime checks |
| Retention (free) | Depends on the sink | 30 days, 500 GB/month ingest | 3 days on the free tier at the time of writing (check the pricing page) |
| Cost | The shipper is a Fly machine: roughly $2 to 4 a month at the smallest size (`shared-cpu-1x`, 256 MB) | $0 | $0 |
| Limits | One more app to keep up | Fair-use free plan; the backend here logs a few MB a day | Free limits are lower than Axiom's |

Axiom's free plan was checked on its pricing page on 2026-12-11 (30 days retention, 500 GB/month, $0, no card);
Better Stack's figures are from memory, so confirm them on its page before relying on them. Better Stack's 3 days is
below the 7-day minimum Jude set (card O2), so it is not the pick.

**Recommendation: `fly-log-shipper` to Axiom's free plan.** It is the only option with 30 days of retention for $0
of vendor cost, and the shipper machine is a few dollars a month. Nothing in the backend changes; logs are read
on Axiom with a search. Better Stack is a good second choice if Jude wants the paging and uptime checks in the
same place, at the cost of keeping fewer days.

## The 3 steps for Axiom (Jude; each one is detailed below)

1. **Axiom:** create the free account, a dataset `cordia-backend`, and an ingest-only API token for it (steps 1 and 2 below).
2. **Shipper:** create the `cordia-log-shipper` Fly app and set its four secrets: `ORG`, `ACCESS_TOKEN`, `AXIOM_TOKEN`,
   `AXIOM_DATASET` (steps 3 and 4 below).
3. **Deploy and check:** `fly deploy -a cordia-log-shipper`, make one Tutor request, and search the dataset for
   `Request end`; then save the two searches under "What the log lines look like" (steps 5 to 7 below).

## Steps for Axiom in full (Jude)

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
6. Check it: make a request to the backend, then search the dataset for `Request start` and `Request end`.
7. Save these searches in Axiom: `Unhandled request error`, `still running` (the 90 s watchdog), and the two end-line
   searches (slow turns, server-side slowness) under "What the log lines look like".

## Steps for Better Stack (alternative)

1. Create a Logtail source (type "Fly.io") in Better Stack; copy its source token.
2. Create the shipper app as in step 3 above and set secrets `ORG`, `ACCESS_TOKEN`, `LOGTAIL_TOKEN=<source token>`.
3. `fly deploy -a cordia-log-shipper`, then search for `Request start`.

## What the log lines look like

```
Request start request_id=3f9a1c07d2be method=POST path=/chat user=9c1f0b2a7e44
Request end request_id=3f9a1c07d2be method=POST path=/chat status=200 duration_ms=34512 model_ms=33901 model_calls=3 server_ms=611
Background done request_id=3f9a1c07d2be feature=chat_title model_ms=1900 after_end_ms=1200
Request still running request_id=3f9a1c07d2be method=POST path=/chat age=93.1s
  thread 140213: <file>:<line> in <function> ... (frames only, never local variables)
Requests in flight=3 threadpool=2/40
Tutor request passed the 60s cap request_id=3f9a1c07d2be method=POST path=/chat: answering 504
Unhandled request error request_id=3f9a1c07d2be method=GET path=/x   (followed by the traceback)
```

**The end line** is written once when a request finishes. A `Request start` with no `Request end` for the same id is a
request that never finished (the `still running` lines then show where it is stuck).

- Which requests: every one that has a start line (all POSTs, `/chat`, `/tutor/status`, so `/chat`, `/tutor/status`,
  `/tutor/session/new`, `/tutor/session/checkin`, and the `/chats` writes), any request that ends 5xx, and a Tutor
  read (`/chat*`, `/chats*`, `/tutor/*`, the polls such as `GET /tutor/session`) only when it takes 3 s or more.
  All POSTs were chosen over a short list so no Tutor write can be missed; the polls are left out when they are fast
  so they do not drown the log.
- `status`: the response status. `504` is the 60 s Tutor cap. `499` is a client that left while a streamed reply
  was being sent, or a cancelled request. A client that leaves while a plain (non-streamed) reply is still being
  worked on is not seen: that line shows the status the server produced, with the full time. An exception that reached the logging layer is `500` with `error=<ExceptionClassName>` (never its
  message; the traceback is the separate `Unhandled request error` line).
- `duration_ms`: from the request's arrival to the last byte sent. A streamed reply is timed to its last byte, not to
  its headers.
- `model_ms`: wall-clock time during which at least one model call was running for this request. Calls that overlap
  in threads count their overlap once (two 0.4 s calls at the same time are about 400, not 800), so `model_ms` never
  exceeds `duration_ms`. `model_calls` counts every call started.
- `server_ms` = `duration_ms` - `model_ms`: everything that was not waiting on a model (database, our own code, waiting
  for a free worker). `server_ms` high with `model_ms` low is slowness on our side.
- Model calls are the ones made through `services/llm_calls.chat`, tied to the request by its id (a context variable),
  so the worker threads the request starts (status lines, guide batches) are counted. The voice route's speech
  service (`/tutor/speak`) is not a `llm_calls` call: its time is in `server_ms`.
- A model call still running when the reply ends (the chat-title and memory tasks after a Tutor turn, or the work
  behind a 504) is not in the end line. When it finishes it writes its own `Background done` line with the same
  `request_id`, its `feature` (the usage name, e.g. `chat_title`, `tutor_memory`), its own `model_ms`, and
  `after_end_ms`, how long after the end line it finished.
- The lines hold no message text, tokens, emails, headers or query strings. `user=` (a short hash) is on the start
  line only; join on `request_id`.

Two searches to save in Axiom (dataset `cordia-backend`; the field holding the log text is the one the shipper
writes, usually `message`; adjust the name if the dataset shows another):

1. Slow turns (30 s or more):
   ```
   ['cordia-backend']
   | where message contains "Request end"
   | parse message with * "path=" path " status=" status:long " duration_ms=" duration_ms:long " model_ms=" model_ms:long " model_calls=" model_calls:long " server_ms=" server_ms:long *
   | where duration_ms > 30000
   | project _time, message, path, status, duration_ms, model_ms, server_ms
   | sort by _time desc
   ```
2. Slowness on our side (not the model), 3 s or more:
   ```
   ['cordia-backend']
   | where message contains "Request end"
   | parse message with * "path=" path " status=" status:long " duration_ms=" duration_ms:long " model_ms=" model_ms:long " model_calls=" model_calls:long " server_ms=" server_ms:long *
   | where server_ms > 3000
   | project _time, message, path, status, duration_ms, model_ms, server_ms
   | sort by _time desc
   ```

To follow one student report, search the `request_id` from the error they saw (it is also the `X-Request-ID`).
Both searches are written from memory of Axiom's query language (APL): paste one in and, if the `parse` line is
rejected, search `Request end` and read the line, whose fields are plain `name=value` pairs.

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
