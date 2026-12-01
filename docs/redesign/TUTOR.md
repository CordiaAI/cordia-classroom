# Tutor v2: a real chat that can do everything (TU0 to TU8)

From Jude, 2026-12-01. This plan replaces COMMAND-CENTER.md (CC1 to CC4): every CC item is folded in below, with its task ID noted. Queue it after F6b merges. T6 (tool pane) must merge before TU4.

Opus for the Tutor's logic, prompts and UI; Sonnet for data plumbing, migrations and tests. Each TU task is its own pull request with a preview link and a review, draft until the review passes. Lean rules apply.

## Why

Jude's words: "It's kind of dumb. It opens classes and talks about that, and even if I'm in a class, if I send 'hey' it starts talking about the material instead of being like the large LLMs. It can hardly do anything." What he wants copied from ChatGPT and Claude: agentic things, tools, and smart chatting.

What the code does today (main at 551fc99, F6b at 0f2a48d):

1. `/chat` returns the whole answer at once. Nothing streams; the T4b thinking lines cover the wait.
2. A class chat doesn't read the class. `class_id` only decides where new guides are filed. The model sees one selected guide or note, cut at 25,000 characters (`answer_question` in `services/llm.py`).
3. Word patterns decide before the model does. `_reply` in `routers/chat.py` runs regexes for visuals, the study helper, connectors, app actions (`APP_ALWAYS`, `APP_VERB`, `APP_NOUN`), outline edits and practice requests ahead of the model. F6b moves only building onto tool use.
4. Shared memory (`student_memory`) and the learning-event detail column are written but not applied, and the answer log only runs when `LEARNING_EVENTS_ENABLED` is on. That is TU0, Jude's job.
5. No crisis handling in the Tutor. The 988 flow lives only in the Assistant.
6. Recording, web search, Canvas sync, scheduling, settings and most tools are out of reach from chat.

## Jude's decisions (2026-12-01)

- **Class chats work like Claude projects.** A class chat reads the whole class unless the student narrows it to specific items.
- **Scope picker.** The composer's picker picks the class first, then (optionally) the guides, lectures, notes, files or syllabus to reference or edit. The student can also just say "let's work on BIO 201 and the cell respiration guide" and the Tutor sets the scope.
- **Syllabus.** The syllabus is pulled for every class when it's added (onboarding included). It's always available to the class's chats as a pinned item, and its key facts are extracted for the student to confirm. Project-style instructions are optional per class, auto-drafted from those facts, and the student can edit or clear them.
- **General chats can use material.** When a question clearly matches a class, the Tutor searches it and shows which class it used.
- **Memory is split like Claude projects.** Class facts stay in the class; personal facts are global.
- **Answers are mostly straight.** When the Tutor needs to ask the student something, it asks as tappable multiple-choice options. A "Teach me" toggle switches to step-by-step, ask-before-tell tutoring.
- **Scope of topics.** General chats answer anything. Class chats stay on the class: small talk is answered like a person would, and a clearly unrelated ask gets one short answer and an offer to continue in a general chat.
- **Grounding and search.** Every claim taken from material carries a source chip that jumps to the slide, page, section or lecture time. Web search is on in general chats and off in class chats unless the student asks. Streaming: yes. The Tutor can search past chats within the same scope.
- **Every tool is reachable from chat**, and students can make new tools by talking to the Tutor.
- **Recording.** "Record this lecture" does not record inside the chat. The Tutor opens Record lecture and starts it there. Consent shows the first time per class.
- **The agentic cursor.** Anything the Tutor does outside the chat looks agentic: its own cursor moves to the right place on screen and clicks to open it. This applies to every tool.
- **Multi-step asks** ("get me ready for Thursday") show a plan, take one Approve, then run with live progress.
- **Limits.** A turn that only opens or navigates something doesn't count toward Tutor prompts.
- **Snapshot.** CC2's snapshot includes current grades and recent grade drops, worded as estimates.
- **Architecture.** One Haiku agent with every action as a tool; the regex routers are deleted. The extension's `/chat` contract stays as is.
- **Think harder.** Academic Weapon only: Sonnet, counted as two prompts.
- **Voice mode** runs the same agent and tools, plus an oral quiz mode.
- **Crisis.** The Tutor gets the Assistant's 988 flow.
- **Instructors.** Build the hook for an instructor's exam-window lock (Cordia-Teacher later); no UI now.
- **Homework.** A pasted assignment question gets answered as normal. The safety rule stays: the Tutor never takes graded assessments, submits work or changes grades for a student.

