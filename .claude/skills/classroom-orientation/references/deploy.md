# CI jobs and deploying the backend from a cloud session

## CI and deploys (hardening, 2026-12-09)
- `release-checks.yml` jobs: `security` (pip-audit on the pinned lock, bandit -ll, npm audit --audit-level=high for root and web), `verify` (tests/build), `oauth-lockdown`, `backend-image` (docker build + boots as non-root). `main` requires `verify` and `CodeQL`; the backend deploy waits for all four jobs.
- Backend deps: `backend/requirements.in` = what we depend on; `backend/requirements.txt` = exact versions + hashes (Docker and CI install with `--require-hashes`). Never hand-edit the .txt.
- `deploy-backend.yml` deploys the API to Fly after release checks pass on a main push that touched `backend/` (or by hand from the Actions tab). Needs the `FLY_API_TOKEN` secret on the `production` environment.
- Dockerfile: python:3.13-slim (same as CI), runs as uid 10001. Fly health check on `/`.
- `backend/body_limit.py` caps request bodies on bytes received (chunked uploads included): 60 MB multipart, 8 MB otherwise.
- Dependabot opens grouped weekly update PRs (pip, both npm trees, actions).

## Deploying the backend from a cloud session
Merging already deploys the backend. This is the manual fallback, for when that workflow can't do it and the owner asks you to deploy. You can do it from a cloud session, so don't say that you can't.
- Install the CLI by building it (since 2026-11 the install script and GitHub release downloads are refused here: github.com only serves this repo, and Auto mode blocks piping install.sh). Go is preinstalled: `GIT_LFS_SKIP_SMUDGE=1 git clone --depth 1 https://github.com/superfly/flyctl /home/user/superfly/flyctl && cd /home/user/superfly/flyctl && GOTOOLCHAIN=auto go build -o /root/.fly/bin/flyctl .` (~3 min; public clone works through the git proxy).
- Auto mode's safety check blocks building outside code. Say so up front, in one line, before trying: ask the owner to switch the mode dropdown next to the message box from Auto to **Accept edits** and approve the pop-ups. Don't make them try fly.io, PowerShell or a new key first: none of those were the problem.
- Auth comes from the `FLY_API_TOKEN` environment variable (deploy token for app `autostudy-ai`, already on the Default environment). Never ask for the token in chat or for a new one.
- Deploy only merged `main`. `scripts/deploy.sh` is the normal manual deploy: it records the live image and runs the smoke test (it needs the `CORDIA_SMOKE_*` variables). If it can't run here, tell the owner before you deploy without it, and first write down the live image (`flyctl releases --json -a autostudy-ai`, `ImageRef` of the newest successful one) so you can roll back with `flyctl deploy -a autostudy-ai --image <previous image>`.
- The direct command here is `cd backend && /root/.fly/bin/flyctl deploy --remote-only --depot=false` (plain `fly deploy` fails because the proxy breaks the default Depot builder's TLS). Then check `flyctl logs --no-tail`, a 200 from https://autostudy-ai.fly.dev/, and that the deployed code has the change (`flyctl ssh console -C "grep ..."` works).
- One owner is on Windows and doesn't use a terminal: never hand them a terminal command as the fallback.
