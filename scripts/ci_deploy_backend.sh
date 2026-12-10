#!/usr/bin/env bash
# CI backend deploy with automatic rollback (D1, 2026-12-10). Run by .github/workflows/deploy-backend.yml.
#   0. preflight, BEFORE anything is deployed: scripts/smoke_tutor.py exists, the smoke secrets are set, and the image that
#      is live now (newest complete release, flyctl releases --json) can be read. Any of these missing = exit 1, no deploy.
#   1. flyctl deploy --remote-only --strategy rolling   (from backend/)
#   2. wait until at least one machine is started and every started machine has its checks passing
#   3. python3 scripts/smoke_tutor.py (one retry after RETRY_WAIT seconds on a 409 "already working")
# If step 1, 2 or 3 fails it redeploys the image recorded in 0 (flyctl deploy --image <it> --strategy rolling), waits for
# health again, writes a summary and exits 1 so the workflow fails (GitHub emails the owner). If the rollback itself
# fails it says so loudly (::error:: ROLLBACK FAILED). Exit codes: 0 deployed and smoke passed; 1 anything else.
# Secrets are never printed: the script only tests that they are non-empty. The smoke script prints no ids or emails.
# Env: FLY_APP (default autostudy-ai), HEALTH_WAIT_SECONDS (default 300), RETRY_WAIT (default 30),
#      SMOKE_SCRIPT (default scripts/smoke_tutor.py), DEPLOY_DIR (default backend), GITHUB_STEP_SUMMARY (set by Actions).
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${FLY_APP:-autostudy-ai}"
WAIT="${HEALTH_WAIT_SECONDS:-300}"
SMOKE="${SMOKE_SCRIPT:-$ROOT/scripts/smoke_tutor.py}"
DIR="${DEPLOY_DIR:-$ROOT/backend}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"

note() { echo "$*"; echo "$*" >> "$SUMMARY" 2>/dev/null || true; }
err() { echo "::error::$*"; echo "$*" >> "$SUMMARY" 2>/dev/null || true; }

# The image of the release live now: the newest release that completed.
previous_image() {
  flyctl releases --json -a "$APP" 2>/dev/null | python3 -c '
import json, sys
try:
    releases = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for r in releases:
    status = str(r.get("Status", r.get("status", ""))).lower()
    image = r.get("ImageRef") or r.get("image_ref") or r.get("imageRef") or ""
    if image and status in ("complete", "succeeded", "success"):
        print(image)
        break
'
}

# 0 when >= 1 machine is started and every started machine has all checks passing, within $WAIT seconds.
wait_healthy() {
  local deadline=$(( $(date +%s) + WAIT ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if flyctl status --json -a "$APP" 2>/dev/null | python3 -c '
import json, sys
try:
    machines = json.load(sys.stdin).get("Machines") or []
except Exception:
    sys.exit(1)
started = [m for m in machines if m.get("state") == "started"]
if not started:
    sys.exit(1)
for m in started:
    for check in m.get("checks") or []:
        if check.get("status") != "passing":
            sys.exit(1)
sys.exit(0)
'; then return 0; fi
    sleep "${HEALTH_POLL:-5}"
  done
  return 1
}

run_smoke() {
  SMOKE_OUT="$(python3 "$SMOKE" 2>&1)"; SMOKE_CODE=$?
  echo "$SMOKE_OUT"
}

# ---- 0. preflight: nothing has been deployed yet ----
if [ ! -f "$SMOKE" ]; then
  err "NOT DEPLOYING: the smoke test script is missing (${SMOKE#"$ROOT"/}). This commit predates the smoke test; it will not deploy without it."
  exit 1
fi
for name in CORDIA_SMOKE_EMAIL CORDIA_SMOKE_PASSWORD CORDIA_SMOKE_USER_ID; do
  if [ -z "${!name:-}" ]; then
    err "NOT DEPLOYING: the secret $name is empty or not readable by this job (repo secrets CORDIA_SMOKE_EMAIL, CORDIA_SMOKE_PASSWORD, CORDIA_SMOKE_USER_ID)."
    exit 1
  fi
done
PREVIOUS="$(previous_image)"
if [ -z "$PREVIOUS" ]; then
  err "NOT DEPLOYING: the live image could not be read from 'flyctl releases --json -a $APP', so there would be nothing to roll back to."
  exit 1
fi
note "Live image before this deploy (rollback target): \`$PREVIOUS\`"

# ---- failure path: roll back, report, fail the job ----
rollback_and_fail() {
  local what="$1"
  err "DEPLOY FAILED: $what. Rolling back to $PREVIOUS."
  if ( cd "$DIR" && flyctl deploy --image "$PREVIOUS" --strategy rolling -a "$APP" ) && wait_healthy; then
    note "## Deploy failed, rolled back
- What failed: $what
- Rolled back to: \`$PREVIOUS\`
- Rollback succeeded: yes (machines healthy). The site is back on the previous image; fix the failure and merge again."
    echo "::error::Deploy failed ($what); rolled back to the previous image and it is healthy."
  else
    note "## DEPLOY FAILED AND THE ROLLBACK FAILED
- What failed: $what
- Tried to roll back to: \`$PREVIOUS\`
- Rollback succeeded: NO. Production may be unhealthy right now. Run: flyctl deploy --image $PREVIOUS --strategy rolling -a $APP"
    echo "::error::ROLLBACK FAILED after '$what'. PRODUCTION MAY BE DOWN. Run: flyctl deploy --image $PREVIOUS --strategy rolling -a $APP"
  fi
  exit 1
}

# ---- 1-3. deploy, health, smoke ----
( cd "$DIR" && flyctl deploy --remote-only --strategy rolling -a "$APP" ) || rollback_and_fail "flyctl deploy failed"
wait_healthy || rollback_and_fail "the machines were not started with passing checks within ${WAIT}s"

echo "Running the signed-in Tutor smoke test..."
run_smoke
if [ "$SMOKE_CODE" -ne 0 ] && echo "$SMOKE_OUT" | grep -q "status=409"; then
  echo "The smoke test met a 409 (the Tutor was already working). Trying once more in ${RETRY_WAIT:-30}s..."
  sleep "${RETRY_WAIT:-30}"
  run_smoke
fi
[ "$SMOKE_CODE" -eq 0 ] || rollback_and_fail "the Tutor smoke test failed"

note "## Deploy done
Deployed, machines healthy, and the Tutor smoke test passed. Previous image (for a manual rollback): \`$PREVIOUS\`"
exit 0