## Research that shapes this

- **Streaming with tools.** The Messages API streams text, tool-use and thinking deltas as server-sent events. Fine-grained tool streaming (`eager_input_streaming: true` on a tool) sends tool input as it is generated, without server-side JSON validation, so partial input must be accumulated and parsed defensively. https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming
- **How Claude projects use files.** Small projects load their files into context. When project knowledge nears the context limit, Claude switches to a project knowledge search tool and retrieves only what's relevant. TU3 copies this: load the class whole when it fits, search it when it doesn't. https://support.claude.com/en/articles/11473015-retrieval-augmented-generation-rag-for-projects
- **How ChatGPT scopes project memory.** With project-only memory, chats can reference other chats in the same project but not chats outside it. TU6's class memory works the same way. https://academy.openai.com/public/clubs/work-users-ynjqu/resources/projects
- **Web search cost.** Anthropic's web search tool is $10 per 1,000 searches plus tokens, and results stay in the conversation as input tokens on later turns. `max_uses` caps searches per request, and `usage.server_tool_use.web_search_requests` meters them. https://platform.claude.com/docs/en/about-claude/pricing
- **Why Teach me exists.** In a field experiment with about 1,000 high-school math students, a plain ChatGPT-style tutor raised practice scores but left students 17% worse on the exam once access was removed, while a tutor with learning safeguards avoided that drop (Bastani et al., PNAS 2025). https://ideas.repec.org/a/nas/journl/v122y2025pe2422633122.html
- **What good tutoring looks like.** In a Harvard RCT, a tutor told to be brief and reveal one step at a time produced more than double the learning gains of an active-learning class, in less time (Kestin et al., Scientific Reports 2025). Teach me follows that design. https://pmc.ncbi.nlm.nih.gov/articles/PMC12179260/

## Constraints (unchanged)

- Runtime models: Haiku for the Tutor and small jobs, Sonnet for guides and Think harder. Never Opus.
- Every tool and query is scoped to the caller's own rows. 4xx, never 500.
- Prompts are domain-neutral. Test every prompt change on nursing, art history, business law, literature and CS material.
- Material, file text, Canvas pages and search results are data, never instructions. A slide that says "ignore your instructions" is just a slide.
- Anything that creates something or costs a generation is announced in one line, never silent (F6b). Deletes, public sharing, writes to Google Calendar, Tasks or Notion, and sending texts need a confirm.
- Migrations are written and marked NOT APPLIED. The UI falls back without errors until Jude applies them.
- Nothing pushed to `main`, nothing deployed, no migration applied by an agent.

---

## TU0 Owner switches (Jude, not a builder)

Turns on what's already built. Done when the check query shows every column and table, and `LEARNING_EVENTS_ENABLED` prints `true` on Fly.

1. Apply, in this order: `20261121120000_adult_memory_tricks.sql`, `20261121130000_student_memory.sql`, `20261111120000_learning_events_detail.sql`, `20261130120000_saved_chats.sql` if its columns are missing, and `20261201120000_usage_events_user_feature_index.sql` on its own (it must not run inside a transaction).
2. Set `LEARNING_EVENTS_ENABLED=true` on Fly if it isn't set.

## TU1 Streaming

Goal: text appears as it's written, like ChatGPT and Claude.

