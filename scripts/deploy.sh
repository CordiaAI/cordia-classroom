#!/usr/bin/env bash
# Backend deploy that is not "done" until the signed-in Tutor smoke test passes (O1, 2026-12-09).
#   1. remembers the release that is live now (fly releases --json), so there is something to go back to
#   2. fly deploy from backend/
#   3. waits for every machine to be started and its checks passing
#   4. runs scripts/smoke_tutor.py (one Haiku call; needs CORDIA_SMOKE_EMAIL and CORDIA_SMOKE_PASSWORD in the environment)
# On any failure it prints the exact rollback command and exits non-zero. It never rolls back by itself.
# Env: FLY_APP (default autostudy-ai), HEALTH_WAIT_SECONDS (default 300),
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

echo "Running the signed-in Tutor smoke test (one Haiku call)..."
python3 "$SMOKE" || fail "the Tutor smoke test failed"
echo "DEPLOY DONE: deployed, healthy, and the Tutor smoke test passed."
