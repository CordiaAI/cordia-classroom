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
