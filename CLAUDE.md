# Cordia Classroom

AI study platform for college students: a Chrome extension captures course material, a FastAPI backend turns it into study guides, and a Next.js app serves them. Real students use it, so treat every change as production.

`docs/CORDIA-HANDOFF.md` says how work ships and which doc wins when docs disagree. For test commands, layout and past owner decisions, use the `classroom-orientation` skill when the task needs them.

## Map
- `extension/` (Manifest V3): captures slides, pages and PDFs from Canvas, Blackboard and Moodle
- `backend/` (FastAPI on Fly): `services/llm.py` generation, `services/text_processing.py` cleaning and chunking, `services/file_extraction.py` and `services/pptx_rendering.py` for PPTX, `main.py` app setup, `routers/` routes
- `web/` (Next.js on Vercel): guide viewer, quizzes, flashcards, Tutor chat
- Supabase (PostgreSQL): schema changes go in `supabase/migrations/`

## Product AI
- With `ANTHROPIC_API_KEY` set: `claude-sonnet-5-5` (effort medium) for guides, questions and vision; `claude-haiku-5-5` (effort low) for the Tutor and small jobs; the web's writing jobs use Sonnet. Model choice lives in `backend/services/models.py` and `web/lib/server/aiProvider.mjs`; calls go through `backend/services/llm_calls.py` and `web/lib/server/aiChat.mjs`.
- The product never calls Opus. Overrides that name Opus are ignored.
- Without that key: Groq when `GROQ_API_KEY` is set, otherwise OpenAI. Lecture transcription stays on Whisper.
- Every AI call writes a `usage_events` row (`llm_calls`, or `aiChat` inside a meter's `run()`). `ai_budget.py` and `aiBudget.mjs` cap each student's month. A new model needs its price in `ai_prices`. The crisis check is exempt and must stay exempt.

## Gotchas
- **Slideshow capture is locked.** Don't change the slideshow code in `extension/content.js` without the owner's explicit permission.
- **Data formats cross three codebases.** Before changing parsing, formatting or a data structure, read both the producer and the consumer (extension → backend → web). A fix should hold for slideshows, webpages, PDFs and PPTX.
- **Fix content quality in `text_processing.py` first.** Strip bad sections there; prompt rules are the backup. Before adding a prompt rule, check that no existing rule already says it.
- **Prompts serve every discipline.** Use neutral wording ("definition, role, contribution, context") that works for nursing, art history, law and computer science alike.
- **Guides stay grounded.** Every question and answer must be supported by the source material: one question per testable concept, no hardcoded counts.

## Shipping
- Work on a branch and open a pull request. Don't push to `main`, merge, or run production deploys; `.claude/settings.json` blocks these.
- Merging to `main` deploys the web app through Vercel, and the backend through `.github/workflows/deploy-backend.yml` once release checks pass. A backend fix isn't live until that workflow succeeds, so don't call it live before then.
- When debugging the backend, start with `cd backend && fly logs`, then trace from capture to processing to generation and fix the earliest point where the problem exists.

## Replies
Lead with the answer. Say when a fix still needs a deploy.