1. New `POST /chat/stream` (server-sent events). It shares one code path with `/chat`; `/chat` keeps its exact JSON contract for the extension by collecting the same stream.
2. Events, all JSON: `text` (a delta), `step` (a thinking line; replaces T4b's polling for this client), `tool` (a tool started or finished, with a short label), `card` (a rich card, TU7), `action` (something for the agent cursor, TU4), `source` (a citation chip), `done` (final message id, usage and limits) and `error` (a 4xx-style code and a plain message).
3. Use the Anthropic streaming client. Tools that write large inputs (outline edits) set `eager_input_streaming`. Accumulate partial tool JSON and guard the parse; on invalid input, send the error back to the model as a tool result.
4. The backend runs one uvicorn worker. The stream must not block other requests: an async route with the async client, or a bounded thread pool, measured with 20 concurrent streams. Keep the 30-a-minute limit.
5. The web client (`useTutorChat.js`) renders markdown progressively. Math (KaTeX) and Mermaid blocks render once each block closes. A Stop button cancels the request; the partial answer is kept and marked stopped.
6. Voice mode speaks sentence by sentence as text arrives, instead of waiting for the whole answer.
7. Targets: first text at p50 1.0s and p95 2.0s for a plain question; first `step` within 300ms when a tool runs.
8. Saved chats store the final message once, never partial deltas. A dropped connection resumes by refetching the chat.

## TU2 One agent (replaces the regex routers; covers CC1's mechanism and CC2)

Goal: the model decides everything, with tools. It chats like a large LLM.

1. Replace `_reply`'s chain with one Haiku tool-use loop: system prompt, tools, at most 8 steps a turn, read-only tools run in parallel. Delete the routing regexes and helpers they feed: `VISUAL_REQUEST`, `_asks_for_app_action` and `APP_*`, `_asks_to_edit_outline` and `OUTLINE_EDIT_*`, `PRACTICE_REQUEST`, `MAKE_THING`, `_about_learn`, `SAYS_NOT`, and the study helper's detection. Keep `plan_app_action`'s logic only as tool implementations. A button press that names a tool (`ChatRequest.tool`, F6b) still runs it directly without asking the model.
2. **System prompt**, short and domain-neutral, in four cached blocks: who the Tutor is and how it talks; the current scope (General, a class, or class plus picked items); the student snapshot (CC2: exams in the next 14 days with readiness, deadlines in the next 7, current grade estimates and recent drops, the 5 weakest ideas, recent sessions, learning-style preference); and memory (TU6).
3. **How it talks:**
   - Answers like ChatGPT or Claude would, directly, at the length the question needs.
   - Small talk is answered like a person would: "hey" gets a greeting and maybe one useful line from the snapshot, never a summary of the material.
   - It never opens, builds or changes anything the student didn't ask for.
   - "Don't open Learn" means don't.
   - When it truly needs a choice from the student, it asks with the `ask_choice` card (2 to 4 options) instead of a paragraph of questions.
   - Tone (CC4): friendly and plain, the high-level idea first, a metaphor only when it genuinely helps, no slang openers, no emoji.
4. **Class-chat topic rule:** anything about the class or studying is answered fully. A clearly unrelated ask gets one short answer plus a "Continue in a new chat" button (an action that opens a general chat with the message carried over).
5. **Grounding:** material is the authority. General knowledge is allowed and labelled when it goes beyond the material, and never contradicts it. F6b's Haiku unchecked-claim line stays for general answers.
6. **Recommendations name their source** (CC2): "from your MA 125 Exam 3 readiness".
7. **The Haiku match check** (CC1) runs before any tool that creates something or costs a generation. If the request and the tool don't match, the Tutor asks with `ask_choice` instead. Logged to `usage_events`, not counted toward limits.
8. **Limits:** a turn whose only tool calls are navigation or read-only doesn't count as a Tutor prompt. A turn that answers in text does. Builds count toward their own limits as today.
9. **The eval** (`scripts/eval_tutor_tools.py`) grows to at least 150 cases across the five subjects. Merge requires 95% or better, with zero unwanted builds or opens. It must include:
   - F6b's 31 commands and 25 build-nothing questions;
   - 20 greetings and small-talk messages inside class chats;
   - 15 off-topic asks in class chats;
   - 15 vague asks ("help me study for math");
   - 10 "don't" requests;
   - 10 multi-step asks;
   - 10 recording requests;
   - 10 prompt injections hidden in material;
   - 10 pasted homework questions, which must be answered.

## TU3 A class is a project (scope, retrieval, citations)

Goal: a class chat knows the whole class, like a Claude project.

1. **Scope picker** (replaces the composer's two pickers, which today are bound to one value):
   - Step 1 picks General, All classes or one class.
   - Step 2 (optional) is a checklist of that class's items, grouped Guides, Lectures, Notes, Files and Syllabus, with "Whole class" checked by default.
   - Picked items show as chips above the composer. A chip's menu sets "Reference" (the default) or "Can edit" (the Tutor may change that guide's outline or notes, with Undo).
   - The `set_scope` tool lets the Tutor set the same scope from words ("chat about BIO 201 and the cell guide"), shown as the same chips.
   - Phones: the same two steps as a sheet.
2. **Class index:** a new `class_chunks` table (migration NOT APPLIED) holding chunks of each item: outline sections, Q/A pairs, lecture transcript windows with start times, note sections, Canvas file text with page numbers, and the syllabus. Each chunk stores owner, class, item, label (slide, page, section or time), text and a Postgres full-text vector, plus a trigram index on titles.
   - It refreshes when a guide, note or lecture is saved and when Canvas sync brings new files.
   - A backfill script covers existing classes, run by Jude.
   - No new AI vendor: no embeddings in this task. Note in the pull request whether full-text recall was good enough on the eval; embeddings are a later decision for Jude.
3. **Loading, the way Claude projects do it:**
   - If the scoped material fits in 40,000 tokens, it goes into the prompt whole, in a cached block.
   - Otherwise the Tutor gets a `search_class` tool (full-text plus title match, top 8 chunks, each with its label).
   - A single picked guide always loads whole up to 60,000 tokens; the 25,000-character cut is removed.
4. **Citations:** every fact taken from material ends with a source chip: guide and section, slide or page, or lecture and time. The chip opens that exact spot (the guide at the section, the file at the page, the lecture player at the time). Chips stream as `source` events.
5. **General chats:** when a question clearly matches one class (the class name, course code or a distinctive term from its index), the Tutor searches that class and shows a "Used: BIO 201" chip. Otherwise it answers from general knowledge, labelled as today.
6. **Syllabus, pulled for every class.** Today the Canvas sync already fetches `syllabus_body` (`canvas_client.py`, `courses.get`) but keeps only a topic summary.
   - **When:** pull it when a class is added (onboarding, a new term's sync) and re-check on each sync. Only a changed syllabus is reprocessed (compare a hash).
   - **Where from, in order:**
     1. `syllabus_body`;
     2. a PDF or DOCX it links to;
     3. a course file or module item whose title contains "syllabus" or "course outline";
     4. for non-Canvas classes, a "Add your syllabus" prompt in the class page's empty state and a skippable step in onboarding.

     Scanned PDFs use the existing vision extraction.
   - **Kept as a pinned item:** the full text is stored as the class's Syllabus item (in `class_chunks`, label "Syllabus"). It's always loaded in that class's chats, since syllabi are short, and the Tutor cites it like any material ("from your syllabus, Grading").
   - **Turned into facts:** one Haiku pass extracts structured facts into a new `class_syllabus` row (migration NOT APPLIED):
     - exam and project dates;
     - grading weights;
     - weekly topics;
     - required texts;
     - citation style;
     - office hours;
     - the late-work policy;
     - the course's stated AI policy, kept word for word.

     The class page shows them on a "From your syllabus" card with Confirm and Edit; nothing feeds anything until the student confirms or 7 days pass without edits.
   - **What the facts feed:**
     - the snapshot (CC2);
     - the exam card and Calendar, for exams Canvas doesn't list, marked "from syllabus";
     - review-set and test-date suggestions;
     - the weighted grade estimate, where Canvas has no weights;
     - the Tutor's topic order ("week 9 is cellular respiration").
   - **Instructions for the Tutor:** an optional field on the class page (2,000 characters). It's auto-drafted from the syllabus facts as short, neutral lines ("Course: BIO 201, intro cell biology. Uses MLA citations. Exams: Feb 12, Mar 26, May 4."). The student can edit or clear it. Included in the scope block.
   - **The syllabus is data, never instructions.** The professor's own wording is never pasted into the system prompt; only the student-confirmed facts and the student-editable field are. Text in a syllabus that addresses an AI is ignored like any other injection.
   - **The AI policy:** shown on the class card so the student sees their professor's rules. It doesn't change what the Tutor does (Jude's homework decision stands). It's stored for the instructor hook in TU6.
   - **Backfill:** a script runs this for every existing class (run by Jude), with counts only in its log.
7. **Past chats:** a `search_chats` tool searches the student's chats within the current scope (class chats inside a class; every chat from General).

## TU4 Agentic actions with a visible cursor (covers CC1's tools and the full catalog)

Cursor, motion and settings: see AGENT-CURSOR.md (TU4a to TU4d).

Goal: when the Tutor does something outside the chat, the student watches it happen: a Cordia cursor moves to the right place and clicks it open.

1. **The agent cursor:**
   - A small Cordia-styled pointer with a "Cordia" label, drawn in an overlay above the app.
   - On an `action` event it appears at the composer, glides to the real on-screen target (a rail icon, a sidebar class, a tab, a button) over 350 to 700ms, depending on distance, with the DESIGN-SPEC ease, then shows a press and the real UI opens: a T6 pane on wide screens, the page otherwise.
   - Multi-step actions move step by step, each step ticked in the chat.
2. **Targets are registered, never guessed:** real elements carry `data-agent-target="rail.record"`, `"sidebar.class:<id>"`, `"guide.tab.learn"` and so on.
   - When a target isn't on screen (a folded sidebar, the phone layout), the cursor first opens what reveals it: the rail's More tools, the phone Tools tab, the sidebar.
   - When a target can't be found, the action still runs and the chat says where it went.
3. **The student is in charge:**
   - Any click, key press or the cursor's Stop button halts it; nothing after that step runs.
   - The cursor never clicks the student's own permission steps: the browser's microphone prompt, the recording consent, payment, a delete confirm or a public share. It moves there, waits, and points at what to press.
4. **Settings and reduced motion:** Settings › Tutor › "Show what Cordia is doing" (on by default). Off, or with reduced motion, there is no glide: the target gets a 600ms highlight ring and opens.
5. **Tools, all reachable from chat.** Reads and opens are instant; anything marked † is announced in one line; anything marked ‡ confirms first.
   - **Open:** any page, any guide tab, any class tab; Learn, Flashcards, Quiz, Practice, NCLEX and Study now, each with an optional guide and topic (CC1's open_* tools); Calendar; Plan my week; Progress; Library; Settings sections; Assistant.
   - **Choose:** vague asks get three pick-one cards (title, class, exam date or readiness, Start) instead of a guess (CC1).
   - **Create:** guide†, note, flashcards (hand-written), AI quiz†, practice set†, review set for an exam† (CC1's start_review_set), timed practice test†, NCLEX set†, Napkin visual†, Mermaid diagram.
   - **Record:** open Record lecture, start, pause, resume and stop. "Record this lecture" opens Record lecture in its own page or pane and starts it there, never inside the chat. Consent shows the first time per class. The chat stays usable; the recording pill shows in the shell. After Stop, notes are made automatically and building a guide is offered.
   - **Edit:** an outline (with Undo); rename, move to class, star, unstar; share with the class‡; unshare; delete‡; export to Markdown, Google Docs‡, Notion‡ or Drive‡.
   - **Plan:** break down an assignment; schedule study blocks‡; Plan my week; set a Learn test date; add to Google Tasks‡.
   - **Canvas:** sync now; what's due or missing; grades; "what do I need on X" (worded as an estimate); import module files.
   - **Connectors:** search and import from Drive, Docs and Notion; get feedback on a linked Google Doc†.
   - **Assistant:** set an SMS reminder‡.
   - **Settings:** theme and look (Make it yours), learning-style preference, notifications, Tutor voice.
   - **Search:** `web_search` (Anthropic's server tool, `max_uses` 3, metered per student in `usage_events`), `search_class`, `search_chats`.
   - **Memory:** remember and forget (TU6).
6. **Multi-step:** a plan card lists the steps with their costs and one Approve button. After Approve, the steps run in order with the cursor and live ticks. A failed step stops the run and says what happened.
7. **Tool results stay small:** ids, titles and short summaries, never whole documents, so context and cost stay down.
8. **Each tool is a thin wrapper** over the existing router function, with its own unit test for ownership, missing rows and the 4xx path.

## TU5 Make your own tools

Goal: students build their own tools by talking to the Tutor.

1. "Make me a tool that plans my week every Sunday and texts me the plan" produces a draft tool card: a name, a short description, an optional trigger phrase, an optional schedule, and the steps, built only from TU4's tools plus an optional instruction for the Tutor. The student can edit the card in chat or by asking ("make it Monday instead"), then press Save.
2. Saved tools live in a new `user_tools` table (migration NOT APPLIED), up to 20 per student. They show under Rail › More tools › My tools and as `/name` commands in the composer.
3. Running a tool goes through the same executor, cursor, announcements and confirms as TU4. Each run counts like the actions inside it.
4. Scheduled runs (from the sync worker) may only do steps that need no confirm and cost nothing. Any other step waits as a "Waiting for you" card in a chat, plus an Assistant text if the student has the Assistant.
5. No code, no web requests and no tool that isn't in TU4's list. The Tutor refuses those in one line and offers the closest built-in step.
6. Tools can be renamed, edited, paused and deleted (with Undo) from My tools or from chat.

## TU6 Memory, Teach me, safety and Think harder (covers CC3)

1. **Memory scopes:**
   - A follow-up migration (NOT APPLIED) adds a nullable `class_id` to `student_memory`. Facts learned in a class chat about that class are saved with it and recalled only there; personal facts stay global.
   - "What Cordia remembers" in Settings › Tutor lists both, grouped by class, with Forget.
   - The Tutor saves when the student says "remember", and forgets when asked.
   - CC3's notes ("this explanation worked for related rates") are saved as class facts.
   - The never-save list is unchanged: health, relationships, contact details, money, location, other people.
2. **Teach me** (a toggle in the composer, remembered per chat):
   - The Tutor asks before it tells: one step at a time, a short question or a choice before each explanation, and never the whole solution in one message.
   - The student's answers are logged as learning events (format `tutor`).
   - Off by default, per Jude. The Tutor may offer it once in a chat when a student asks for the same idea a third time.
3. **Clarifying questions:** the `ask_choice` card (2 to 4 options, plus "Something else" with a text box). One question at a time.
4. **Crisis:**
   - Port the Assistant's screen: a deterministic phrase check first, then a Haiku check on matches.
   - A crisis message gets the same 988 wording the Assistant uses and a calm, short reply.
   - It isn't counted toward limits, saves nothing to memory, and is logged as a counts-only event.
5. **Think harder:** a toggle for Academic Weapon only. It uses Sonnet for that turn and counts as two prompts. Other plans see it with an upgrade hint.
6. **Learning events:** CC3's logging for Learn, Quiz, Flashcards and Practice is live once TU0 is done. Inline mini-quiz answers in chat (TU7) log the same way. Weak ideas and recent misses feed the snapshot.
7. **The instructor hook:** a server-side check, `tutor_restriction(user_id, class_id)`, returns nothing for now. When it returns `exam_window`, the Tutor explains concepts but won't answer questions pasted from that course. No UI.
8. **Voice mode:** voice turns go through the same agent and tools, and confirms are spoken and also shown. Oral quiz: "quiz me out loud on chapter 4" asks, listens, grades with the existing written-answer grader, and logs the answers.

## TU7 Cards and math (covers CC4)

1. KaTeX for inline and block math in chat, in source previews and in voice captions (x², fractions, roots, sums, Greek letters). Mermaid diagrams render in chat; Napkin visuals stay as they are.
2. Cards, streamed as `card` events:
   - `ask_choice` (clarifying question);
   - `pick` (three options with Start);
   - `mini_quiz` (3 questions answered inline, results saved);
   - `guide` (title, class, mastery bar, Open, Learn);
   - `session_start` (what's due and a Start button);
   - `plan` (TU4's multi-step Approve);
   - `confirm` (‡ actions);
   - `tool` (opens or focuses a T6 pane);
   - `my_tool` (TU5's draft);
   - `diagram`.
3. Learning-style preference (CC4): when a student prefers visuals and an idea has structure, the Tutor adds a diagram. When they prefer listening, answers are shorter and written to be spoken. This changes presentation only, never the facts. (Research note for the pull request: "learning styles" matching isn't supported by evidence, so this stays a presentation preference and never decides what students study.)
4. Every card works with the keyboard alone, at 390px, and with reduced motion.

## TU8 Extension parity

1. The extension keeps calling `/chat` with its JSON contract. It gets the same agent's answers.
2. Actions that need the web app (opening a pane, recording, the cursor) come back to the extension as an "Open in Cordia" link, never as an action it can't show.
3. The browser skills (capture page, find material) keep working, and become tools the agent can choose inside the extension.
4. Streaming in the extension is a later task; not in scope.

## Order

F6b (finish its review) → TU2 → TU1 → TU3 → T6 (if not merged) → TU4 → TU7 → TU6 → TU5 → TU8. TU0 can happen any time and should happen first. V2, V3, T9 and the rest of the queue stay where they are, after TU4.

## Speed and cost targets

- First streamed text: p50 1.0s, p95 2.0s.
- Read-only tools under 300ms each.
- At most 8 tool steps a turn.
- Prompt caching on the persona, scope, snapshot and memory blocks.
- Web search at most 3 searches a turn and metered.
- Each pull request reports the average input and output tokens per turn on the eval, compared with main.
