#!/usr/bin/env bash
# Backend deploy that is not "done" until the signed-in Tutor smoke test passes (O1, 2026-12-09).
#   1. remembers the release that is live now (fly releases --json), so there is something to go back to
#   2. fly deploy from backend/
#   3. waits for every machine to be started and its checks passing
#   4. runs scripts/smoke_tutor.py (two Haiku calls; needs CORDIA_SMOKE_EMAIL and CORDIA_SMOKE_PASSWORD in the environment)
# On any failure it prints the exact rollback command and exits non-zero. It never rolls back by itself.
# Before deploying it checks: CORDIA_SMOKE_EMAIL, CORDIA_SMOKE_PASSWORD and CORDIA_SMOKE_USER_ID are set (the smoke test
# needs them; it refuses to run as any account but that id), the
# previous release image can be read (so a rollback command exists), and the Fly app has the secrets
# UNLIMITED_USER_IDS and CORDIA_SMOKE_USER_ID (names only: values can't be read; the smoke account's id must be in
# UNLIMITED_USER_IDS or it runs out of its plan's monthly Tutor turns). FORCE=1 skips the last two checks.
# The smoke run is tried once more after RETRY_WAIT seconds (default 30) when it fails with a 409 "already working"
# (it overlapped the scheduled run).
# Env: FLY_APP (default autostudy-ai), HEALTH_WAIT_SECONDS (default 300), FORCE, RETRY_WAIT,
#      SMOKE_SCRIPT (default scripts/smoke_tutor.py; tests point it at a stub).
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${FLY_APP:-autostudy-ai}"
WAIT="${HEALTH_WAIT_SECONDS:-300}"
SMOKE="${SMOKE_SCRIPT:-$ROOT/scripts/smoke_tutor.py}"

# The image of the release live now (the newest one that succeeded), read before the deploy changes it.
previous_image() {
  fly releases --json -a "$APP" 2>/dev/null | python3 -c '
import json, sys
try:
    releases = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for r in releases:
    status = str(r.get("Status", r.get("status", ""))).lower()
    image = r.get("ImageRef") or r.get("image_ref") or r.get("imageRef") or ""
    if image and status in ("complete", "succeeded", "success", ""):
        print(image)
        break
'
}

PREVIOUS="$(previous_image)"

if [ -z "${CORDIA_SMOKE_EMAIL:-}" ] || [ -z "${CORDIA_SMOKE_PASSWORD:-}" ] || [ -z "${CORDIA_SMOKE_USER_ID:-}" ]; then
  echo "NOT DEPLOYING: set CORDIA_SMOKE_EMAIL, CORDIA_SMOKE_PASSWORD and CORDIA_SMOKE_USER_ID in the environment first (the smoke test needs them)." >&2
  exit 2
fi
if [ -z "$PREVIOUS" ] && [ "${FORCE:-}" != "1" ]; then
  echo "NOT DEPLOYING: the previous release image could not be read from 'fly releases --json -a $APP', so there would be no rollback command. FORCE=1 deploys anyway." >&2
  exit 2
fi
if [ "${FORCE:-}" != "1" ]; then
  SECRETS="$(fly secrets list -a "$APP" --json 2>/dev/null)"
  for name in UNLIMITED_USER_IDS CORDIA_SMOKE_USER_ID; do
    case "$SECRETS" in
      *"\"$name\""*) ;;
      *) echo "NOT DEPLOYING: the Fly secret $name is not set on $APP (the smoke account must be in UNLIMITED_USER_IDS, and its id in CORDIA_SMOKE_USER_ID). FORCE=1 deploys anyway." >&2; exit 2 ;;
    esac
  done
fi

fail() {
  echo "DEPLOY NOT DONE: $1" >&2
  if [ -n "$PREVIOUS" ]; then
    echo "Roll back to the release that was live before this deploy:" >&2
    echo "  fly deploy --image $PREVIOUS -a $APP" >&2
  else
    echo "No previous release image could be read. List them with: fly releases --json -a $APP" >&2
  fi
  exit 1
}

echo "Live release image before deploy: ${PREVIOUS:-unknown}"
( cd "$ROOT/backend" && fly deploy -a "$APP" ) || fail "fly deploy failed"

echo "Waiting up to ${WAIT}s for the machines to be healthy..."
deadline=$(( $(date +%s) + WAIT ))
healthy=0
while [ "$(date +%s)" -lt "$deadline" ]; do
  if fly status --json -a "$APP" 2>/dev/null | python3 -c '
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
'; then healthy=1; break; fi
  sleep 5
done
[ "$healthy" = 1 ] || fail "the machines were not healthy within ${WAIT}s"

echo "Running the signed-in Tutor smoke test (two Tutor turns plus small light calls)..."
SMOKE_OUT="$(python3 "$SMOKE" 2>&1)"; SMOKE_CODE=$?
echo "$SMOKE_OUT"
if [ "$SMOKE_CODE" -ne 0 ] && echo "$SMOKE_OUT" | grep -q "status=409"; then
  echo "The smoke test met a 409 (the Tutor was already working: probably the scheduled run). Trying once more in ${RETRY_WAIT:-30}s..."
  sleep "${RETRY_WAIT:-30}"
  SMOKE_OUT="$(python3 "$SMOKE" 2>&1)"; SMOKE_CODE=$?
  echo "$SMOKE_OUT"
fi
[ "$SMOKE_CODE" -eq 0 ] || fail "the Tutor smoke test failed"
echo "DEPLOY DONE: deployed, healthy, and the Tutor smoke test passed."
