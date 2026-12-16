# Cordia Classroom — handoff for the new build project

Read this first, every session. It replaces the old director setup. One Claude Code session builds Cordia directly, with one card at a time.

## What Cordia is
A study platform for college students: classes, guides (Outline / Learn / Flashcards / Practice / Quiz), lecture recording, a Tutor chat with its own cursor that walks the app, a Chrome extension, and the Assistant (SMS, separate repo CordiaAssistant). Owner and decision-maker: Jude (CPO). Founder/CEO: Jackson.

## Stack and where things live
- **Repo:** `CordiaAI/cordia-classroom`. Deploy checkout: `~/cordia-classroom` (stays on `main`). Use one worktree per task (`~/cordia-<CARD>`).
- **Backend:** FastAPI on Fly, app `autostudy-ai`, 2 machines, Python 3.13 image.
- **Web:** Next.js (`web/`) on Vercel, deployed on every merge to `main`.
- **Database and storage:** Supabase project `xoolkofwihjasrvjpbrs`.
- **Extension:** `extension/` (MV3). Store version 2.1.6; 2.1.7 is built, not published (Jude holds it for the cursor release, 2.2.0).
- **Logs:** Fly → `cordia-log-shipper` → Axiom dataset `cordia-backend-logs` (30 days). Every request logs start and end lines with `duration_ms`, `model_ms`, `server_ms`; errors log a full traceback.
- **Roadmap (the single source of truth for what's done and what's left):** the "Roadmap" tab of the Director runs sheet, https://docs.google.com/spreadsheets/d/1AukaeEqyToJeQ2MLgZdMyvN3dC9a1Te1qoWSSdJGh_0, mirrored at the top of `STATUS.md`. **Update both after every merge.**

## How shipping works (already built, use it)
- Merging to `main` auto-deploys the backend through `.github/workflows/deploy-backend.yml` (D1): it records the live image, deploys, waits for healthy machines, runs `scripts/smoke_tutor.py`, and **rolls back automatically** on any failure, then emails Jude.
- A scheduled smoke test runs every 10 minutes against production (normal turn, crisis turn, long message, class-picked turn).
- Manual deploy: `scripts/deploy.sh`. Manual rollback: `fly deploy -a autostudy-ai --image <previous image>`; the image is printed in each deploy summary.
- **Only Jude merges PRs.** Send him the link with a one-line summary: what changed, whether it deploys the backend, and what to check live.
- **Merge links need a passed review.** Never send Jude a merge link for a PR whose review failed or hasn't finished (a re-review after fixes counts only once it passes, on the head being merged). Every merge message says "review passed" explicitly. (Rule added 2026-12-16: #338 was merged at a head that had failed its safety review.)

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
- **Start each session** by reading this file, `STATUS.md` and the Roadmap tab, then pick the next card.

## State as of 2026-12-11 evening
**Live:** the crisis screen (C1, C1b, C2, L1b); the new Tutor (TU2) with class scope (S1); the website cursor (TU4a); the redesign for everyone; H1/H1b; L1 (20k paste); P2; MD1; O1/O2/D1; R1a/R1b/R1e; school matching; `study_guides.updated_at` plus its trigger (applied by Jude).

**In progress under the old director** (finish or pick up from these branches and PRs; each stopped draft has a note saying where it stopped):
- **H2 (draft #338) — FIRST CARD.** It deletes the "Pick a guide in the picker…" deflection, adds a library index for the Tutor, folds in EX1, and changes messages sent mid-turn so they're crisis-screened at once and then queued (never dropped). The backend half passed its safety review: no deflections remain, ownership is enforced, the Music 101 fixture passes, EX1 works, and the crisis path is unchanged. CI and the web build were green. **The safety review FAILED the mid-turn send queue on these, and all five must be fixed, each with a test, then a scoped re-review:**
  1. A crisis message sent while the queue is full (3 already waiting) skips the crisis screen and gets "three messages are waiting" instead of the 988 reply. Screening must come before any queue check.
  2. A queued message that reaches a chat that filled up in the meantime is silently dropped.
  3. A queued message is discarded if the student has typed something new in the box.
  4. The queue is lost on page reload.
  5. When the crisis screen call fails, the 988 line is missing.
- **SB1 (draft #335):** every class visible in the sidebar, with class icons. Stopped mid-way.
- **TB1 (draft #336):** "Tutor brain". Stopped mid-way; see TB1-STOPPED.md.
- **TU4a-fix8 (draft #337):** the cursor must walk every click. Stopped mid-way; see TU4a-fix8-STOPPED.md.
- **Stalled older drafts:** F3 #295 (finish), V5 #303 (revive as GLASS G0), V9 #306 and V3 #294 (Jude decides finish or close).
- **H3 (#334):** the migration files, the schema guard test, the class-picked smoke step.
- **What TB1 is:** the model sees the student's library index and chooses tools; the server only validates; no canned deflections; an auto-scope chip; a principle-based prompt; a real-message replay eval (about $35, $50 cap, with a redacted preview Jude approves first). Design in `docs/redesign/TU3-DESIGN.md`.
- **What TU4a-fix8 is:** the cursor gave up after 3 seconds when a step's element was missing and jumped straight to the end ("Went straight there"). The fix waits on the page's real data, sends any genuine miss to the logs, and adds a test that fails on any skipped step. Hidden sidebar classes (fixed by SB1) are one suspected cause.
- **V8d (#333):** chat-title retry plus backfill (Jude runs the dry run, then the apply; commands in `.director/cards/V8d-backfill.md`).
- **EX1:** extension general questions (folded into H2).
- **The extension cursor:** CORE1 → AC4 → AC5 → TU8 → extension 2.2.0.

**Next in priority order:** H2 → TU4a-fix8 → TB1 (live eval by Jude) → sidebar (all classes visible plus icons) → GLASS G0–G5 (revive V5 #303) → TU1 streaming → G1 Outline "By page" removal → the rest of the Roadmap.

**Decisions waiting on Jude:** whether to finish or close the stalled PRs #306 and #294 (F3 #295: finish). Publishing extension 2.1.7: held.
