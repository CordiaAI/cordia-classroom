#!/usr/bin/env bash
# CI backend deploy with automatic rollback (D1, 2026-12-10). Run by .github/workflows/deploy-backend.yml.
#   ci_deploy_backend.sh                    deploy, verify, roll back on failure
#   ci_deploy_backend.sh --rollback-fallback  run by a later `if: failure() || cancelled()` step: if the main run died
#                                           mid-deploy (step timeout, job cancel, runner kill) and never rolled back, do it now.
# Main run:
#   0. preflight, BEFORE anything is deployed. Any miss = exit 1, no deploy:
#        - scripts/smoke_tutor.py exists and its Python import (httpx) works
#        - CORDIA_SMOKE_EMAIL, CORDIA_SMOKE_PASSWORD, CORDIA_SMOKE_USER_ID are set
#        - the Fly secret NAMES UNLIMITED_USER_IDS and CORDIA_SMOKE_USER_ID exist on the app
#        - the live image (the newest COMPLETE release; if its image is empty that is a failure, no older one is used) is readable
#   1. flyctl deploy --remote-only --strategy rolling (under `timeout`)
#   2. wait until >= 1 machine is started and every started machine has its checks passing
#   3. python3 scripts/smoke_tutor.py (one retry after RETRY_WAIT seconds on a 409)
# On failure in 1-3 it redeploys the recorded image (flyctl deploy --image ... --strategy rolling, under `timeout`), waits for
# health, writes a summary and exits 1 (the workflow fails; GitHub emails the owner). If the deploy failed and Fly created no
# new release, there is nothing to undo: it only fails with a summary. If the rollback itself fails: ::error:: ROLLBACK FAILED.
# Secrets are only tested for being non-empty, never printed. The smoke script prints no ids or emails.
# Env: FLY_APP (autostudy-ai), HEALTH_WAIT_SECONDS (300), RETRY_WAIT (30), DEPLOY_TIMEOUT (12m), SMOKE_TIMEOUT_SECONDS (240 per run, so at most two runs), ROLLBACK_TIMEOUT (10m),
#      SMOKE_SCRIPT, PYTHON (python3), DEPLOY_DIR (backend), STATE_DIR, GITHUB_STEP_SUMMARY.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${FLY_APP:-autostudy-ai}"
WAIT="${HEALTH_WAIT_SECONDS:-300}"
SMOKE="${SMOKE_SCRIPT:-$ROOT/scripts/smoke_tutor.py}"
DIR="${DEPLOY_DIR:-$ROOT/backend}"
PY="${PYTHON:-python3}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"
STATE="${STATE_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ci-deploy-backend}"

note() { echo "$*"; echo "$*" >> "$SUMMARY" 2>/dev/null || true; }
err() { echo "::error::$*"; echo "$*" >> "$SUMMARY" 2>/dev/null || true; }
set_state() { mkdir -p "$STATE" && echo "$1" > "$STATE/state"; }

# Image of the newest release whose status is complete. Prints it (possibly empty); prints nothing if no complete release.
previous_image() {
  timeout 60 flyctl releases --json -a "$APP" 2>/dev/null | python3 -c '
import json, sys
try:
    releases = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for r in releases:
    status = str(r.get("Status", r.get("status", ""))).lower()
    if status in ("complete", "succeeded", "success"):
        print(r.get("ImageRef") or r.get("image_ref") or r.get("imageRef") or "")
        break
'
}

# Highest release version number, or the word "unknown" when the releases can't be read (never 0).
latest_version() {
  timeout 60 flyctl releases --json -a "$APP" 2>/dev/null | python3 -c '
import json, sys
try:
    versions = [int(r.get("Version", r.get("version"))) for r in json.load(sys.stdin)]
    print(max(versions) if versions else "unknown")
except Exception:
    print("unknown")
'
}

