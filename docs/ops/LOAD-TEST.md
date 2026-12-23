# Load test

`scripts/loadtest/student_session.js` (k6) plays students: open the app (profile, classes, guides, Tutor session),
start a chat, ask the Tutor, read the answer, ask a follow-up, then study quietly. Think times are drawn from ranges so
students drift apart. `scripts/loadtest/local_stack.py` is the real API in one process with a fake database and a fake
model, so a local run costs nothing and touches no real data: each database round trip is charged `DB_RTT_MS`, each
Tutor model step takes `MODEL_SECONDS`, background title calls take `LIGHT_SECONDS`.

## Run it locally

```sh
python3 -m venv .venv && . .venv/bin/activate && pip install --require-hashes -r backend/requirements.txt
go install go.k6.io/k6@latest                                # or any k6 release: https://grafana.com/docs/k6/
DB_RTT_MS=20 python scripts/loadtest/local_stack.py 2> stack.log
K6_NO_USAGE_REPORT=true PEAK=150 RAMP=45 HOLD=90 THINK_SCALE=0.3 k6 run scripts/loadtest/student_session.js
python scripts/loadtest/summarize_end_lines.py < stack.log  # per path: p50/p95 and database round trips per request
```

Settings: `PEAK` students at the top, `RAMP` and `HOLD` seconds, `THINK_SCALE` (1 = real think times; lower makes each
student busier), `THREADS` (the worker pool; 0 = the app's own setting). The script's thresholds (page reads p95 under
1 s, Tutor turn p95 under 20 s, errors under 1%) mark where a run counts as broken.

## Run it against staging

`API_URL=https://<staging app>.fly.dev TOKENS_FILE=tokens.json k6 run scripts/loadtest/student_session.js`, with
`tokens.json` a list of access tokens for seeded test accounts. Staging is a separate Supabase project and Fly app with
no real student data. Never point the script at production: it creates chats and spends real model calls.
