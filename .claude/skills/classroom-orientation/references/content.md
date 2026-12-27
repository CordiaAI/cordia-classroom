# Study styles, practice problems, study guide questions, older OpenAI decision

## Study styles (learning styles, added 2026-09-26)
- Student picks a VARK style (`learning_preferences` table); per-question aids cached in `study_aids`. Code: `backend/services/learning_styles.py`, `backend/routers/learning.py`, `web/components/StudyAidPanel.js`.
- Off switch: backend env `LEARNING_STYLES_ENABLED=false` (hides UI, Tutor unchanged). No style chosen = today's behavior.
- Rules: styles never change the saved guide text, facts, or NCLEX/exam formats; never label the student; Mermaid is always built server-side from validated nodes and rendered with `securityLevel: 'strict'`.
- Next (release 2): stable concept IDs + delayed Retain recall to score Tutor approaches (+1/0/−1) within the chosen style.

## Practice problems (owner direction, 2026-09-27)
- Two steps: `classify_practice_area` picks an area from `backend/services/practice_areas.py`, then `generate_verified_practice_set` generates 10 problems with that area's system prompt. New area = new dict entry.
- The model **interprets** the material. Never gate problems on word-for-word citation matching; the owner rejected that ("no production app does verbatim match"). Only numeric answers get a deterministic recompute, and a mismatch downgrades to "reference", never drops the item.

- The model's `answer` can disagree with its own worked solution (54 vs 45). `validate_practice_set` rewrites the answer to the recomputed value when the expression agrees with the key or the solution's result. Saved sets keep old data: fixes need "Regenerate questions".

## Study guide questions (owner direction, 2026-09-28)
- Every Q must stand alone: never "What is the task in Problem 4?" or "Slide 5". Worked examples/practice problems become "how do you apply the method" questions (rule in `_build_study_guide_prompt`, next to the assignments rule it narrows).
- A generation fix can't be verified from a cloud session (no OpenAI key; running code on Fly via ssh is blocked). Say so and ask the owner to regenerate the guide.

## OpenAI models (owner decision, 2026-09-28)
> Superseded when `ANTHROPIC_API_KEY` is set: `backend/services/models.py` then uses Claude Sonnet and Haiku. This applies to the OpenAI fallback only.
- Uses gpt-4o and gpt-4o-mini only. OpenAI data sharing is OFF (the owner turned it off), so all tokens are billed.
- Switching to gpt-5-mini/nano was proposed and deferred: "don't change what's working". Needs temperature/max_tokens changes and a real quality check the owner must run. Don't raise it again unless cost or quality comes up.
