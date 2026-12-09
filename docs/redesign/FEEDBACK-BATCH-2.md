# Feedback batch 2, from Jude on 2026-12-08

Source: Jude's review of `public.feedback` (status `new`) and its screenshots (`Cordia-feedback-photos.zip`; the ones used are copied to `.director/cards/fb2-shots/`). Queued after TU1 and ahead of the small visual tasks (V-series and T11). The rules from batch 1 still apply: lean cards, two builders at most, every heavy run through `heavy.sh`, a draft pull request per row with a review before it is marked ready. When a pull request merges, Jude gets one SQL line marking its ids resolved (the director never runs it):

```sql
update public.feedback set status = 'resolved' where left(id::text, 8) in ('<id>', '<id>');
```

## Pull requests and order

| Order | Card | Task | Model | Feedback ids | Notes |
| --- | --- | --- | --- | --- | --- |
| rides on TU2 | FB2-5 | The Tutor reads the answer to its own question first; multi-turn eval cases; the italics fix lands | Opus | 0d48612b | It is agent-loop behaviour, so it goes into TU2 (#301), not a separate PR. Jude decided TU2's next step on 12-08, so it is in round 9. Jude widened the formatter fix (4d71d4d6) to full markdown rendered safely: italics, lists, code, links. |
| 1 | FB2-1 | Back goes where the student came from (review loop) | Sonnet | f8558b13 | Bug. Web only. Regression test for the loop. |
| 2 | FB2-6 | Feedback screenshots render glass correctly | Sonnet | none (Jude's screenshots 105c51b7, ec88d0ca) | Web only (`FeedbackModal.js`, html-to-image). Goes early because broken screenshots make every later report harder to read. |
| 3 | FB2-2 | Class icons in the sidebar, folded sidebar and class header | Sonnet | 60673488 | Saved in `folders.cover` (jsonb, already there): no migration. Starts after #303 (V5) merges, since both touch the sidebar's class buttons. |
| 4 | FB2-3/4 | Glass circles on every X and arrow, real buttons, no ring on click | Opus (audit), Sonnet (sweep) | 7f5077ca, 6911cb7a, 41408111 | ONE pull request for items 3 and 4: both sweep every component's interactive styles, so two branches would conflict file by file. Starts after #303 merges. Must list every component changed. |
| 5 | FB2-8 | Print quiz: AI short answer and matching when the guide lacks pairs | Sonnet | b24fe320 | See the history note below. |
| 6 | FB2-9 | Practice grading: exact and numeric match before the model | Sonnet | 79ab943f | From F9. Backend: `fly deploy` after merge. Small; may run beside any web-only card. |
| 7 | FB2-10 | Outline editor: Tab indent and dictation | Sonnet | 8d33de8f | From F9. Lowest of the batch. |
| on merge | — | Tinted glass buttons and the glass slider | — | 927bc729 | Already in #303 (V5). Its SQL goes with #303's merge. |

## F9 triage (2026-12-08, against main 5cfbf1bc, read-only)

Code and history only, nothing run. The director checked the key evidence again by hand.

| id | Verdict | Evidence | Outcome |
| --- | --- | --- | --- |
| 79ab943f | still broken | `practice.py:117` → `llm.py:425`: one model call, no match check first | FB2-9 |
| 4d71d4d6 | still broken | `tutorFormat.mjs:20-25` handles only `**bold**` (the same root as the italics fix) | FB2-5 (on TU2); resolve with it |
| 8d33de8f | partly built | Outline editor has bullets and indent buttons but no Tab keys and no dictation | FB2-10 |
| 248ebf12 | not built | AI editing of a guide; the only AI on a guide (Ask) is read-only | Jude 12-08: the Tutor already edits outlines; mark it resolved when TU2 (#301) merges |
| 8a439d80 | needs a live look | `/install-extension` (`UseCasePage`), never restyled | Jude or a live check: if it still looks bad, a small design card |
| 4634db25 | needs a live look | Formats persist; `QuizMode.js:79` drops to multiple choice only when a written answer can't be checked | A live check of switching mid-round, or close as stale |
| 484b0bb5 | probably not ours | Pasted-text path is all first-party; blockable-looking paths are `/api/client-error` and `/stats/beacon` | A live check with an ad blocker, or close as blocker-caused |
| 15de8b23 | obsolete | The dashboard buttons are gone after the redesign | resolve |
| 2fe8c704 | exists | Written answers graded (`llm.py:455`, `quiz.py:830`, Learn's Written format) | resolve |
| f4c8df2f | exists | Drop zones in NewSheet, Composer and the Tutor | resolve |
| 82ab27ba | exists | `LectureRecorder.js`: record, transcribe, summarise | resolve |
| 271a6698 | exists | Up to 5 files at once (`NewSheet.js:25`) | resolve |
| 3cf827e0 | fixed | Canvas submissions auto-mark done (`calendar.py:270,305`); manual check-off; done items struck through | resolve |
| 1160ce62 | fixed for Canvas | Canvas files fetched server-side (`canvas_client.py:513`, since c64a5f1f) | resolve |
| 794b38ff | exists | `QuizletImport.js` (extension or pasted export) | resolve |
| 504b122b | fixed | f93eb724 (#73) "fix Learn it your way button" | resolve |
| cea46902 | fixed | `guides.py:293` PATCH; d2e198e2 | resolve |

## Director's calls (Jude can overrule)

- **Text fields and the ring (item 4).** Buttons, links, cards, tabs and chips get no ring or outline from a mouse or touch click, only from the keyboard (`:focus-visible`). Text fields (composer, inputs) keep a quiet border-colour change while typing so you can see where the text goes, but no ring or glow. If you want even that gone, say so.
- **FB2-8 history.** F4 (#282) tried AI-written short answers and its checker for invented content failed review three times; you chose to ship without them on 2026-11-30. This time the card says: reuse exactly what Quiz already does for short answer and matching (its generator and its checks), counted as one AI quiz, and do not build a new checker. If Quiz's own path turns out to let invented content through, the builder stops and reports instead of building a second checker.
- **FB2-5 lives on TU2.** The fix is in how the agent loop reads the previous turn, which TU2 rewrites; building it on today's `chat.py` would be thrown away. So nothing moves on it until you decide TU2's next step.

## Task text (Jude's words, lightly trimmed)

FB2-1 Review loop [f8558b13, bug]: on a review guide's page, leaving the review returns to that guide's setup (onboarding) questions instead of where the student came from, and the back arrow from there returns to the guide, not the class page. Back must always go to where the student came from, falling back to the class page. Add a test for the loop.

FB2-2 Class icons in the sidebar [60673488]: classes show two-letter initials, and two business classes both show "BU". Give each class an icon, auto-picked from its subject (a small curated set of lucide icons mapped from the course code or name, domain-neutral), changeable in the class's menu, falling back to the letters only if nothing matches. Same in the folded sidebar and the class page header.

FB2-3 Glass circles and real buttons [7f5077ca, 6911cb7a]: every close X and back/forward arrow uses the existing `.c-icon-btn--glass` circle (screenshot 9419f203 is the reference). Everything clickable is a real `<button>` or `<a>` with a proper hit area, without changing existing button styles. List every component changed.

FB2-4 No ring on click [41408111]: no focus ring or outline ever appears from a mouse or touch click anywhere; rings show only for keyboard focus (`:focus-visible`). Audit every `:focus` rule.

FB2-5 The Tutor forgets its own question [0d48612b]: the Tutor asked a quick-check question, Jude answered "Psalm 24", and it treated the answer as a new question, explained it, then asked the same quiz again. When the Tutor's last message asked the student something, the next message is read as the answer first: grade it, say what was right or wrong, then continue. Add multi-turn cases to TU2's eval: answering the Tutor's quiz, "why?", "what about the second one?", "explain that again simpler". Confirm history and session context are sent every turn. The same reply showed *Psalm 24* with raw asterisks (the italics fix already logged on TU2): make sure it lands.

FB2-6 Feedback screenshots render broken: in two screenshots (105c51b7, ec88d0ca) the backdrop came out black with garbled edges. The capture fails on backdrop-filter glass. Fix the capture (a solid fallback for glass and the backdrop while capturing, or a capture method that supports backdrop-filter) and test it on the home and class pages.

FB2-7 Tinted glass buttons and the glass slider [927bc729]: already in #303; mark it resolved when #303 merges.

FB2-8 Print quiz AI short answer and matching [b24fe320]: when the guide lacks ready pairs, AI writes them like Quiz does, counted as one AI quiz.

## Resolve SQL given to Jude (2026-12-08)

Shipped now: batch 1's merged ids, the F9 items found fixed, and the two junk rows. c68fdc60 (moves and deletes that don't take) is HELD: its fix is #295 (F3), still open; its SQL goes with #295's merge. 94d2c434 and ed985ffa shipped in T7 (#296, "class page, with F3's row menus").


## 2026-12-08, later: one director again

The session that wrote this file is stopped; Marlow adopted its cards, sheet rows and this plan unchanged. Jude ran the resolve SQL for the 20 shipped items and is checking 8a439d80, 4634db25 and 484b0bb5 by hand.