# 0 when >= 1 machine is started and every started machine has all checks passing, within $WAIT seconds.
wait_healthy() {
  local deadline=$(( $(date +%s) + WAIT ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if timeout 60 flyctl status --json -a "$APP" 2>/dev/null | python3 -c '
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

# Redeploy the recorded image, then wait for health. Writes the summary. Returns 0 when production is healthy again.
do_rollback() {
  local what="$1" previous="$2"
  err "DEPLOY FAILED: $what. Rolling back to $previous."
  if ( cd "$DIR" && timeout -k 30s "${ROLLBACK_TIMEOUT:-10m}" flyctl deploy --image "$previous" --strategy rolling -a "$APP" ) && wait_healthy; then
    note "## Deploy failed, rolled back
- What failed: $what
- Rolled back to: \`$previous\`
- Rollback succeeded: yes (machines healthy). Production is back on the previous image; fix the failure and merge again."
    set_state handled
    return 0
  fi
  note "## DEPLOY FAILED AND THE ROLLBACK FAILED
- What failed: $what
- Tried to roll back to: \`$previous\`
- Rollback succeeded: NO. Production may be unhealthy right now. Run: flyctl deploy --image $previous --strategy rolling -a $APP"
  set_state handled
  echo "::error::ROLLBACK FAILED after '$what'. PRODUCTION MAY BE DOWN. Run: flyctl deploy --image $previous --strategy rolling -a $APP"
  return 1
}

# Roll back only if Fly created a release after the one recorded before the deploy.
rollback_or_report() {
  local what="$1" previous="$2" before="$3" after
  after="$(latest_version)"
  if [ "$after" != "unknown" ] && [ "$before" != "unknown" ] && [ "$after" = "$before" ]; then
    set_state handled
    err "DEPLOY FAILED: $what. Fly created no new release (still version $before), so production is unchanged and nothing was rolled back."
    note "## Deploy failed, nothing to roll back
- What failed: $what
- No new Fly release was created (latest is still v$before, image \`$previous\`). Production was not changed."
    return 1
  fi
  do_rollback "$what" "$previous"
  return 1
}

# ---- fallback mode: the main run died without rolling back ----
if [ "${1:-}" = "--rollback-fallback" ]; then
  if [ "$(cat "$STATE/state" 2>/dev/null)" != "deploying" ]; then
    echo "Rollback fallback: nothing to do (state: $(cat "$STATE/state" 2>/dev/null || echo none))."
    exit 0
  fi
  PREVIOUS="$(cat "$STATE/previous_image")"; BEFORE="$(cat "$STATE/version_before" 2>/dev/null || echo 0)"
  rollback_or_report "the deploy step was killed or cancelled before it finished" "$PREVIOUS" "$BEFORE" || exit 1
fi

# ---- 0. preflight: nothing has been deployed yet ----
if [ ! -f "$SMOKE" ]; then
  err "NOT DEPLOYING: the smoke test script is missing (${SMOKE#"$ROOT"/}). This commit predates the smoke test; it will not deploy without it."
  exit 1
fi
if ! "$PY" -c "import httpx" >/dev/null 2>&1; then
  err "NOT DEPLOYING: the smoke test needs the Python package httpx and it can't be imported here (the workflow must pip install httpx==0.28.1), so every smoke run would fail."
  exit 1
fi
for name in CORDIA_SMOKE_EMAIL CORDIA_SMOKE_PASSWORD CORDIA_SMOKE_USER_ID; do
  if [ -z "${!name:-}" ]; then
    err "NOT DEPLOYING: the secret $name is empty or not readable by this job (repo secrets CORDIA_SMOKE_EMAIL, CORDIA_SMOKE_PASSWORD, CORDIA_SMOKE_USER_ID)."
    exit 1
  fi
done
SECRETS="$(timeout 60 flyctl secrets list -a "$APP" --json 2>/dev/null)" || SECRETS=""
if [ -z "$SECRETS" ]; then
  err "NOT DEPLOYING: could not list the Fly secrets on $APP (flyctl failed, timed out or the token is wrong), so the smoke account's secrets can't be checked."
  exit 1
fi
for name in UNLIMITED_USER_IDS CORDIA_SMOKE_USER_ID; do
  case "$SECRETS" in
    *"\"$name\""*) ;;
    *) err "NOT DEPLOYING: the Fly secret $name is not set on $APP (the smoke account must be in UNLIMITED_USER_IDS and its id in CORDIA_SMOKE_USER_ID, or the smoke runs out of Tutor turns)."; exit 1 ;;
  esac
done
PREVIOUS="$(previous_image)"
if [ -z "$PREVIOUS" ]; then
  err "NOT DEPLOYING: the image of the newest complete release could not be read from 'flyctl releases --json -a $APP' (no complete release, or its image is empty), so there would be nothing safe to roll back to."
  exit 1
fi
BEFORE="$(latest_version)"
mkdir -p "$STATE" && echo "$PREVIOUS" > "$STATE/previous_image" && echo "$BEFORE" > "$STATE/version_before"
note "Live image before this deploy (rollback target): \`$PREVIOUS\` (release v$BEFORE)"

# ---- 1-3. deploy, health, smoke ----
set_state deploying
( cd "$DIR" && timeout -k 30s "${DEPLOY_TIMEOUT:-12m}" flyctl deploy --remote-only --strategy rolling -a "$APP" ) \
  || rollback_or_report "flyctl deploy failed or timed out" "$PREVIOUS" "$BEFORE" || exit 1
wait_healthy || { rollback_or_report "the machines were not started with passing checks within ${WAIT}s" "$PREVIOUS" "$BEFORE"; exit 1; }

echo "Running the signed-in Tutor smoke test..."
run_smoke() { SMOKE_OUT="$(timeout -k 10s "${SMOKE_TIMEOUT_SECONDS:-240}" "$PY" "$SMOKE" 2>&1)"; SMOKE_CODE=$?; echo "$SMOKE_OUT"; }
run_smoke
if [ "$SMOKE_CODE" -ne 0 ] && echo "$SMOKE_OUT" | grep -q "status=409"; then
  echo "The smoke test met a 409 (the Tutor was already working). Trying once more in ${RETRY_WAIT:-30}s..."
  sleep "${RETRY_WAIT:-30}"
  run_smoke
fi
[ "$SMOKE_CODE" -eq 0 ] || { rollback_or_report "the Tutor smoke test failed" "$PREVIOUS" "$BEFORE"; exit 1; }

set_state done
note "## Deploy done
Deployed, machines healthy, and the Tutor smoke test passed. Previous image (for a manual rollback): \`$PREVIOUS\`"
exit 0
