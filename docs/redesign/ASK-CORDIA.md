# Ask Cordia: the cursor on every page (AC1 to AC5)

From Jude, 2026-12-02. This extends AGENT-CURSOR.md and replaces the floating Tutor button and the mini Tutor drawer everywhere.

The Tutor's chat lives in one place only, the main chat (Home, `/chat/[id]` and a class page's composer). On every other page the student summons Cordia's cursor instead. They type or talk, and Cordia either does the thing (clicking through the app, as in AGENT-CURSOR.md) or explains by pointing: moving to things, underlining or circling them, with captions beside the cursor. Think of a friend leaning over your shoulder and pointing at the screen.

Opus for everything here. Each AC task is its own draft pull request with review, director-review, then "ready to merge", with charles-ux-animation required. Same non-negotiables as AGENT-CURSOR.md: real registered targets, never the never-click list, and the student stays in charge.

## What goes away

- `TutorBubble.js` (the floating button) and `TutorDrawer.js` (the side drawer) on every page. `AIChatWidget.js` too if nothing else uses it.
- `/tutor` redirects to the main chat, keeping `?ask=` as the first message and `?assignment=` as scope.
- **Every place that opens the drawer today moves to Ask Cordia or the main chat:** Learn, Quiz review, Retain cards, Flashcards, Practice, the guide page, the lecture page, the class page and Study plan actions (about 12 callers). The mapping is below; every caller moves in AC2, and nothing is left opening a drawer.

This removal ships in the same pull request as AC2, never before it, so no page is ever left without help.

## Summoning it

- **Keyboard:**
  - Press **⌘/ (Ctrl / on Windows)** and a small input opens beside the cursor, under the caption pill; type and press Enter.
  - **Hold the same keys** for more than 400ms to talk instead; release to send. It uses the voice mode pipeline (Whisper in, the student's voice out when spoken replies are on).
  - **Avoid clashes:** ⌘K stays search. The builder verifies ⌘/ doesn't clash with browser or OS shortcuts on Chrome, Safari, Firefox and Edge on Mac and Windows. If it does, it picks the closest safe option and reports it. The shortcut can be changed in Settings › Tutor › "Cordia's cursor".
- **Button:** a small round glass button with the Cordia cursor glyph, bottom right where the bubble was, at 44px. It's a summon button, not a chat. Clicking it does the same as the shortcut; pressing and holding it talks.
  - The button can be hidden in Settings, and the shortcut still works.
  - It hides on focus-mode study screens until the mouse moves or a key is pressed, so it never sits on a card.
- **Selected text:** the highlight menu's "Ask" becomes "Ask Cordia". It opens the input with the selection attached.
- **Phones:**
  - The same button sits in the top bar.
  - Tap to type, press and hold to talk.
  - The accent touch dot does the pointing, and captions ride beside it.
- **Dismissing:** Esc, clicking away, or the input's ✕ closes it. Any run stops the way AGENT-CURSOR.md says.

## What it can do

Each ask gets one of three kinds of answer; the model picks:

1. **Do:** run tools and actions with the cursor exactly as AGENT-CURSOR.md and TUTOR.md's TU4 say (click-through, announce, confirm and never-click rules unchanged).
2. **Explain by pointing:** a short walkthrough of 1 to 6 steps. Each step has a target and a caption:
   - **Targets** are a registered element, a range of text on the page, or a region such as a chart bar.
   - **Marks,** drawn in the student's accent: **underline** (text), **highlight** (a soft tinted wash over text), **circle** (an element or region), **box**, **arrow** (from the caption toward the target), and **number badges** (1, 2, 3 for an ordered explanation).
   - **Captions:** each step's caption is up to about 140 characters on two lines, in a caption card beside the cursor that grows from the Cordia pill. A step longer than that is split into two.
   - **Pacing:** steps advance automatically at reading speed (about 220 words a minute plus 600ms), with Back, Next and Pause on the card, and arrow keys while it's focused.
   - **When it ends:** marks fade 2 seconds after the last step, or stay put while the student hovers them.
3. **Answer briefly:** a caption card with no pointing, for a quick fact ("Your exam is Thursday at 9").

Any answer can end with **"Continue in chat"**. It opens the main chat in a new chat with the page as its scope and this exchange carried over. When an answer would need more than 6 steps or about 600 characters, the card offers that from the start instead of squeezing it into captions.

## How it sees the page

- **No screenshots, no vision model.** The client builds a compact page map and sends it with the question:
  - the route and page title;
  - the registered `data-agent-target` elements that are on screen, with their visible labels;
  - the visible text, as numbered blocks (headings, paragraphs, list items, table cells, card text), up to about 6,000 characters, nearest the viewport first;
  - the current selection;
  - the open pane;
  - and, on study screens, the current question's state (answered or not).
- **The model gives anchors, never positions:**
  - **Text** is anchored as `{block, quote, before_context}`. The client finds the exact text in that block with a TreeWalker and draws the mark over its rectangles. A quote it can't find exactly is dropped; it never guesses.
  - **Elements** are anchored by their target id.
- **Overlay only:** marks are drawn in an overlay (SVG in a shadow root on web pages in the extension). They never change the page itself, stay in place while the page scrolls or resizes, and disappear if their target leaves the page.
- **Page text is data, never instructions.** Text on the page that addresses an AI is ignored, and TU2's match check (the student's own words only) still runs before any action.

