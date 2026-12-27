# Smoke timer

GitHub ran the `*/10` schedule in `.github/workflows/tutor-smoke.yml` only 9 times between 2026-12-11 and 2026-12-16
(scheduled workflows are best effort and are delayed or dropped under load). This one-machine Fly app starts the
workflow itself every 30 minutes through `workflow_dispatch`. The smoke test still runs in GitHub Actions, with the same
secrets, logs and failure emails (a dispatched run's failure email goes to the token's owner).

The workflow keeps a schedule of its own every 6 hours as a fallback. That run also fails when the timer started nothing in
the last 75 minutes, so a stopped timer or an expired token emails instead of going quiet. Until the timer is
deployed, that check fails on purpose.

The crisis-error window (65 minutes) only holds while the timer runs; the 6-hourly fallback alone leaves gaps.
A dispatched run's failure email goes to the token's owner, so the token should belong to whoever watches production.

## Setup (once)

1. Create a fine-grained token: https://github.com/settings/personal-access-tokens/new
   - Resource owner: CordiaAI. Repository access: only `cordia-classroom`.
   - Permissions: Repository, Actions, Read and write. Nothing else.
   - Expiry: the longest the organization allows; note the date.
2. From the repository:
   ```zsh
   cd ~/cordia-classroom && git pull -q && cd ops/smoke-timer
   fly apps create cordia-smoke-timer --org personal
   read -s 'T?GitHub token: ' && echo && fly secrets set GH_DISPATCH_TOKEN="$T" -a cordia-smoke-timer --stage; unset T
   fly deploy -a cordia-smoke-timer --ha=false
   fly logs -a cordia-smoke-timer
   ```
   Within 30 minutes the log shows `smoke-timer: dispatched HH:MM`, and a "Tutor smoke test" run appears under
   Actions with the event `workflow_dispatch`.

## After a change to run.sh

Merging does not deploy this app. From `main`: `cd ~/cordia-classroom && git pull -q && cd ops/smoke-timer && fly deploy -a cordia-smoke-timer --ha=false`.
Before a longer interval goes out, open the latest "Tutor smoke test" run: step j must say `crisis_screen_errors_last_65m=0`.
If it warns that the server counts only 25 minutes, the backend is on older code: deploy the backend first, or errors
between two runs go unseen. After rolling the backend back that far, set `INTERVAL_SECONDS=600` and deploy the timer again.

## When the token expires

The log shows `dispatch FAILED http=401`. Make a new token as above, then
`read -s 'T?GitHub token: ' && echo && fly secrets set GH_DISPATCH_TOKEN="$T" -a cordia-smoke-timer; unset T`.

Cost: one shared-cpu-1x machine with 256 MB, about $2 a month.
