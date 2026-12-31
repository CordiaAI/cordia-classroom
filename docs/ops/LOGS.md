# Keeping 24 hours or more of backend logs (O1)

**Why.** During the 2026-12-09 outage (23:46 to 02:19 UTC) the Fly log buffer (about the last 100 lines per
`fly logs` call, nothing kept for later) held no trace of the failing requests. The backend writes a start line for
every POST, `/chat` and `/tutor/status`, an end line for each (status, duration, model time against server time), a
stack for any request running over 90 s, a 504 with a stack at the 60 s Tutor cap, and a traceback for every
unhandled exception (see "What the log lines look like" below). Those are now kept for 30 days in Axiom.

## Current setup (live since 2026-12-11)

```
autostudy-ai (Fly) --NATS log stream--> cordia-log-shipper (Fly app, Vector, 256 MB)
                    --HTTP sink--> Axiom dataset cordia-backend-logs (free plan: 30 days, 500 GB/month, $0)
```

- **Shipper app:** `cordia-log-shipper`, image `ghcr.io/superfly/fly-log-shipper`, no public port.
- **Sink:** the shipper's generic **HTTP sink**, not its built-in Axiom sink. The built-in sink failed because this
  Axiom org must ingest through Axiom's edge endpoint.
- **Shipper secrets** (names only; the values stay in Fly, never in chat or a file):
  - `ORG`: the Fly org slug.
  - `ACCESS_TOKEN`: a Fly token that can read logs (`fly tokens create org`).
  - `HTTP_URL=https://us-east-1.aws.edge.axiom.co/v1/ingest/cordia-backend-logs`
  - `HTTP_TOKEN`: an Axiom API token with ingest-only access to `cordia-backend-logs`.
- **Search:** in Axiom, dataset `cordia-backend-logs`. The saved searches are under "What the log lines look like".

### If it stops shipping

1. Check the shipper is running: `fly status -a cordia-log-shipper` and `fly logs -a cordia-log-shipper` (an HTTP 401
   or 403 there means the Axiom token was revoked or lacks ingest on this dataset).
2. A new token: create it in Axiom with ingest-only access to `cordia-backend-logs`, then
   `fly secrets set -a cordia-log-shipper HTTP_TOKEN=<token>` (typed in your own terminal), which restarts the app.
3. Check: make one request to the backend and search `Request end` in the dataset.

To rebuild from nothing: `fly launch --image ghcr.io/superfly/fly-log-shipper:latest --name cordia-log-shipper
--no-deploy --region iad`, remove the `[http_service]` block it writes, set the four secrets above, and
`fly deploy -a cordia-log-shipper`. Do not use `AXIOM_TOKEN` / `AXIOM_DATASET` (the built-in sink) for this org.

Better Stack's free plan was the other option considered; its 3 days is below the 7-day minimum, so it was not used.

## What the log lines look like

```
Request start request_id=3f9a1c07d2be method=POST path=/chat user=9c1f0b2a7e44
Request end request_id=3f9a1c07d2be method=POST path=/chat status=200 duration_ms=34512 model_ms=33901 model_calls=3 server_ms=611 db_calls=14 db_ms=980
Background done request_id=3f9a1c07d2be feature=chat_title model_ms=1900 after_end_ms=1200
Request still running request_id=3f9a1c07d2be method=POST path=/chat age=93.1s
  thread 140213: <file>:<line> in <function> ... (frames only, never local variables)
Requests in flight=3 threadpool=2/40
Tutor request passed the 60s cap request_id=3f9a1c07d2be method=POST path=/chat: answering 504
Unhandled request error request_id=3f9a1c07d2be method=GET path=/guides/{guide_id}   (followed by the traceback)
Request served request_id=3f9a1c07d2be method=GET path=/guides/{guide_id} status=200 duration_ms=41
```

**What is never in the log** (C-01B, `services/log_scrub.py`, checked by `tests/test_log_privacy.py`):

- **An address.** `path=` is the route as the code writes it (`/guides/{guide_id}`), or `unmatched` when no route
  fits. The web server's own access log is off (`--no-access-log`), and so are the HTTP client's line per database query
  and Stripe's line per request. `Request served` replaces the access log: one line for each request that gets no end
  line, except the health check and CORS preflights.
- **An error's message.** A database, parser or model error can quote what a student typed. The log has its class, its
  status or code (`APIError code=23505`), and the traceback with files, lines and functions. This covers background threads too.
- **Ids, emails, IP addresses, tokens and links.** The filter replaces them (`[id]`, `[email]`, `[ip]`, `[billing-id]`,
  `[redacted]`). It is the backstop: it can't recognise a name or a title, so a log call logs a count or a status, and
  passes an exception as itself: `logger.warning("It failed: %s", error)`, never `f"{error}"` or `str(error)`.

If a calendar link ever does reach a log, raise `FEED_LINK_VERSION` in `routers/connectors.py`: every link given out so far
stops working at the next deploy, and students subscribe again in Settings > Connectors. Don't change a server secret for it.
The old links work until "Deploy backend" succeeds, and again if that deploy is rolled back.