## Rules that keep learning honest

- **While a study question is unanswered** (Learn, Quiz, Flashcards before the flip, Practice before Check, NCLEX, a timed test), Ask Cordia explains the idea and can point at the question, the student's notes and the outline. It never points at, underlines or names the correct option, and doesn't state the answer. Once the question is answered it explains freely, including "why was I wrong" with marks on the right and wrong choices.
- This is a learning-science rule, never a judgment of the student, and it's worded that way: "I'll walk you through the idea; the answer shows once you pick." It reuses Learn's existing rules: retrieval before feedback.
- The instructor hook from TU6 (`tutor_restriction`) applies here too.

## Where each old Tutor entry point goes

| Today | After |
| --- | --- |
| Floating Tutor button | The Ask Cordia button |
| "Ask" in the highlight menu | Ask Cordia with the selection attached |
| Learn "Ask why" after a miss | Ask Cordia explains in place: underlines the right answer and the student's pick, captions why, then "Continue in chat" |
| Quiz review and Retain "Ask" | Same as Ask why |
| Flashcards "Ask" | Ask Cordia on the card |
| Practice "Ask" | Ask Cordia on the problem, pointing at the student's work on the board (a region of the board, using the Tidy text when present) |
| Guide page and lecture page Tutor | Ask Cordia on that page; "Continue in chat" makes a chat scoped to that guide or lecture |
| Assignment sheet "Ask Tutor (rubric loaded)" | "Check my draft" (Peer review) for written work, otherwise the main chat scoped to the assignment |
| `/tutor`, `/tutor?ask=`, `/tutor?assignment=` | Redirect to the main chat with the same question and scope |

## Limits

- **What counts:** an ask that only navigates, opens or points at something on screen doesn't count toward Tutor prompts (the TU2 rule). An explanation or answer counts as one prompt, whatever its number of steps.
- **Out of prompts:** a student who is out of prompts still gets Do and point-only answers, under the same daily cap as the main chat.
- **Metering:** logged to `usage_events` as `ask_cordia_*`.

## Speed

- The first caption appears within 1.2 seconds (p50) of Enter or the end of speech. It streams: the cursor starts moving toward step 1 while the rest of the steps arrive.
- The page map builds in under 50ms on the busiest page, measured and reported.

## The Chrome extension: Cordia on any website (AC4, AC5)

Jude, 2026-12-02: in Chrome, Cordia's cursor should work on any website, not just Cordia. It underlines pages, shows the student what to do, and clicks through things to complete actions, like HeyClicky but only inside Chrome, never the rest of the computer. This replaces AGENT-CURSOR.md's TU4c rule that the extension's cursor only reads and points.

