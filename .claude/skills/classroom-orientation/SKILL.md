---
name: classroom-orientation
description: Use at the start of any CordiaClassroom (AutoStudyai repo) coding session to get current layout, how to run CI checks locally, branch hygiene, and known drift. Update the "State snapshot" section whenever it goes stale.
---

# CordiaClassroom orientation

`CLAUDE.md` owns the rules (pipeline tracing, prompt rules, locked slideshow capture, `fly deploy`). `PRODUCTION_RELEASE_PLAN.md` owns release priorities. This skill is the operational map.

## Talking to the owner (Jackson)
- Jackson doesn't write code or use git terms; Claude/Codex write the code, Jackson prompts and tests. Explain in plain language: "the live version" not "main", "saved changes" not "commits", "old draft copies" not "stale branches".
- Say what it means for the product and what decision is needed, not the git mechanics.
- Jackson's model: code gets pushed to GitHub, then goes live (Vercel does it automatically; the backends need a manual deploy).

## Domains (cordiaai.io only, since 2026-10-29)
- Primary: `https://classroom.cordiaai.io` (canonical, og:url, sitemap, robots, privacy/terms, extension homepage/popup/saved-guide links, support@cordiaai.io). Fly secret `FRONTEND_URL` = this (drives Stripe success/return URLs + a CORS extra origin).
- `cordiacode.com` and `autostudyai.online` are retired (2026-10-29): never reference them in code, copy, CORS, the extension or redirects. `cordiaai.io` is the company domain; `classroom.cordiaai.io` is the study app.
- Extension v2.0.0 zip for the Web Store: `extension/dist/cordia-classroom-extension-2.0.0.zip` (manifest.json at zip root; rebuild with `cd extension && zip -qr dist/<name>.zip . -x 'dist/*' README.md`). API stays on `autostudy-ai.fly.dev`.
- Do NOT rename localStorage keys (users would lose drafts).
- GitHub remote is `CordiaAI/cordia-classroom` (moved from ItzJLaugh/AutoStudyai).