To look into one account's billing problem, start from Stripe or the database: the log no longer names the account. The
time and the `request_id` tie the lines of one request together.

In the browser, `web/lib/errorPrivacy.mjs` and `web/lib/cspReport.mjs` clean a report before it is sent, and
`web/lib/server/reportPrivacy.mjs` cleans it again before Vercel's log gets it. A new page goes in that file's `PAGE_ROUTES`.

**The end line** is written once when a request finishes. A `Request start` with no `Request end` for the same id is a
request that never finished (the `still running` lines then show where it is stuck).

- Which requests: every one that has a start line (all POSTs, `/chat`, `/tutor/status`, so `/chat`, `/tutor/status`,
  `/tutor/session/new`, `/tutor/session/checkin`, and the `/chats` writes), any request that ends 5xx, and a Tutor
  read (`/chat*`, `/chats*`, `/tutor/*`, the polls such as `GET /tutor/session`) only when it takes 3 s or more.
  All POSTs were chosen over a short list so no Tutor write can be missed; the polls are left out when they are fast
  so they do not drown the log.
- `status`: the response status. `504` is the 60 s Tutor cap. `499` is a client that left while a streamed reply
  was being sent, or a cancelled request. A client that leaves while a plain (non-streamed) reply is still being
  worked on is not seen: that line shows the status the server produced, with the full time. An exception that
  reached the logging layer is `500` with `error=<ExceptionClassName>` (never its
  message; the traceback is the separate `Unhandled request error` line).
- `duration_ms`: from the request's arrival to the last byte sent. A streamed reply is timed to its last byte, not to
  its headers.
- `model_ms`: wall-clock time during which at least one model call was running for this request. Calls that overlap
  in threads count their overlap once (two 0.4 s calls at the same time are about 400, not 800), so `model_ms` never
  exceeds `duration_ms`. `model_calls` counts every call started.
- `server_ms` = `duration_ms` - `model_ms`: everything that was not waiting on a model (database, our own code, waiting
  for a free worker). `server_ms` high with `model_ms` low is slowness on our side.
- `db_calls`: database round trips (PostgREST and RPC calls through `database.get_supabase()`), and `db_ms` their
  summed time (SCALE1), from sending the query to the answer's headers (the body's download is left out, small for
  these answers). Queries that run in parallel each count, so `db_ms` can exceed `server_ms`. Storage and Auth
  calls are not counted. High `db_calls` on a path is a place to batch queries.
- Model calls are the ones made through `services/llm_calls.chat`, tied to the request by its id (a context variable),
  so the worker threads the request starts (status lines, guide batches) are counted. The voice route's speech
  service (`/tutor/speak`) is not a `llm_calls` call: its time is in `server_ms`.
- A model call still running when the reply ends (the chat-title and memory tasks after a Tutor turn, or the work
  behind a 504) is not in the end line. When it finishes it writes its own `Background done` line with the same
  `request_id`, its `feature` (the usage name, e.g. `chat_title`, `tutor_memory`), its own `model_ms`, and
  `after_end_ms`, how long after the end line it finished.
- The lines hold no message text, tokens, emails, headers or query strings. `user=` (a short hash) is on the start
  line only; join on `request_id`.

Two searches to save in Axiom (dataset `cordia-backend-logs`; the field holding the log text is the one the shipper
writes through the HTTP sink, usually `message`; adjust the name if the dataset shows another):

1. Slow turns (30 s or more):
   ```
   ['cordia-backend-logs']
   | where message contains "Request end"
   | parse message with * "path=" path " status=" status:long " duration_ms=" duration_ms:long " model_ms=" model_ms:long " model_calls=" model_calls:long " server_ms=" server_ms:long *
   | where duration_ms > 30000
   | project _time, message, path, status, duration_ms, model_ms, server_ms
   | sort by _time desc
   ```
2. Slowness on our side (not the model), 3 s or more:
   ```
   ['cordia-backend-logs']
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

`.github/workflows/tutor-smoke.yml` runs every 30 minutes against production, started by the smoke timer (`ops/smoke-timer`), with a 6-hourly GitHub schedule as fallback. Each run is
three Tutor turns on the test account (three Claude Haiku answers: a short question, a 2,400-character message and
a question with a class picked) plus a few small light calls around it: the status
lines, the chat title, and maybe a memory note. The crisis message and the over-limit message in the same run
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
smoke test makes about 4,700 a month. Without the id in `UNLIMITED_USER_IDS` the account runs out of turns within a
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
anyone else gets 404) with `{"crisis_screen_errors_last_65m": N}`. N above 0, a 404, a 503 or no answer fails the run, and
GitHub emails the failure. The window is 65 minutes (`SCREEN_ERROR_WINDOW_MINUTES`), wider than two 30-minute timer slots, because GitHub runs scheduled
workflows late and skips some: one error may fail two or three runs, but never none. Deploy the backend before the next scheduled run: until the route exists every run fails step `j`.
A deploy runs step `j` too, so a fix for a failing crisis screen can be rolled back for errors up to 65 minutes old: check that no error is newer than that, or deploy the fix by hand.
Search Axiom for `Tutor crisis screen failed` to find the request.
