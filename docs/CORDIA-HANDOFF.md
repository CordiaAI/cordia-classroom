# Cordia Classroom — handoff for the new build project

Read this first, every session. It replaces the old director setup. One Claude Code session builds Cordia directly, with one card at a time.

## What Cordia is
A study platform for college students: classes, guides (Outline / Learn / Flashcards / Practice / Quiz), lecture recording, a Tutor chat with its own cursor that walks the app, a Chrome extension, and the Assistant (SMS, separate repo CordiaAssistant). Owner and decision-maker: Jude (CPO).

## Stack and where things live
- **Repo:** `CordiaAI/cordia-classroom`. Deploy checkout: `~/cordia-classroom` (stays on `main`). Use one worktree per task (`~/cordia-<CARD>`).
- **Backend:** FastAPI on Fly, app `autostudy-ai`, 2 machines, Python 3.13 image.
- **Web:** Next.js (`web/`) on Vercel, deployed on every merge to `main`.
- **Database and storage:** Supabase project `xoolkofwihjasrvjpbrs`.
- **Extension:** `extension/` (MV3). Store version 2.1.6; 2.1.7 is built, not published (Jude holds it for the cursor release, 2.2.0).
- **Logs:** Fly → `cordia-log-shipper` → Axiom dataset `cordia-backend-logs` (30 days). Every request logs start and end lines with `duration_ms`, `model_ms`, `server_ms`; errors log a full traceback.
- **Roadmap (the single source of truth for what's done and what's left):** the "Roadmap" tab of the Director runs sheet (Jude has the link; it isn't kept in this public repo), mirrored at the top of `docs/redesign/STATUS.md`. **Update both after every merge.**

## How shipping works (already built, use it)
- Merging to `main` auto-deploys the backend through `.github/workflows/deploy-backend.yml` (D1): it records the live image, deploys, waits for healthy machines, runs `scripts/smoke_tutor.py`, and **rolls back automatically** on any failure, then emails Jude.
- A scheduled smoke test runs every 10 minutes against production (normal turn, crisis turn, long message, class-picked turn).
- Manual deploy: `scripts/deploy.sh`. Manual rollback: `fly deploy -a autostudy-ai --image <previous image>`; the image is printed in each deploy summary.
- **Only Jude merges PRs.** Send him the link with a one-line summary: what changed, whether it deploys the backend, and what to check live.

## Rules that never bend
1. **Crisis safety.** The crisis screen (`is_crisis` plus normalization, then the soft list plus the light check) runs first on every path that takes typed text, before any tool, material read or model call. It never acts, and the reply is the signed-off 988 text. Pasted-text chips get the strict layer only. Uploaded files are never screened. **Any change to crisis code, its wording, or what it screens goes to Jude for sign-off before merge.**
2. **Models at runtime:** Haiku 5.5 for light work, Sonnet 5.5 for builds. Never Opus at runtime.
3. **No word patterns decide actions.** The model decides; the server validates (ownership, tool exists). Keyword lists may only decide cosmetic things, like the grey label.
4. **Writes need one tap.** The Tutor acts directly on opens, quizzes and answers. Rename, move, create, delete, outline edits and new notes end in a one-tap confirm. Recording never starts on its own.
5. **Secrets:** never ask Jude to paste a key or password into a chat. Keys go in at `read -s` prompts, in Fly or GitHub secrets, or in the macOS Keychain.
6. **Database changes:** send Jude the exact SQL to review, then he or Claude-in-chat applies it in the Supabase SQL editor. Every migration also gets a file in `supabase/migrations/`. The schema guard test must pass.
7. **UI:** follow `GLASS.md` and the `liquid-glass` skill. Run the finish gate (charles-unslop → charles-polish → charles-ux-animation) before calling any screen done.
8. **Student data in the browser** is keyed to the account and cleared at sign-out.
9. **Never post the 988 text, crisis cases or student messages anywhere outside the repo's tests.** Real-message evals use redacted text, with a preview Jude approves first.

## How to work (to keep usage low)
- **One card at a time,** small PRs. Plan on Opus at medium effort; build on Sonnet at medium. Use Haiku subagents for mechanical work (test reruns, grep sweeps).
- **Reviews:** one Sonnet review subagent, only for changes to crisis, auth/RLS, deploys or migrations, or anything touching student data. Everything else relies on tests, CI and the smoke test.
- **Tests:** run only the affected test files while building; run the full suite once before the PR.
- **Live evals are Jude's step.** Give him the exact command, with `-u` and `tee` to a file and the key read hidden.
- **Don't poll and don't send "still waiting" messages.** Report when something finishes, fails or needs a decision.
- **Start each session** by reading this file, `docs/redesign/STATUS.md` and the Roadmap tab, then pick the next card.

## Merge rules (added 2026-12-16 after #338)
- **Never mark ready, or ask anyone to merge, a PR whose review failed or hasn't finished, or a stopped/WIP draft.** Every merge message says "review passed" explicitly, plus what to check live.
- **One merger: Jude.** Anyone else coordinates with Jude before merging.
- **`director-review`:** set this status to success only after the review passes. Never set it on a PR whose review failed or is still pending.
- `main` is protected: a pull request is required, and the checks `verify`, `CodeQL` and `director-review` must pass.
- **This repo is public.** Never put links to private docs or sheets, other people's names, keys, account ids or student data in repo files.

## State as of 2026-12-16
_Superseded: H2b #343 and this doc (#341) merged on 2026-12-16, and both H2b and TU4a-fix8 were checked live. The current state is at the top of `docs/redesign/STATUS.md`._

**Live:** the crisis screen (C1, C1b, C2, L1b); the new Tutor (TU2) with class scope (S1); the website cursor (TU4a); the redesign for everyone; H1/H1b; L1 (20k paste); P2; MD1; O1/O2/D1; R1a/R1b/R1e; school matching; `study_guides.updated_at` plus its trigger (applied by Jude). Merged 12-13: V3 #294 (sky follows time of day), F3 #295, V5 #303 (liquid glass), V9 #306, V8d #333 (title retry; Jude still runs the backfill), H3 #334, **TU4a-fix8 #337 (merged from a stopped draft, never browser-checked; verify live)**, and **H2 #338 (merged at the head that FAILED its safety review)**.

**Live safety hole from #338, fixed by H2b (in progress, FIRST PRIORITY, needs Jude's crisis sign-off before merge):** the mid-turn send queue.
  1. A crisis message sent while the queue is full (3 already waiting) skips the crisis screen and gets "three messages are waiting" instead of the 988 reply. Screening must come before any queue check.
  2. A queued message that reaches a chat that filled up in the meantime is silently dropped.
  3. A queued message is discarded if the student has typed something new in the box.
  4. The queue is lost on page reload.
  5. When the crisis screen call fails, the 988 line is missing.

**Still open:**
- **SB1 (draft #335):** every class visible in the sidebar, with class icons. Stopped; conflicts with main.
- **TB1 (draft #336):** "Tutor brain". Stopped; conflicts with main; see TB1-STOPPED.md.
- **#339, Tutor streaming (web):** a draft from someone other than the director. It edits the same send code as H2b, so it rebases after H2b merges.
- **#341:** this handoff doc and GLASS.md.
- **What TB1 is:** the model sees the student's library index and chooses tools; the server only validates; no canned deflections; an auto-scope chip; a principle-based prompt; a real-message replay eval (about $35, $50 cap, with a redacted preview Jude approves first). Design in `docs/redesign/TU3-DESIGN.md`.
- **What TU4a-fix8 is:** the cursor gave up after 3 seconds when a step's element was missing and jumped straight to the end ("Went straight there"). The fix waits on the page's real data, sends any genuine miss to the logs, and adds a test that fails on any skipped step. Hidden sidebar classes (fixed by SB1) are one suspected cause.
- **V8d (#333):** chat-title retry. The backfill of old titles was dropped (2026-12-18) and will not be run.
- **EX1:** extension general questions (folded into H2).
- **The extension cursor:** CORE1 → AC4 → AC5 → TU8 → extension 2.2.0.

**Next in priority order:** H2b → verify the TU4a-fix8 cursor live (fix if broken) → TB1 (rebase; live eval by Jude) → SB1 sidebar (rebase) → GLASS G0–G5 (V5 is merged: audit it against GLASS.md first) → TU1 streaming (#339, after H2b) → G1 Outline "By page" removal → the rest of the Roadmap.

**Decisions waiting on Jude:** publishing extension 2.1.7 (held, not yet as of 2026-12-18) and repo visibility (deferred). Voice mode decisions and the V8d backfill (dropped) are recorded in `docs/redesign/STATUS.md`.
