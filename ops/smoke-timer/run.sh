#!/bin/sh
# Every 10 minutes (on :00, :10, :20 ... UTC), ask GitHub to run the Tutor smoke workflow on main.
# GH_DISPATCH_TOKEN (Fly secret): a fine-grained token for this repository only, permission "Actions: read and write".
# A refused or failed request is logged as "smoke-timer: dispatch FAILED" and retried at the next slot.
set -u
REPO="CordiaAI/cordia-classroom"
WORKFLOW="tutor-smoke.yml"
INTERVAL_SECONDS=600   # tests/test_crisis_screen_errors.py checks the crisis-error window against this
URL="https://api.github.com/repos/$REPO/actions/workflows/$WORKFLOW/dispatches"

if [ -z "${GH_DISPATCH_TOKEN:-}" ]; then
  echo "smoke-timer: GH_DISPATCH_TOKEN is not set; set it with fly secrets set" >&2
  sleep 3600
  exit 1
fi

while true; do
  now=$(date -u +%s)
  sleep $(( INTERVAL_SECONDS - now % INTERVAL_SECONDS ))
  code=$(curl -sS -o /tmp/resp -w '%{http_code}' --max-time 30 -X POST "$URL" \
    -H "Authorization: Bearer $GH_DISPATCH_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    -H "Content-Type: application/json" \
    -d '{"ref":"main"}')
  if [ "$code" = "204" ]; then
    echo "smoke-timer: dispatched $(date -u +%H:%M)"
  else
    echo "smoke-timer: dispatch FAILED http=$code $(head -c 300 /tmp/resp)" >&2
  fi
done
