#!/usr/bin/env bash
# Decides whether deploy-backend.yml should deploy (D1). Writes deploy=true to $GITHUB_OUTPUT, or nothing to skip.
# It compares the checked-out commit's backend/ with the commit of the last SUCCESSFUL run of this workflow (each run's
# title, set by run-name:, ends with the commit it handled), not just HEAD~1. So a queued run that GitHub dropped (it keeps only
# one pending run per concurrency group) can never leave a backend change undeployed. Anything unknown means deploy.
# The baseline is the last successful run on ANY branch, manual runs included. A commit behind the baseline is skipped.
# Needs: GH_TOKEN, GITHUB_REPOSITORY, EVENT_NAME, and the commit checked out. Env WORKFLOW_FILE (default deploy-backend.yml).
set -u
OUT="${GITHUB_OUTPUT:-/dev/stdout}"
deploy() { echo "$1"; echo "deploy=true" >> "$OUT"; exit 0; }

[ "${EVENT_NAME:-}" = "workflow_dispatch" ] && deploy "Manual run: deploying."
title="$(gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/${WORKFLOW_FILE:-deploy-backend.yml}/runs?status=success&per_page=1" \
  --jq '.workflow_runs[0].display_title' 2>/dev/null)" || deploy "Could not read the last successful run: deploying."
base="$(printf '%s' "$title" | grep -oE '[0-9a-f]{40}' | head -1)"
[ -n "$base" ] || deploy "No earlier successful run with a commit in its title: deploying."
head="$(git rev-parse HEAD 2>/dev/null)" || deploy "Could not read HEAD: deploying."
# Never put older code over newer: a run for a commit that is BEHIND the last deployed one (re-run, out-of-order) skips.
rel="$(gh api "repos/${GITHUB_REPOSITORY}/compare/${base}...${head}" --jq '.status' 2>/dev/null)" || deploy "Could not compare with ${base:0:7}: deploying."
case "$rel" in
  behind) echo "This commit is older than the last deployed one (${base:0:7}): skipping, so older code is not deployed over newer."; exit 0 ;;
  identical) echo "This commit is the last deployed one: skipping."; exit 0 ;;
  ahead|diverged) ;;
  *) deploy "Unknown relation '$rel' to ${base:0:7}: deploying." ;;
esac
git fetch --no-tags --depth=1 origin "$base" >/dev/null 2>&1 || deploy "Could not fetch the last deployed commit: deploying."
git diff --quiet "$base" HEAD -- backend/ 2>/dev/null
case $? in
  0) echo "backend/ is unchanged since the last successful run (${base:0:7}): skipping." ;;
  *) deploy "backend/ changed since ${base:0:7} (or could not be compared): deploying." ;;
esac
