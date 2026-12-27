---
name: classroom-orientation
description: Map of the Cordia Classroom repo. Use when a task needs the test commands, the code layout, backend deploys, extension capture rules, billing history, or past owner decisions about guides, uploads and the Tutor.
---

# Cordia Classroom orientation

`CLAUDE.md` owns the rules and `docs/CORDIA-HANDOFF.md` owns how work ships. This file is the map. Read only the reference that matches the task. The references are dated notes: when one disagrees with the code or `docs/CORDIA-HANDOFF.md`, the note is out of date, so fix it.

| Task touches | Read |
| :- | :- |
| Finding code, moving modules, CSP, the client cache, domains | `references/architecture.md` |
| CI jobs, deploying from a cloud session | `references/deploy.md` |
| API routes, Supabase errors, Stripe and billing | `references/backend.md` |
| Guide questions, practice problems, study styles | `references/content.md` |
| Capture in `extension/` | `references/extension.md` |
| Uploads, the Create page, Canvas, the Tutor on web or in the extension | `references/ui.md` |
| Old branch notes | `references/history.md` |

When you learn something durable, add it to the matching reference, not here.

## Talking to the owners
- Sign-offs come from the decision-maker named in `docs/CORDIA-HANDOFF.md`.
- They don't write the code; Claude does, and they prompt and test. Explain in plain language: "the live version" not "main", "saved changes" not "commits", "old draft copies" not "stale branches".
- Say what it means for the product and what decision is needed, not the git mechanics.
- Their picture of it: the owner clicks Merge in GitHub, then the website goes live by itself, and a backend change follows once checks pass.

## Verify before every push (mirrors `.github/workflows/release-checks.yml`, which runs on PRs)
```sh
python3 -m venv .venv && . .venv/bin/activate   # system pip can't overwrite debian PyJWT
pip install --require-hashes -r backend/requirements.txt   # pinned lock; edit requirements.in, then re-run the uv compile line at the top of requirements.txt
python -m unittest discover -s tests
npm ci && npm ci --prefix web
npm test                       # extension-*.test.cjs need Playwright's pinned Chromium; they fail in cloud sessions only (browser build mismatch) and pass in CI
npm run build --prefix web
```
Baseline (2026-09-26, main 416e039): 111 Python tests pass, 10/12 node tests pass (2 = env-only Playwright), web build passes. CI green on main.