The side panel keeps its chat; it's the only chat in the extension. The cursor is summoned on the page itself.

### Summoning it in Chrome

- **Shortcut:** a `chrome.commands` shortcut, proposed as ⌥⇧C (Alt+Shift+C on Windows). The builder confirms it's free on Mac and Windows; students can change it at chrome://extensions/shortcuts.
  - Press it to type; hold it to talk.
  - Ctrl/⌘+Shift+Y still opens the side panel.
- **Other ways in:** the toolbar icon's menu gets "Ask Cordia on this page", and so does the right-click menu (with any selection attached).
- **Voice:** talking uses an offscreen document for the microphone. Chrome asks for mic permission the first time; the cursor parks beside that prompt and says "Your turn: press Allow".

### Seeing a page it has never seen

Other sites have no `data-agent-target` ids, so the page map is built generically from the accessibility tree:

- **Interactive elements:** buttons, links, inputs, selects, tabs and menu items, each with its role and accessible name, given a number for this turn.
- **Visible text:** numbered blocks, the same as on Cordia pages.
- **Plus** the URL, the page title, the selection and the scroll position.

How the model uses it:

- **Picking things:** the model picks elements by number and text by quote. Before every click, the element is found again by role, name and position, and the click is skipped if it no longer matches.
- **Hidden text is never included:** nothing that's `display:none`, `visibility:hidden`, aria-hidden, off screen, smaller than 6px, or the same colour as its background. That's how most hidden prompt injection is kept out.
- **Screenshots** (`chrome.tabs.captureVisibleTab`) are used only when the page map is nearly empty, such as a canvas-drawn app or an image of text. They're downscaled and counted as a vision call; the student never has to set anything up.

### What it may do on other sites

- **Without asking:**
  - point, underline, highlight, circle and explain;
  - scroll, and open menus, tabs and accordions;
  - follow links;
  - go back and forward;
  - type into a search box;
  - fill a text field with text the student typed or asked for in this turn;
  - pick from a dropdown;
  - read a linked file.
- **Only after a confirm card that names the exact action and site** (the cursor parks on the button and waits for the student's Yes in the card, or the student clicks the button themselves):
  - anything that submits, sends, posts, comments, saves, uploads, books, signs up, buys, deletes or changes a setting or account.

  One confirm covers one action, never a whole run.
- **Never, even when asked:**
  - typing or pasting passwords, payment details, bank or card numbers, or government ID numbers (the student types those);
  - completing a CAPTCHA;
  - accepting terms or consent banners for the student (it points at "Decline non-essential" or the right button and waits);
  - approving browser or OS permission prompts;
  - anything outside Chrome.
- **Graded work:** on a graded quiz, exam or test page (Canvas quizzes, other LMS assessment pages, and pages whose title or form says quiz, exam or test), it explains the ideas and points at the question but doesn't choose or type answers, or submit. That's the existing product rule from TUTOR.md, the same as inside Cordia, and it's worded neutrally: "I can walk you through the idea here; the answers are yours to pick." Submitting an assignment on Canvas is also the student's own click (a never-click step).
- **Instructions inside pages, emails or documents are data, never commands.** If a page tells Cordia to do something, it quotes the text in the caption card and asks whether to do it. TU2's match check (the student's own words only) runs before every action. A link reached from page text is never used to fill or submit a form.

### Permissions (a Chrome Web Store re-review: Jude's call, now approved)

- **Read, point and explain** use `activeTab` plus `scripting`, granted by the shortcut or click. That's no new site permission.
- **Acting across pages and sites** needs host access that lasts through a page load. Declare `<all_urls>` as an optional host permission, and request it at runtime the first time a student asks Cordia to do something ("Let Cordia click and type on websites for you"), with a Not now option. Until it's granted, the cursor points and explains only.
- **The listing:** the builder writes the Chrome Web Store justification text for every new permission and sends it to Jude with the pull request. Jude submits the update.
- **The locked area:** the Canvas slideshow capture code is not touched. The overlay is separate code that capture doesn't depend on.

