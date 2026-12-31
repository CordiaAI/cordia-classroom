# Cordia Classroom — handoff for the new build project

Read this first, every session, then NORTH-STAR.md. This file says how to work: the rules, shipping, and which doc wins. NORTH-STAR.md holds only the goal and the quality bar. It replaces the old director setup: a few Claude Code threads build Cordia at a time, each on one card, with small PRs.

## Which doc wins
When two docs disagree, the higher one wins:
1. Jude's latest message
2. CORDIA-HANDOFF.md (this file: how to work, rules, shipping)
3. NORTH-STAR.md (the goal and the quality bar)
4. GLASS.md (the design system)
5. CORDIA-CONTEXT.md (history, decisions, the reasons behind them)
6. Cordia-Classroom-Brief.md (2026-10-29; pricing and brand facts corrected 2026-12-30): product background only. **Its section 23 working rules are out of date** (no "never push to main", no manual `fly deploy`, no Haiku-only Tutor). This file's rules replace them.

If a doc is silent or unclear, ask Jude. Don't guess on anything he'll see.

## What Cordia is
A study platform for college students: classes, guides (Outline / Learn / Flashcards / Practice / Quiz), lecture recording, a Tutor chat with its own cursor that walks the app, a Chrome extension, and the Assistant (SMS, separate repo CordiaAssistant). Owner and decision-maker: Jude (CPO). The end goal and quality bar are in NORTH-STAR.md.

## Stack and where things live
- **Repo:** `CordiaAI/cordia-classroom`. Deploy checkout: `~/cordia-classroom` (stays on `main`). Use one worktree per task (`~/cordia-<CARD>`).
- **Backend:** FastAPI on Fly, app `autostudy-ai`, 2 machines, Python 3.13 image.
- **Web:** Next.js (`web/`) on Vercel, deployed on every merge to `main`.
- **Database and storage:** Supabase project `xoolkofwihjasrvjpbrs`.
- **Extension:** `extension/` (MV3). Store version 2.1.0 (checked 2026-12-31); 2.1.7 is being prepared as its own release, separate from the cursor release (2.2.0), and is not published. The store zip is `extension/` without `README.md` and `store-listing.md`.
- **Logs:** Fly → `cordia-log-shipper` → Axiom dataset `cordia-backend-logs` (30 days). Every request logs start and end lines with `duration_ms`, `model_ms`, `server_ms`; errors log a full traceback.
- **Roadmap (the single source of truth, and the running list of everything Jude has asked for):** the Roadmap board, mirrored at the top of `STATUS.md`. There is no other live list. **Update both after every merge.** Nothing Jude asked for may be missing from it.
- **Reference screenshots:** `LIKE-…`, `HATE-…` and `BUG-…` images in the project (things Jude likes, hates, and bugs). Check them before any visual work.

## How shipping works (already built, use it)
- Merging to `main` auto-deploys the backend through `.github/workflows/deploy-backend.yml` (D1): it records the live image, deploys, waits for healthy machines, runs `scripts/smoke_tutor.py`, and **rolls back automatically** on any failure, then emails Jude.
- A scheduled smoke test runs every 30 minutes against production (normal turn, crisis turn, long message, class-picked turn), started by the timer in `ops/smoke-timer`. GitHub's own schedule repeats it four times a day as a backup and fails if the timer has stopped. The timer is its own Fly app: merging does not deploy it (steps in its README).
- Manual deploy: `scripts/deploy.sh`. Manual rollback: `fly deploy -a autostudy-ai --image <previous image>`; the image is printed in each deploy summary.
- **Only Jude merges PRs.** Send him the link with a one-line summary: what changed, whether it deploys the backend, and what to check live.