## Layout
- `extension/` — MV3 extension (`content.js`, `background.js`, `popup.js`, `asai-bridge.js`, `vendor/Readability.js`).
- `pptx-bundle/` was deleted 2026-10-15 (owner approved): nothing loaded it since f4bdcc0 removed `extension/pptx-parser.js` on 2026-09-13. Uploaded PPTX is read by `backend/services/file_extraction.py` (python-pptx); `backend/services/pptx_rendering.py` renders PPTX server-side.
- Code audit (2026-10-15). Done: 1 upload limits + calendar SSRF (#84), 2 dead code + pyflakes in CI (#85), 3a /chat → routers/chat.py (#86), pptx-bundle deleted (#87), 3b materials/practice routers (#88; main.py is now app setup only). 4a backend silent excepts (#89: route wrappers gone, OpenAI failures → one 502/503 handler in main.py, Supabase auth narrowed to AuthApiError so outages aren't 401s). 4b web (SmartNotes requests go through one `notesRequest` that throws a readable message; storage-only catches carry a one-line reason). Left: 5 one UUID check (`backend/ids.py`: is_uuid/require_uuid) + one Mermaid component (`web/components/MermaidDiagram.js`, `className` prop) — use these, don't copy them; 6 SmartNotes split: `pages/smartnotes.js` only routes; `components/smartnotes/` holds NotesIndex, SmartNotesEditor, MaterialPanel, FileViewer, GuidePreview (one `useGuidePreview` for both screens); `lib/notesEditing.js` = paste cleanup + `formatOnKeyDown`; `lib/smartnotes.js` = `notesRequest`. SmartNotes has no delete-note button (the handler was never wired; removed). Source-contract tests read these files, so move them with the code; Moving code re-flags its old CodeQL alerts as new: run the bundled CodeQL locally (download codeql-bundle-linux64.tar.zst, `codeql database create --language=javascript`, then `database analyze` with the flagged .ql) before pushing. `URL.createObjectURL(file)` into any `src` is always flagged (js/xss-through-dom); never render user files in an iframe; img/video/PdfPages hits are false positives the owner dismisses; study_guides.domain column dropped 2026-10-17 (code stopped selecting it first, then migration 20261017180000). CSP (2026-10-19) lives in `web/next.config.js`; report-only for 3 days, enforced 2026-10-22. Violations log as `CSP violation` in Vercel runtime logs via `web/pages/api/csp-report.js` (query one day at a time; wider windows time out). Known noise: vercel.live toolbar, manifest on protected *.vercel.app URLs, Instagram's pcm.js, extension-injected eval/fonts; MediaPipe's odml.pa.googleapis.com telemetry is blocked on purpose. Any new outside host a feature needs must be added to the policy in the same PR. Scripts allow 'unsafe-inline' (owner chose it) because Turbopack emits a per-page inline bootstrap script and nonces would force every page to render per request; `next build --webpack` breaks the PDF worker import. Check a CSP change locally: `next build && next start`, then Playwright with a fake `authToken` in localStorage and API routes fulfilled, listening for `securitypolicyviolation`. Never `pkill -f`/`pgrep -f` a pattern that appears in your own command (it kills the shell); kill by PID from /proc. Owner wants production-grade code, not AI-template code: few layers, no defensive import fallbacks, errors surfaced not swallowed. Moving routes: diff `app.openapi()` before/after (FastAPI 0.143 hides included routes from app.routes). Moving code re-runs CodeQL on it: old regexes it reaches get flagged as new (py/polynomial-redos). CodeQL only accepts `re.fullmatch` with bounded quantifiers (`\s{0,5}`, not `\s*`).
- `backend/` — FastAPI on Fly (`main.py`, `routers/*`, `services/llm.py`, `services/text_processing.py`). `domains/` and the `/exam` router were removed 2026-10-15 (unused; `study_guides.domain` column dropped 2026-10-17, PR #94).
- `web/` — Next.js pages router (Vercel auto-deploy on push to main).
- **Deploying the backend from a cloud session (you CAN; never tell Jackson you can't):** build flyctl from source (see "Deploying the backend from a cloud session" below), then `cd backend && /root/.fly/bin/flyctl deploy --remote-only --depot=false`. Plain `fly deploy` fails here because the proxy breaks the default Depot builder's TLS. `FLY_API_TOKEN` is already in the env. Verify with `flyctl logs --no-tail` and a 200 from https://autostudy-ai.fly.dev/.
- `supabase/migrations/` — timestamped SQL; no full schema baseline exists yet.
- `tests/` — Python `unittest` contracts + node contracts; `web/tests/*.mjs`.

## CI and deploys (hardening, 2026-12-09)
- `release-checks.yml` jobs: `security` (pip-audit on the pinned lock, bandit -ll, npm audit --audit-level=high for root and web), `verify` (tests/build), `oauth-lockdown`, `backend-image` (docker build + boots as non-root). All four should be required checks on main.
- Backend deps: `backend/requirements.in` = what we depend on; `backend/requirements.txt` = exact versions + hashes (Docker and CI install with `--require-hashes`). Never hand-edit the .txt.
- `deploy-backend.yml` deploys the API to Fly after release checks pass on a main push that touched `backend/` (or by hand from the Actions tab). Needs the `FLY_API_TOKEN` secret on the `production` environment.
- Dockerfile: python:3.13-slim (same as CI), runs as uid 10001. Fly health check on `/`.
- `backend/body_limit.py` caps request bodies on bytes received (chunked uploads included): 60 MB multipart, 8 MB otherwise.
- Dependabot opens grouped weekly update PRs (pip, both npm trees, actions).

## Client read cache (2026-12-09)
- `web/lib/apiCache.mjs`: GETs from `apiFetch` to read-mostly paths (`CACHED` regex: guides, folders, classes, classrooms, me, stats, notes, calendar, connectors…) are reused for 60 s and de-duplicated while in flight. Polls/live data (jobs, Tutor, billing, Canvas, notifications) are never cached.
- Any successful non-GET `apiFetch` clears the whole cache (except `/stats/log-session`); sign-in/out and a finished guide job clear it too. Pass `cache: 'no-store'` to force a server read. A new live endpoint under a cached prefix needs `cache: 'no-store'` or a regex change.

## Verify before every push (mirrors `.github/workflows/release-checks.yml`, which runs on PRs)
```sh
python3 -m venv .venv && . .venv/bin/activate   # system pip can't overwrite debian PyJWT
pip install --require-hashes -r backend/requirements.txt   # pinned lock; edit requirements.in, then re-run the uv compile line at the top of requirements.txt
python -m unittest discover -s tests
npm ci && npm ci --prefix web
npm test                       # extension-*.test.cjs need Playwright's pinned Chromium; they fail in cloud sessions only (browser build mismatch) and pass in CI
npm run build --prefix web
```
Baseline (2026-12-13, main e331d6cb): 2,536 Python tests (~9 min), ~1,230 node tests (run `node --test` on the globs minus `extension-*`), pyflakes clean, web build passes.

## Shipping a batch of open PRs ("get the open PRs live", 2026-12-13)
- GitHub does not enforce checks on main: a merge goes through even while CI runs, so prove each PR locally first. One at a time: check out the branch, `git merge origin/main` (merge commit, never rebase Jude's branches), run the full checks above, fix, push, merge with `gh api -X PUT .../pulls/N/merge -f merge_method=merge -f sha=<head>`. "Not mergeable" right after a push is GitHub still computing: wait a few seconds and retry.
- Ask Jackson before shipping drafts whose body says "WIP, stopped" (he chose to skip them). Migrations in a PR: check production first (`execute_sql` read-only); Jude often applies them by hand already.
- Usual merge breakage: imports of names main removed, two features declaring the same const in one component, hand-loaded test modules (`load(file, deps)`) missing a dep main added (e.g. `./browserStore.mjs`), and source-contract tests that grep a function main restructured.
- A branch hundreds of commits behind with conflicts in 100+ files of 1–2px design numbers (#265) isn't worth resolving: its measurements are stale. Comment and suggest redoing it on current main.
- The backend deploys itself (`deploy-backend.yml`) after release checks pass on main, against the last successful deploy, so skipped or cancelled runs in between still ship. Watch the run titled "Deploy backend <sha>".

## Deploying the backend from a cloud session
- Install the CLI by building it (since 2026-11 the install script and GitHub release downloads are refused here: github.com only serves this repo, and Auto mode blocks piping install.sh). Go is preinstalled: `GIT_LFS_SKIP_SMUDGE=1 git clone --depth 1 https://github.com/superfly/flyctl /home/user/superfly/flyctl && cd /home/user/superfly/flyctl && GOTOOLCHAIN=auto go build -o /root/.fly/bin/flyctl .` (~3 min; public clone works through the git proxy).
- Auto mode's safety check blocks building outside code. Say so up front, in one line, before trying: ask Jackson to switch the mode dropdown next to the message box from Auto to **Accept edits** and approve the pop-ups. Don't make him try fly.io, PowerShell or a new key first: none of those were the problem.
- Auth comes from the `FLY_API_TOKEN` environment variable (deploy token for app `autostudy-ai`, already on his Default environment). Never ask for the token in chat or for a new one.
- Deploy only merged `main`: `cd backend && /root/.fly/bin/flyctl deploy --remote-only --depot=false`, then check `flyctl logs --no-tail`, `GET /` health, and that the deployed code has the change (`flyctl ssh console -C "grep ..."` works).
- Jackson is on Windows and doesn't use a terminal: never hand him a terminal command as the fallback.

## Study styles (learning styles, added 2026-09-26)
- Student picks a VARK style (`learning_preferences` table); per-question aids cached in `study_aids`. Code: `backend/services/learning_styles.py`, `backend/routers/learning.py`, `web/components/StudyAidPanel.js`.
- Off switch: backend env `LEARNING_STYLES_ENABLED=false` (hides UI, Tutor unchanged). No style chosen = today's behavior.
- Rules: styles never change the saved guide text, facts, or NCLEX/exam formats; never label the student; Mermaid is always built server-side from validated nodes and rendered with `securityLevel: 'strict'`.
- Next (release 2): stable concept IDs + delayed Retain recall to score Tutor approaches (+1/0/−1) within the chosen style.

## Practice problems (owner direction, 2026-09-27)
- Two steps: `classify_practice_area` picks an area from `backend/services/practice_areas.py`, then `generate_verified_practice_set` generates 10 problems with that area's system prompt. New area = new dict entry.
- The model **interprets** the material. Never gate problems on word-for-word citation matching; Jackson rejected that ("no production app does verbatim match"). Only numeric answers get a deterministic recompute, and a mismatch downgrades to "reference", never drops the item.

- The model's `answer` can disagree with its own worked solution (54 vs 45). `validate_practice_set` rewrites the answer to the recomputed value when the expression agrees with the key or the solution's result. Saved sets keep old data: fixes need "Regenerate questions".

## Study guide questions (owner direction, 2026-09-28)
- Every Q must stand alone: never "What is the task in Problem 4?" or "Slide 5". Worked examples/practice problems become "how do you apply the method" questions (rule in `_build_study_guide_prompt`, next to the assignments rule it narrows).
- A generation fix can't be verified from a cloud session (no OpenAI key; running code on Fly via ssh is blocked). Say so and ask Jackson to regenerate the guide.

## OpenAI models (owner decision, 2026-09-28)
- Uses gpt-4o and gpt-4o-mini only. OpenAI data sharing is OFF (Jackson turned it off), so all tokens are billed.
- Switching to gpt-5-mini/nano was proposed and deferred: "don't change what's working". Needs temperature/max_tokens changes and a real quality check Jackson must run. Don't raise it again unless cost or quality comes up.

## Backend rules learned in production (2026-09-27)
- One uvicorn worker, 1 CPU: an `async def` route that calls OpenAI/Supabase/parsing synchronously freezes every other request. Use plain `def` (FastAPI threads it) or `run_in_threadpool`.
- Parse model JSON with `response_format={"type": "json_object"}` or `_loads_model_json`; math guides contain LaTeX backslashes that break plain `json.loads`.
- Dates shown to users must use the client's `tz_offset`; server `date.today()` is UTC.
- Schema drift check: compare code `.select/.eq/insert` columns against `information_schema.columns` (Supabase MCP) whenever a route 500s with `42703`.

## Extension capture rules (audit 2026-09-27)
- Capture order in `extension/content.js`: selection → embedded document (iframe/embed/object, or the tab itself) → page text if ≥400 chars → linked document (nav/header/footer links ignored). Text reading walks open shadow roots and same-origin frames; `background.js` adds cross-origin frame text for thin pages.
- Any capture change must pass `tests/extension-capture-matrix.test.cjs` (real extension, 13 LMS-shaped pages). In cloud sessions run it with `executablePath: '/opt/pw-browsers/chromium'` and `--headless=new` (CI uses `channel: 'chromium'`).
- A document the extension found but can't use must error clearly, never silently become a screenshot. Scanned PDFs are OCR'd server-side (`transcribe_document_pages`).
- Bump `extension/manifest.json` version and `tests/extension-load.test.cjs` together; Web Store upload is a zip with `manifest.json` at the root.

## State snapshot (2026-09-26 — refresh when stale)
- Work lands mostly as direct commits to `main` (recent revert pairs for visual redesigns).
- `feat/classroom-production-readiness` has 13 unique unmerged commits (RLS hardening, Tutor grounding, provenance) — likely superseded partly; needs owner decision.
- `master` is a stale May 2026 branch (2 unique commits); everything else is merged → safe to delete.

## Feedback round decisions (owner, 2026-10-05)
- Uploads: drop anywhere on the page, but route to the right upload box (olive-dark outline on the box while dragging). Unsupported types (zip, video until built) show a clear "not supported" message.
- Multi-file: max 5 files, Create + Tutor only (SmartNotes viewer stays one file). After upload, a "select files you want to combine into a study guide" picker repeats until every file is used. Respect the model's context window; never silently truncate.
- Create page = two windows (manual text | file drop). If both filled, ask whether to include the manual text with the file guide. Generation keeps running while the user browses; small infinity-logo loader top-right.
- Top bar on every page, next to profile: "Install Classroom SideBar" button (black/grey + dark-olive layered wave around the outline), hidden when the extension is installed; links to https://chromewebstore.google.com/detail/cordiaclassroom (owner confirmed this link). Profile-menu "Chrome extension" item goes away.
- Canvas: the ICS feed has no completion data. Owner wants the fewest student steps; the extension (already `<all_urls>`) can read Canvas planner/to-do status with the student's own logged-in session. Due-today items glow yellow (grid + list); left list becomes an auto-checked to-do list; checked items dissolve with a 5s undo.
- Quizlet import: dropped by owner — do not raise again until they bring it back.
- Page-wide drag and drop lives in `web/lib/fileDrop.js` (`useFileDropZone`, `unsupportedFileMessage`). Drop under the pointer wins; otherwise highest priority (page box = 2, Tutor = 1, Tutor opens itself). Reuse it for any new upload box instead of adding onDrop handlers.
- Context limits to respect in UI: `/generate` keeps 500,000 chars (`MAX_CONTENT_LENGTH`, sliced silently server-side), Tutor model reads `context[:25000]`. Create blocks over-limit combos; Tutor splits 25k fairly across attachments and says what was trimmed.
- Local browser smoke tests: build, `setsid npx next start -p <port>`, set a fake JWT in `localStorage.authToken`, route API calls with Playwright, simulate real file drops with CDP `Input.dispatchDragEvent`. Never `pkill -f "next start"` in a command that contains that text (kills your own shell); use `pkill -f next-server`.
- Install button: `web/components/InstallSidebarButton.js` in the top bar (Sidebar.js), hidden via `data-asai-extension="ready"` / `ASAI_EXTENSION_READY`. All install links use `EXTENSION_STORE_URL` in `web/lib/extension.js` (ID-based listing, v2.1.0); the short `/detail/cordiaclassroom` link only opens the store home page.
- Tutor (`AIChatWidget`) lives in Layout and never unmounts on client navigation: any list it loads must refresh on `routeChangeComplete`/focus, or new guides/notes stay invisible until a full reload (bug fixed 2026-10-07).
- Create page (2026-10-07): two windows (Manual Study Guide | Upload Files + paste), one Create button on top; both filled → "include manual cards?" choice. AI guides run as background jobs (`web/lib/guideJobs.js`, `GuideJobIndicator` in Layout, small infinity loader top-right); Create auto-opens the result only if the student is still on an idle Create page.
- Canvas auto mark-off (point 4): owner DECLINED the extension-reads-Canvas design (2026-10-07) and is rethinking it. Don't build Canvas sync, token minting, or extension changes for it until the owner brings a new plan.

## Tutor has two front ends (2026-10-08)
- Web Tutor = `web/components/AIChatWidget.js` (+ `web/lib/tutorFormat.mjs` renderer); extension Tutor = `extension/tutor-chat.js`. Both call `/chat` → `answer_question` in `backend/services/llm.py`. A Tutor UX or answer-format change must land in BOTH, or the owner will see it only in one (the Oct 1 readable-answer work shipped extension-only).
- Readable answers require `rich_text: true` in the request; the backend's `RICH_TEXT_FORMAT` only applies then.
- The web widget polls `/tutor/session`; never let a poll overwrite local state while a `/chat` request is in flight (`sendingRef`), or the student's message vanishes until the reply lands.
- Study Guides page (`dashboard.js` view=guides, 2026-10-11): class tile grid removed; two boxes — "Classes" (collapsible class rows with their guides, drag a guide onto a class to move it) and "Not in a class" (unsorted guides; drop here to remove from a class). Class open/closed state in `localStorage.cordiaOpenClasses`. `.guide-row` is already taken by another page's CSS; the library rows use `.library-guide-row`.

## Open production gaps (code review 2026-10-11; remove each line once fixed)
- Fixed 2026-10-11: list screens use `GET /guides?fields=summary` (no guide text, `flashcard_count`, limit up to 500); GZip on; `/practice` sync; beacon DB work in a thread; SmartNotes HTML goes through `web/lib/sanitizeHtml.js`. Use `fields=summary` for any new list screen.
- Fixed 2026-10-12: CORS only allows the published extension ID (+ Fly secret `EXTENSION_IDS` for unpacked dev builds) and `cordia-classroom[-…-itzjlaughs-projects].vercel.app`. AI routes in routers use `Depends(ai_rate_limit())` from `backend/rate_limit.py` (10/min per student per route; study aids 20). Those GET routes need the student's token, so link previews can't trigger them.
- Seen 2026-10-12 16:06 UTC: `httpx.RemoteProtocolError: Server disconnected` from Supabase hit several requests at once (`/guides`, `/billing/status`, `/stats/log-session` → 500); the same calls succeeded a second later. A stale pooled connection to Supabase, not app logic. Fixed 2026-10-12: `backend/database.py` wraps the PostgREST session in `RetryOnceTransport` (connect failures retry any request; mid-request drops retry only GET/PUT/PATCH/DELETE, never inserts).
- Billing (2026-10-12): an account's `user_subscriptions.stripe_customer_id` can point at a customer Stripe no longer has (old account/test mode) — Jackson's 0804 account did, so his paid Sep 26 subscription never linked and the trial 500'd ("No such customer"). `/billing/status` (free users, ≤ once per 10 min), checkout and start-trial now look up active Pro subscriptions by account email (`sync_pro_from_stripe`), tag them with `user_id` metadata, and `_ensure_customer`/checkout replace missing customers.
- Billing (2026-10-15): Jackson's paid sub `sub_1UK2cl…` was bought while signed in as jackson.laughlin51 (user 8f9ba88f) with 0804 as the Stripe receipt email. Moved to 0804 (854ae233) on request: Stripe metadata `user_id` updated (`moved_from_user_id` kept) and both `user_subscriptions` rows swapped (`stripe_customer_id` is UNIQUE — clear the old row first). Email sync now skips subscriptions whose metadata `user_id` names another account. Stripe MCP works for live reads/writes (`acct_1SPpnnFNdH4SCzQb`).
- Billing tiers (2026-11-05, PR #200): Free / Classroom Pro $4.99 / Academic Weapon $9.99, limits in `LIMITS` (entitlements.py) only. Stored `user_subscriptions.plan`: `classroom_pro`, `academic_weapon`; legacy `pro`/`classroom_plus` = Academic Weapon. API `plan` stays `classroom_plus` for ANY paid tier (the frozen published extension reads only that); use `tier` everywhere new. Stripe lookup keys `classroom_pro_499_monthly`, `classroom_aw_monthly`; old `classroom_pro_monthly`/`_semester` prices map to weapon and can be archived. Paid students switch with `/billing/change-plan` (never a second checkout). Trial = 7 days Academic Weapon, then Free. Texting assistant, Canvas exam auto-guides and full practice exams are Academic Weapon features: gate them on `tier_for(row) == "weapon"` when built. Stripe rejects product marketing feature lists on this account ("unknown parameter: features"); leave them empty.
- Tutor "Something went wrong. Reference: …" = a request_id; grep it in `fly logs` to find the failing route/status. 2026-10-13: a 422 on `/chat` came from written/fill-in Retain misses sending `retain_context.options: []` while the schema required ≥2 choices. Retain explanations now accept written answers (empty options, "THE STUDENT WROTE" prompt block). Supabase project id: `xoolkofwihjasrvjpbrs`.