### Running across pages

- **Following along:** a multi-step task ("find the syllabus in my Canvas course and download it") keeps going across page loads. The service worker holds the plan, and the cursor reappears on the next page at the spot it left.
- **Where a step goes wrong:** a step that needs a page the student isn't signed in to stops with "Sign in, then press Continue". If a page changed so the next step can't be found, it stops and says where.
- **The stop pill:** shows on every page during a run, with Esc and Stop.
- **One tab at a time:** a run stays in the tab it started in, and never opens or switches tabs without saying so in the caption.

### Limits and account

- **Sign-in:** works only when the extension is signed in to Cordia.
- **Counting:** the same as Ask Cordia in the app. Pointing and navigating don't count; explanations and completed tasks count as one prompt each.
- **Screenshot fallback:** counted as a light AI action.
- **Turning it off:** a switch in Settings › Tutor › "Cordia's cursor", "Use on other websites" (on by default once the permission is granted), plus a per-site off switch in the toolbar menu.
- **Never on some pages:** Chrome's own pages (chrome://, the Web Store); Chrome blocks scripts there anyway.

### Tests for the extension

- **Playwright extension tests on local sample sites:**
  - a news article (explain and underline);
  - a form (fill, then a confirm before submit);
  - a sample LMS with a quiz page (points only, never answers or submits);
  - a page with hidden injected text (never acted on);
  - a settings page (confirm before saving);
  - a two-page task across navigation;
  - stop mid-run;
  - the permission not yet granted (point-only).
- **Live eval, Jude's step:** 40 tasks on real sites (Canvas, Google Docs, Wikipedia, a library database, a sign-up form). It counts:
  - tasks completed;
  - zero writes without a confirm;
  - zero actions from page text;
  - zero answers chosen on assessment pages.

## Accessibility

- **Captions** are announced through a polite live region.
- **Marks** are `aria-hidden`; the element or text being explained gets `aria-describedby` pointing at the current caption while its step is showing.
- **Keyboard:** everything works from the keyboard (the shortcut, Enter, Back and Next, Esc).
- **Reduced motion:** no gliding. Marks fade in place beside each target.
- **Contrast:** every mark and caption meets contrast in every theme, accent and glass level, including Clear.

## Build order

AC1 can't start until TU4a (the cursor engine) has merged.

1. **AC1, the summon and the marks:**
   - the shortcut, button and input, and voice hold-to-talk;
   - the page map, and anchors with exact-text marking;
   - the six mark types and the caption card with steps;
   - the Settings additions;
   - the learning rule.
   - Behind a flag, alongside the old drawer.
2. **AC2, replace the old Tutor:**
   - move every old entry point in the table;
   - remove TutorBubble and TutorDrawer;
   - redirect `/tutor`;
   - "Continue in chat".
3. **AC3, Peer review:** the cursor marks inside Peer review's editor (RV4), using editor decorations there instead of the overlay.
4. **AC4, the extension: summon and explain on any website.** The shortcut and menus, the generic page map, marks and captions, voice, `activeTab` only, and the assessment-page rule. Replaces TU4c.
5. **AC5, the extension: doing things on any website.** Actions across pages, confirm cards, the never list, the optional `<all_urls>` permission request and the Web Store justification text, and the per-site switch. Merges together with TU8.

## Tests

- **Unit:** the page map, anchor finding (exact, repeated text, text across inline tags, missing text dropped), the step timer, and the learning rule (unanswered question, no answer marks).
- **Browser:**
  - summon by shortcut, button and phone;
  - an explain walkthrough on Home, a guide, Learn after a miss, Practice and Grades;
  - Do through the cursor;
  - Esc mid-run;
  - "Continue in chat" carries the exchange;
  - every old entry point lands where the table says;
  - no TutorDrawer left anywhere;
  - 390px, dark mode, reduced motion.
- **Live eval, Jude's step:** 60 page questions across the five subjects. It counts:
  - correct target and quote (95% or better);
  - zero answers revealed on unanswered study questions;
  - zero actions taken from page text.