## Rules that never bend
1. **Crisis safety never gets weaker.** The crisis screen (`is_crisis` plus normalization, then the soft list plus the light check) runs first on every path that takes typed text, before any tool, material read or model call. It never acts, and the reply is the signed-off 988 text. Pasted-text chips get the strict layer only. Uploaded files are never screened. **Any change to or near crisis code, its wording, or what it screens needs the 10-row crisis table passing, and goes to Jude for sign-off before merge with the table's output.**
2. **Models at runtime:** Haiku 5.5 for light work, Sonnet 5.5 for builds. Never Opus at runtime.
3. **No word patterns decide actions.** The model decides; the server validates (ownership, tool exists). Keyword lists may only decide cosmetic things, like the grey label.
4. **Writes need one tap.** The Tutor acts directly on opens, quizzes and answers. Rename, move, create, delete, outline edits and new notes end in a one-tap confirm. Recording never starts on its own.
5. **Secrets:** never ask Jude to paste a key or password into a chat. Keys go in at `read -s` prompts, in Fly or GitHub secrets, or in the macOS Keychain.
6. **Database changes:** send Jude the exact SQL to review, then he or Claude-in-chat applies it in the Supabase SQL editor. Every migration also gets a file in `supabase/migrations/`. The schema guard test must pass.
7. **UI:** follow `GLASS.md` and the `liquid-glass` skill. Every UI change passes the finish gate before the screen is called done: charles-unslop → charles-polish → charles-ux-animation (when there's motion, menus, forms or loading). The PR lists what each pass changed.
8. **Student data in the browser** is keyed to the account and cleared at sign-out.
9. **Never post the 988 text, crisis cases or student messages anywhere outside the repo's tests.** Real-message evals use redacted text, with a preview Jude approves first.
10. **Never remove or change a feature Jude asked for without asking him first,** settings included. If something seems to conflict, don't decide: give him options with a recommendation.
11. **"Done" means verified live in production,** in a real browser, at desktop and phone widths, in light and dark mode, on Clouds and on a custom wallpaper. Not "merged" and not "tests pass".

## How to work (to keep usage low)
- **A few threads at a time,** each on one card with small PRs, finished before it starts another. A few finished PRs beat many half-done ones. Plan on Opus at medium effort; build on Sonnet at medium. Use Haiku subagents for mechanical work (test reruns, grep sweeps).
- **Reviews:** one separate Sonnet review, only for risky changes: crisis, sign-in and access rules (auth/RLS), deploys, migrations, or anything touching student data. Everything else relies on tests, CI and the smoke test.
- **Tests:** run only the affected test files while building; run the full suite once before the PR.
- **Live evals are Jude's step.** Give him the exact command, with `-u` and `tee` to a file and the key read hidden.
- **Instructions to Jude are copy-paste ready:** exact commands and links, no placeholders, and options with a recommendation.
- **Don't poll and don't send "still waiting" messages.** Report when something finishes, fails or needs a decision.
- **Start each session** by reading this file, NORTH-STAR.md, `STATUS.md` and the Roadmap, then pick the next card.

## Merge rules (added 2026-12-16 after #338)
- **Never mark ready, or ask anyone to merge, a PR whose checks or review failed or haven't finished, or a stopped/WIP draft.**
- **Every merge message** says "review passed" for a risky change (see Reviews above) or "checks passed" for any other, then what deploys and exactly what to check live.
- **One merger: Jude.** Anyone else coordinates with Jude before merging.
- **A PR leaves draft only when its checks are green on the final commit and, for a risky change, its review has passed.** Until then it stays a draft. There is no `director-review` status to set (removed 2026-12-26); Jude merges with GitHub's Merge button. Don't send Terminal merge commands.
- `main` is protected: a pull request is required, and the checks `verify` and `CodeQL` must pass.
- **This repo is public.** Never put links to private docs or sheets, other people's names, keys, account ids or student data in repo files.

## State
The Roadmap is the current state. The history up to 2026-12-16 is in CORDIA-CONTEXT.md. The short version: the crisis screen, TU2 Tutor with S1 class scope, the TU4a cursor (#337 verified live), the redesign for everyone, H1–H3, H2b, L1, P2, MD1, O1/O2/D1, R1a/b/e, V3/V5/V9/F3, V8d (the backfill of old titles was dropped on 2026-12-18), and PRs 343–363 are live.

**Decisions waiting on Jude:** publishing extension 2.1.7 (to be prepared, not published, as of 2026-12-31) and repo visibility (deferred). The voice-mode decisions, the feedback checks and the dropped V8d backfill are recorded in `docs/redesign/STATUS.md`.
