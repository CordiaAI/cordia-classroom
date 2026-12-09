# Cordia's cursor (TU4a to TU4d)

Extended by ASK-CORDIA.md: the cursor on every page replaces the Tutor drawer, and in Chrome it works on any website (AC4 and AC5 replace TU4c's read-only rule).

From Jude, 2026-12-01. This refines TUTOR.md's TU4: it replaces TU4 items 1 to 4. Items 5 to 8, the tool catalog, still stand.

Whenever the Tutor uses a tool, the student watches Cordia's own cursor click through the real app to get there: across pages, one click at a time, with a caption saying what it's doing. This is a signature moment of the product, so it has to feel like a real hand, look premium and never get in the student's way.

Opus for everything in this file. Each part is its own draft pull request with a preview link and a review, then director-review, then "ready to merge". Website-finish runs on every part, and charles-ux-animation is mandatory here.

## The look

1. **Pointer:** a classic arrow, slightly bigger than the system cursor (24px tall), so nobody mistakes it for their own.
   - It's liquid glass tinted with the student's accent: the fill is `rgba(var(--accent-rgb), …)` over a backdrop blur, with the glass highlight from the glass v2 recipe.
   - It has a 1.5px white outline and a soft shadow, so it reads on light, dark and busy screens in every theme.
   - It follows every accent: the eight swatches, custom accents (`accentMath.mjs`) and Paper & Clay's clay.
   - Under reduced transparency, or where `backdrop-filter` isn't supported, the fill is solid accent with the same outline.
   - New values go in `tokens.css` as cursor tokens; no raw colours anywhere else.
2. **The Cordia pill:** a small liquid-glass pill tinted with the accent, sitting 14px right of and 18px below the pointer's tip, so it looks clean and never covers what it's clicking.
   - At rest it says "Cordia". While working it expands to "Cordia · Making a study guide".
   - The caption is sentence case, 32 characters at most, no emoji: "Opening Record lecture", "Writing your content", "Starting the recording", "Your turn: press Allow".
   - Text is 13px Quicksand in the accent's on-colour, at 4.5:1 contrast or better on its own fill in every theme and accent.
   - It flips to the left or above when it would leave the screen.
   - No layout-animated width: grow it with a transform or clip, and crossfade caption changes over 150ms.
3. **Trail:** a slight trail behind the pointer while it moves, 3 or 4 fading copies along its recent path (opacity about 0.25 down to 0.05), shown only above a minimum speed. No glow. No trail in Fast, Demo-still frames, reduced motion or Instant.
4. **Waiting:** while it waits (a build running, the student's turn), the pointer tilts at most 2 degrees and the pill shows the breathing Cordia mark beside the caption. Nothing else moves.

## The motion

1. **Path:** a slight curve like a real hand, never a straight line, with a fresh gentle arc each move. Duration scales with distance: 350ms for short hops up to 700ms across the screen. Use the DESIGN-SPEC easing, animating transform only, on one compositor layer, at 60fps.
2. **Arrival:**
   - It overshoots the target by 3 to 6px and settles back over 120ms.
   - It hovers 250ms, so the target's own hover state shows (rail popovers appear as they do for a person).
   - Then it clicks.
3. **Click:**
   - **Ripple:** an accent ring spreads from the tip over 300ms.
   - **Press:** the real element gets its own pressed state (the 0.97 press).
   - **Sound:** a soft click plays. It's quiet, under 80ms, under 4 KB or synthesised with Web Audio, and controlled by Settings.
4. **Re-aim:** it re-measures the target at 80% of each move. If the layout shifted (a pane opening, a page loading, a scroll), it corrects course smoothly instead of clicking the wrong spot.
5. **Start and end:** it appears at the chat composer, does the work, then returns to the composer and fades out 1.5 seconds after the last step.
6. **Scrolling:** a target off screen or down a list is smooth-scrolled into view first, with the cursor riding the scroll, then clicked.

## It really clicks through the app

1. **Every click is walked, every time.** There are no shortcuts and no skipping ahead on long paths.
   - **Always the app's real navigation to the real page** (Jude, 2026-12-08). The cursor never clicks or targets the chat's own tool cards or the tool pane. A Tutor reply that names a study tool walks sidebar class → Guides tab → the guide → the tool's tab, or the rail's Quiz (Quiz has no guide tab), and opens the tool's real page; after a build it does the same. With the cursor off or on Instant the reply opens that same real page, so the reply always means the same place. The pane opens only when the student clicks a tool card themselves. After a walk that started in a chat, the student's first Back returns to that chat; on phones the Tutor bubble reopens it with the draft.
   - "Open Learn on my bio guide" from Home goes: sidebar class → Guides tab → the guide's row → Learn.
   - "Record this lecture" goes: rail More tools → Record lecture → Start.
2. **Real events, real UI:** each step dispatches real pointer and click events on the real element, so the app's own handlers, state, saving, limits and focus rules run exactly as they do for a person. Nothing is a simulation drawn over a jump.
3. **Registered targets only:** clickable things carry `data-agent-target` ids, for example `rail.more`, `rail.record`, `sidebar.class:<id>`, `class.tab.guides`, `guide.row:<id>`, `guide.tab.learn`, `composer.input`, `record.start`. The cursor never guesses with CSS selectors or text matching. Every tool in TUTOR.md's TU4 catalog gets its path.
4. **Path resolver:** a client module (`web/lib/agentPaths.mjs`) turns an intent from the Tutor (open Learn on guide X; start recording in class Y) into a click path from wherever the student is right now. It accounts for:
   - the current page;
   - a folded sidebar;
   - a chat page (with or without the pane: the pane is never used);
   - the phone layout;
   - a menu that must open first.

   It's a plain, testable table per tool, never a model call.
5. **Waiting for the next step:** after each click, it waits for the next target to appear and be enabled (up to 3 seconds), across page loads. The cursor is mounted once at the app root, so it survives route changes.
   - **If a target never appears:** the app goes straight to the destination, the caption says "Went straight there", and the miss is logged (target id, page, tool) so the registry can be fixed. It never clicks something else instead.
6. **Typing:** when a step needs text (a guide name, a search, a date), it clicks the field and types each character through the real input events, so React state updates.
   - Up to 60 characters: 25ms a character.
   - Longer text types faster the longer it is: the delay shrinks smoothly toward 4ms, several characters land per frame, and no text takes more than about 2.5 seconds in all.
7. **Waiting on builds:** while something builds, it parks beside the button that started it, with the breathing mark and the caption ("Making a study guide"), until the result opens.
8. **Never the student's turn:** it never clicks these, and they're never registered as clickable targets:
   - the browser's microphone or other permission prompts;
   - the recording consent;
   - a delete confirm;
   - a public share confirm;
   - payment or upgrade;
   - sign out;
   - account deletion.

   It moves there, waits, and the caption says what to press ("Your turn: press Allow").
9. **Multi-step plans** (TU4 item 6) run their steps in order with the same cursor, each step ticked in the chat as it finishes.

## The student stays in charge

1. They keep their own mouse the whole time. Any click, key press or Esc stops the run: nothing after the current step happens, and the chat says where it stopped and what was done.
2. While it runs, a pill at the top of the screen says "Cordia is working · Esc to stop", with a Stop button.
3. Only the tab that sent the message runs the cursor.
4. **Settings › Tutor › "Cordia's cursor"**, a section of its own:
   - **Show the cursor:** on by default. Off is the same as Instant.
   - **Speed:**
     - **Normal** (the default) as specified above.
     - **Fast:** half the durations, an 80ms hover, no overshoot, no trail.
     - **Instant:** no cursor; each target gets the 600ms highlight ring and opens.
   - **Click sound:** on by default.
   - **Captions:** on by default.

   Saved on the account with the other Tutor settings.
5. **Reduced motion:** no glide, no trail and no overshoot. The pointer appears beside each target in turn with a short fade, the ring shows, then it clicks.
6. **Screen readers:** the visual cursor is `aria-hidden`. Each caption is announced once through a polite live region ("Cordia: opening Record lecture"), and focus follows the real clicks and then each tool's own focus rules.
7. **First time:** once per account, ever (Jude, 2026-12-08), the first time the cursor runs, its line shows under that one reply: "That's me. Press Esc anytime to stop me." The flag is kept on the account with the Tutor settings (written the first time it shows, read before showing). If the account can't be written, a device flag keeps it to once per device.

## Phones

The same engine with an accent touch dot instead of the arrow:

- **Dot:** 28px, liquid glass tinted with the accent.
- **Motion:** it slides on the same curve and taps with the ring.
- **No hover:** touch has no hover, so it skips the hover pause.
- **Paths:** these include opening the bottom bar's Tools tab or a sheet when the target lives there.
- **Pill:** the caption pill rides beside the dot and flips at the edges.

## Voice mode

The cursor shows in voice mode exactly as in text chat, captions included.

## Demo mode for recordings

`?cursor=demo` (kept for that tab's session) makes every move 1.6 times slower and smoother, with no overshoot jitter, so screen captures look good. It's for Jude's marketing recordings through the Chrome extension; not linked anywhere in the UI.

## Show me tours

The Learn Cordia "Show me" walkthroughs use Cordia's cursor instead of today's highlights. It moves to each item in turn with the tip as its caption, and only clicks when a tour step says to try it. New students meet the cursor on day one.

## The Chrome extension's cursor (TU4c)

When the extension's Tutor works on the page the student is viewing (reading the page, finding material linked from it, scrolling to the part it's talking about, opening a module or a linked file to read), the same cursor and pill appear on that web page.

1. It's drawn in a content-script overlay inside a shadow root, so the page's styles can't touch it and it can't touch the page's styles.
2. **On web pages it only does things that read:** point, scroll, expand a section, open a link or file to read it.
   - It never submits a form, takes or answers a quiz or exam, posts, uploads, changes a setting or clicks anything that writes.
   - On a page that looks like an assessment (a Canvas quiz, an exam, a submission page), it doesn't click at all; it only points.
3. **The locked area:** the Canvas slideshow capture code is not touched. The overlay is separate code that the capture flow doesn't depend on.
4. **No new permissions:** no new extension permissions. If one turns out to be needed, stop and ask Jude before adding it, since it changes the Chrome Web Store review.
5. **Settings:** the same settings as the web app (shown, speed, sound, captions), read from the account.

## Build order and tests

- **TU4a, the cursor engine on the web.**
  - **Builds:** look, motion, real-click executor, typing, scrolling, waiting, path resolver, registry ids, the Settings section, reduced motion, screen readers and demo mode.
  - **Paths:** for the open_* tools, Record lecture and Plan my week.
  - **Tests:**
    - unit tests for every path from Home, a class page, a guide page, Learn, a folded sidebar, a chat page with the pane open and the phone layout;
    - a Playwright check that runs 10 flows and asserts the real elements were clicked in order and the right page ended open and no pane or chat card was touched;
    - stopping mid-run;
    - a missing target;
    - Instant and Fast;
    - reduced motion;
    - screenshots of the pointer and pill in light and dark with every accent, outline and caption contrast measured;
    - a performance trace showing no dropped frames on a 4-click path.
- **TU4b, the rest of TUTOR.md's tool catalog:** a path for every tool, plus typing, multi-step plans and the never-click list, each with a test.
- **TU4c, the Chrome extension's page cursor:** with Playwright extension tests on a sample LMS page, including an assessment page where it must not click.
- **TU4d, Show me tours:** moved onto the cursor.

Order: TU4a right after T6 merges, then TU4b, TU4d and TU4c. TUTOR.md's order otherwise stands.
