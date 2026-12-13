# Backend auto-deploy (D1)

`.github/workflows/deploy-backend.yml` deploys the API to Fly after the release checks pass on a push to main
(when `backend/` changed), or by hand from the Actions tab (workflow_dispatch). The logic is `scripts/ci_deploy_backend.sh`.

What a run does, in order:
1. Preflight, before anything is deployed. It fails the job (no deploy) if `scripts/smoke_tutor.py` is not in the checked-out
   commit, if a smoke secret is empty, or if the live image cannot be read.
2. Records the live image (newest complete release from `flyctl releases --json`).
3. `flyctl deploy --remote-only --strategy rolling`, then waits (up to 5 min) until a machine is started and every started
   machine has its checks passing.
4. Runs `scripts/smoke_tutor.py` (one retry after 30 s on a 409).
5. On a failure in 3 or 4: `flyctl deploy --image <recorded> --strategy rolling`, waits for health, then fails the job
   with a summary (what failed, which image, whether the rollback worked). GitHub emails the failed run. If the rollback
   itself fails the log and summary say `ROLLBACK FAILED` with the exact command to run.

Secrets used (never printed): `FLY_API_TOKEN` (production environment), `CORDIA_SMOKE_EMAIL`, `CORDIA_SMOKE_PASSWORD`,
`CORDIA_SMOKE_USER_ID` (repo secrets).

## One deploy at a time
The job is in the concurrency group `production-deploy` (`cancel-in-progress: false`): a second merge waits for the
first deploy to finish instead of overlapping it. A manual `scripts/deploy.sh` run is not in that group, so do not run it
while a workflow run is in progress (check the Actions tab first). Prefer the Actions "Run workflow" button for a manual
deploy; use `deploy.sh` when you need it from your laptop.

NOTE for the O1 branch (#320, not edited here): `deploy.sh` could refuse to start when a run is active, e.g.
`gh run list --workflow deploy-backend.yml --status in_progress --json databaseId --jq length` is non-zero. That check
needs the `gh` CLI and a login, so make it a warning, not a hard stop.

## Changes in the review pass
- The job installs Python 3.13 and `httpx==0.28.1` (the smoke test's only third-party import; same pin as
  `backend/requirements.txt`). The preflight imports it before deploying, so a broken setup stops the run with no deploy.
- Preflight also checks the Fly secret names `UNLIMITED_USER_IDS` and `CORDIA_SMOKE_USER_ID` exist (names only).
- The live image is the newest complete release. If that release has an empty image the run stops; it never falls back to an
  older release.
- `flyctl deploy` runs under `timeout` (12 min), the rollback under 10 min. A later step (`if: failure() || cancelled()`)
  runs `ci_deploy_backend.sh --rollback-fallback` for a deploy step that died midway (timeout, cancel, lost runner). The
  script records its state in `$RUNNER_TEMP`, so a normal failure (already rolled back) or a success is never rolled back twice.
- If the deploy fails and Fly created no new release (version number unchanged) nothing is rolled back; the run fails with a
  summary saying production was not changed.
- "Did the API change?" compares `backend/` with the commit of the last SUCCESSFUL run of this workflow (each run's title ends
  with its commit, set by `run-name`), via `scripts/ci_api_changed.sh` and the GitHub API (`actions: read`). That baseline is
  the last successful run on any branch, manual runs included. A commit that is behind the baseline (GitHub compare status
  `behind`) or identical to it is skipped, so older code is never deployed over newer. If the relation or the baseline cannot be
  determined, it deploys.
- GitHub keeps only one pending run per concurrency group: when several merges queue behind a running deploy, the older waiting
  ones are dropped and only the newest runs. That is safe only because the surviving run diffs against the last successful
  deploy (so a dropped run's backend change is still picked up) and the newest commit contains the older ones.
- `setup-flyctl` is pinned to the 1.6 (node24) commit SHA and flyctl to 0.5.31.
- Time budget: deploy step 22 min, fallback step 15 min, job 45 min; flyctl deploys have a 30 s kill grace, flyctl read calls
  60 s, the smoke test 240 s per run (at most two).
- An unreadable release version is "unknown", never 0: after a failed deploy it triggers the rollback rather than the
  "no new release" conclusion. A failure to LIST Fly secrets is reported separately from a secret that is not set (both stop the run).

## Known limits
- Rollback redeploys the old image with `flyctl deploy --image`, but it also applies the CURRENT `backend/fly.toml`
  (ports, checks, VM size, env). A deploy that changed `fly.toml` therefore keeps the new config after a rollback; revert
  config changes by hand if they were the cause.
- Rollback does not undo database migrations or Supabase changes made before or alongside the deploy; ship migrations that the
  previous image can run against.
- Between the deploy and the rollback there is a window (up to the health wait plus the smoke test, a few minutes) when the
  new, failing release serves traffic; the rolling strategy keeps old machines serving until the new ones pass their checks.
- Out-of-order deploys are only blocked by the compare check. It protects against re-running an older commit; two merges that
  deploy in the wrong order are not possible because the group runs one at a time and each run deploys its own checked-out
  commit, but a hand-started `deploy.sh` from an older checkout can still put older code live.
- Merge order: `scripts/smoke_tutor.py` arrives with #320. This PR merges first, so until #320 merges every run fails the
  preflight (smoke script missing) and deploys nothing. Merge #320 promptly after this.
