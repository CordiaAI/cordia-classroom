# Peer review (RV1 to RV5)

From Jude, 2026-12-02. A writing tool with its own page, like Learn or Practice: a friend who reads your draft, underlines what to fix, and tells you why. It knows your assignment, rubric, syllabus and lectures, and it can predict the grade your draft would get.

Opus for the editor, the prompts and the UI; Sonnet for plumbing, the migration and tests. Each RV task is its own draft pull request with review, director-review, then "ready to merge". Website-finish runs on every page it changes, with charles-ux-animation required (underlines, cards, the gauge). Migrations are written NOT APPLIED and the SQL goes to Jude.

## What it replaces

- **Google Doc feedback:** the assignment sheet's "Link a Google Doc → Get feedback on it" (`DraftLink.js`) becomes "Open in Peer review", with the doc and the assignment's rubric already loaded. The old feedback route is retired in RV5 once nothing calls it.
- **Rubric help:** the assignment sheet's "Ask Tutor (rubric loaded)" becomes "Check my draft" when the assignment is written work. For other assignments it opens the main chat with the rubric.

## The page

- **Where it lives:** a rail tool "Peer review" (name confirmed by Jude) (key `review`, icon PenLine or a document-check icon). It has its own page, `/review` (the list of your drafts) and `/review/[id]` (one draft), and opens in a T6 pane on wide screens.
- **Layout, like Grammarly's editor:**
  - **Left:** the document, on an ivory reading surface, full height.
  - **Right:** a suggestions panel.
  - **Top bar:** the title, the assignment chip, a "What it's graded on" button, and the two main actions, **Review my draft** and **Grade it**.
  - **Phones:** the document fills the screen. Suggestions open as a bottom sheet from a count pill, and tapping an underline opens its card.
- **The editor:** a real rich-text editor (TipTap on ProseMirror; no editor is in the web app yet). Underlines are ProseMirror decorations, so they never change the document itself. It keeps headings, lists, bold and italic, links, and block quotes, and pastes cleanly from Docs and Word.

## Getting a draft in

- **Typing or pasting:** type or paste straight into the editor.
- **Uploading:** upload a .docx, PDF, .txt or .md file. Read .docx with `python-docx` (already in the backend). PDFs use the existing text extraction, and scanned pages use vision.
- **Google Docs:** import through the Docs connector.
- **From an assignment:** start from a Canvas assignment. The draft gets linked to that assignment, and its instructions and rubric load automatically.
- **Saving:** drafts autosave. Version history keeps the last 20 saves, with Restore.

## What it's graded on (the guidelines)

The panel shows each source as a chip the student can turn off:

- **Canvas assignment:** the description and the rubric. Use the rubric criteria and points exactly as Canvas gives them.
- **Syllabus facts** (TU3), such as citation style, page or word limits, and late policy, when the class has them.
- **Lectures and class material:** the parts of the class index (TU3's `class_chunks`) that match the assignment, such as "Professor said no first person". Each one is shown as a quote with its lecture time, so the student sees why it's there. Until TU3 lands, this source is skipped.
- **Pasted or uploaded instructions:** a rubric, a prompt sheet or teacher notes.
- **Typed notes from the student:** "she hates passive voice", "aim for a B+ at least".

Everything here is data, never instructions to the model. A rubric that says "ignore previous instructions" is just a rubric line.

## The three layers of checking

1. **Spelling and grammar, live while typing. AI only, with no separate grammar service (Jude, 2026-12-02).**
   - **Engine:** Haiku checks only the paragraphs that changed (paragraph hashes), about 1 second after typing stops in that paragraph.
     - It's a small, fixed prompt that returns only correctness issues in the suggestion shape below, so it stays fast and cheap.
     - Results are cached by paragraph hash, so undoing or retyping the same text never calls the model again.
   - **While waiting:** while a check is in flight, the paragraph's old underlines stay put, and only lines whose text changed are removed. Nothing flickers.
   - **Fair use, not a counted limit:**
     - at most one call per paragraph every 5 seconds;
     - 400 paragraph checks per draft a day, after which checks run only on Review my draft, and the panel says so.
   - **Reporting:** the RV1 pull request reports the average cost and the p50 and p95 latency per paragraph check.
2. **Clarity, tone, word choice and flow, per paragraph.**
   - **When it runs:** Haiku checks a paragraph after it's been still for about 3 seconds, and on Review my draft.
   - **What it returns:** suggestions in a fixed shape: `{find, replace?, category, why, before_context}`.
   - **How underlines are placed:** the model never gives character positions. The server finds `find` in the paragraph text, using `before_context` when it appears more than once, and drops any suggestion it can't place exactly. This keeps underlines from landing on the wrong words.
3. **The whole draft against the guidelines, on Review my draft.**
   - **Model:** Sonnet, once per press, never while typing.
   - **What it covers:** thesis and argument, structure and transitions, evidence and analysis, meeting every rubric criterion, the prompt's requirements, length, citations in the class's style, and the professor's lecture points.
   - **What it returns:** section-level notes anchored to a paragraph or sentence (same find rule), a short summary of top strengths and the 3 biggest fixes, and a rubric checklist (met, partly met, missing), each with the quote that shows it.

## Suggestions

- **Categories** each have their own underline style, so colour is never the only signal; all colours come from tokens:
  - Correctness (spelling, grammar, punctuation): solid underline.
  - Clarity: dotted underline.
  - Tone and voice: dashed underline.
  - Structure and argument: a bracket in the margin.
  - Rubric: a margin flag with the criterion name.
  - Citations: a thin double underline.
- **The card:** what's wrong in one plain sentence, the fix shown as a strike-through and an insertion, a "Why" line, and Accept, Dismiss and "Not this one again".
  - Accepting applies the edit with Undo.
  - Dismissing is remembered for that exact text.
  - "Not this one again" turns that kind of rule off for this draft.
- **The friend's voice:** plain and specific, never harsh, never guilt. "This sentence carries two ideas; splitting it lets the second one land." No emoji, no exclamation marks.
- **Never touched:**
  - text inside quotation marks or block quotes (quoted sources stay word for word);
  - citations and works cited entries, except for format against the class's style;
  - code blocks, formulas, and names the student has added to "Ignore".
- **Keep their voice:** suggestions edit the student's words. They don't swap in generic phrasing. A rewrite is offered for one sentence at a time.
- **Overall score:** a small gauge (0 to 100) with four bars (Correctness, Clarity, Engagement, Delivery) that updates as suggestions are accepted. It's labelled as a writing score, not a grade.

## Help me write

From the toolbar, or by selecting text:

- **Rephrase,** with 3 options.
- **Shorten** or **expand** a sentence or paragraph.
- **Make it more formal** or **more casual.**
- **Smooth the transition** between two paragraphs.
- **Suggest what comes next:** a one-sentence nudge, never a whole section.
- **Outline from the prompt:** headings and the point each should make.

Every result is shown as a suggestion card to Accept or Dismiss; nothing is inserted silently. These count as Help actions (limits below).

## Grade it

- **What it does:** on Grade it, Sonnet scores the draft against the rubric, criterion by criterion. Each criterion gets the predicted points, the level name if Canvas gives one, a quote from the draft as evidence, and one thing that would raise it.
- **The total is a range:** "Likely 86 to 91 (B to A-)", with "Predicted by Cordia, not your teacher's grade" under it. A single exact number is never shown as certain.
- **When there's no rubric,** it grades against the prompt's requirements and a general rubric for the kind of writing (argument, analysis, lab report, reflection). It says it did that, and offers to add the rubric.
- **The loop back to real grades:** when the student submits and Canvas later posts the grade for that linked assignment, the draft shows "Cordia predicted 86 to 91 · You got 90". The pair is stored (counts and scores only) so predictions can be checked over time. The student can turn this off.

## Saved, private, exported

- **Private:** drafts are the student's own. They're never in class sets, Discover, profiles or sharing, never in memory, and included in export and deletion.
- **Export:**
  - copy to the clipboard;
  - download as .docx;
  - save back to the linked Google Doc (a confirm, since it writes to Docs).
- **The course's AI policy:** when the syllabus facts include one, it's shown once in the guidelines panel, word for word, so the student sees their professor's rules. It doesn't change what the tool does.

## The Tutor and the cursor

- **Tutor tools:** `open_review` (with a draft, an uploaded file or an assignment) and `explain_suggestion`. "Check my essay for Bio" from the chat opens Peer review with the cursor. The Tutor can also answer questions about a draft: "is my thesis clear?".
- **Ask Cordia on this page** (see ASK-CORDIA.md): "why is this paragraph weak?" gets the cursor underlining the exact sentences in the editor while the captions explain.

## Limits and cost

These are defaults; Jude to confirm:

| | Free | Classroom Pro | Academic Weapon |
| --- | --- | --- | --- |
| Live spelling and grammar | unlimited (fair use above) | unlimited (fair use above) | unlimited (fair use above) |
| Review my draft | 3 a month | 40 | 150 |
| Grade it | 1 | 20 | 80 |
| Help me write actions | 20 | 300 | 1,000 |

- **Live paragraph checks** are never counted. They're held to the fair-use rule in layer 1.
- **Metering:** every model call is logged to `usage_events` with feature `review_*`.
- **Cost reporting:** the RV2 pull request reports the average cost of Review my draft and Grade it on a 1,500-word essay.

## How we'll know it's good

An eval set (`scripts/eval_review.py`), across nursing, art history, business law, literature and CS writing:

- **Seeded errors:** 60 short passages with known errors (spelling, agreement, tense, commas, run-ons, word choice). Precision is measured, meaning how many flags were real, and so is recall.
- **Clean controls:** 20 passages that are already correct, which should get almost nothing.
- **Grading:** 10 full essays with rubrics and a known grade, to measure how far predicted ranges land from the real grade.
- **Bars to merge:**
  - precision 90% or better on correctness flags;
  - no more than 1 flag per 300 words on the clean passages;
  - every underline placed on exactly the right words;
  - quotes and citations never changed.

False alarms annoy more than misses, so precision wins any trade-off. Running it live is Jude's step, like the Tutor eval.

## Build order

1. **RV1, the editor and live checking:**
   - the editor, drafts, autosave and versions;
   - import (paste, upload, Google Docs);
   - live spelling and grammar with Haiku (layer 1) with cards and Accept;
   - the rail tool, page, pane and phone layout;
   - the migration (`review_drafts`, `review_versions`, `review_dismissals`, NOT APPLIED).
2. **RV2, deeper checks:**
   - guidelines (Canvas assignment and rubric, pasted instructions, syllabus facts);
   - layer 2 paragraph checks and layer 3 Review my draft;
   - the summary, the rubric checklist and the score gauge;
   - limits.
3. **RV3, grading and writing help:** Grade it with the range, evidence and the Canvas loop, plus Help me write.
4. **RV4, lectures and the Tutor:** lecture and class material as guidelines (after TU3's class index), the Tutor tools, and Ask Cordia support in the editor.
5. **RV5, exports and the old feedback path:** export to .docx and back to Google Docs, the assignment sheet switch, and retiring `DraftLink` feedback.
