#!/usr/bin/env bash
# Decides whether deploy-backend.yml should deploy (D1). Writes deploy=true to $GITHUB_OUTPUT, or nothing to skip.
# It compares the checked-out commit's backend/ with the commit of the last SUCCESSFUL run of this workflow (each run's
# title, set by run-name:, ends with the commit it handled), not just HEAD~1. So a queued run that GitHub dropped (it keeps only
# one pending run per concurrency group) can never leave a backend change undeployed. Anything unknown means deploy.
# Needs: GH_TOKEN, GITHUB_REPOSITORY, EVENT_NAME, and the commit checked out. Env WORKFLOW_FILE (default deploy-backend.yml).
set -u
OUT="${GITHUB_OUTPUT:-/dev/stdout}"
deploy() { echo "$1"; echo "deploy=true" >> "$OUT"; exit 0; }

[ "${EVENT_NAME:-}" = "workflow_dispatch" ] && deploy "Manual run: deploying."
title="$(gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/${WORKFLOW_FILE:-deploy-backend.yml}/runs?status=success&per_page=1" \
  --jq '.workflow_runs[0].display_title' 2>/dev/null)" || deploy "Could not read the last successful run: deploying."
base="$(printf '%s' "$title" | grep -oE '[0-9a-f]{40}' | head -1)"
[ -n "$base" ] || deploy "No earlier successful run with a commit in its title: deploying."
git fetch --no-tags --depth=1 origin "$base" >/dev/null 2>&1 || deploy "Could not fetch the last deployed commit: deploying."
git diff --quiet "$base" HEAD -- backend/ 2>/dev/null
case $? in
  0) echo "backend/ is unchanged since the last successful run (${base:0:7}): skipping." ;;
  *) deploy "backend/ changed since ${base:0:7} (or could not be compared): deploying." ;;
esac
