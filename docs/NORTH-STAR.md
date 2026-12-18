# Cordia Classroom — North Star

Read this with CORDIA-HANDOFF.md at the start of every session. HANDOFF says how to work. This says what we're building and what "done" means.

## Which doc wins
When two docs disagree, the higher one wins:
1. Jude's latest message
2. CORDIA-HANDOFF.md (how to work, rules, shipping)
3. NORTH-STAR.md (this file: the goal and the quality bar)
4. GLASS.md (the design system)
5. CORDIA-CONTEXT.md (history, decisions, the reasons behind them)
6. Cordia-Classroom-Brief.md: product background only. It's dated 2026-10-29. Its section 23 working rules are **out of date**: no "never push to main", no manual `fly deploy`, and no Haiku-only Tutor. Ignore that section.

If a doc is silent or unclear, ask Jude. Don't guess on anything he'll see.

## The end goal
A college student opens Cordia and it already knows their life: their classes, their material, their deadlines. It feels like the best parts of ChatGPT and Claude, built for school.

- **The Tutor is smart.** It answers like ChatGPT or Claude. It sees the student's whole library and works out which class and guide they mean. It never says "pick a guide" or asks the student to do work it could do itself. When nothing in the library fits, it still answers or quizzes them in chat. It doesn't pull class material into small talk, and it never files a chat into a class the student didn't choose.
- **It shows instead of telling.** The Cordia cursor walks the student through the real app, click by click, on the website and later in the Chrome extension. ⌘/ summons it anywhere. There's no Tutor drawer pinned to every page.
- **It's beautiful and calm.** One liquid-glass system (GLASS.md) on the student's own sky or wallpaper. Every control is glass, color appears only as a sea-glass tint, there are no white borders, glyphs have a subtle lift, and the same role always gets the same shape. Nothing looks AI-generated or templated.
- **It works everywhere a student is:** desktop, phone, and the extension.
- **It's safe.** Every typed message is screened for crisis first, on every path, and that never gets weaker.
- **It's honest.** No made-up facts in guides. Labels like "Based on…" show only when the student's material was really used.

## The quality bar (read twice)
Jude can't list every small thing, and he shouldn't have to. He describes the result. Getting there is our job.

- **Fix the root cause, not the symptom.** If the Tutor deflects, the fix is making it understand, not adding a keyword.
- **Look one step past the ticket.** If a fix leaves an obvious problem right next to it (a cut-off label, a mismatched dropdown, a flash on load, a broken phone layout), the fix isn't finished.
- **Use it like a student before calling it done.** Click through the real flow in a browser at desktop and phone widths, in light and dark mode, on Clouds and on a custom wallpaper.
- **"Done" means verified live in production,** not "the PR merged" and not "the tests passed".
- **Small PRs, finished one at a time,** rather than many half-done ones.

## Standing rules
1. **Never remove or change a feature Jude asked for without asking him first.** That includes settings like "Sky follows the time". If something seems to conflict, ask and offer options. Don't decide.
2. **Crisis safety never gets weaker.** Any change near crisis code needs the 10-row crisis table passing, and its output goes to Jude before merge.
3. **Every UI change passes the finish gate:** charles-unslop → charles-polish → charles-ux-animation (when there's motion, menus, forms or loading). The PR lists what each pass changed.
4. **Every merge message** says "review passed", what deploys, and exactly what Jude should check live.
5. **Every merge updates the Roadmap.** The Roadmap is the running list of everything Jude has asked for, and nothing he asked for may be missing from it.
6. **Copy-paste-ready instructions to Jude:** exact commands and links, no placeholders, options with a recommendation.
7. **Reference screenshots** (things Jude likes, hates, and bugs) are in the project as `LIKE-…`, `HATE-…` and `BUG-…` images. Check them before any visual work.

## How we know it's working
- The crisis table passes 10/10, and the scheduled smoke test is green.
- The Tutor eval (TU2/TB1 replay) at 95% or higher, with zero "pick a guide" deflections.
- No feature Jude asked for is missing from the Roadmap or was silently removed.
- Jude's feedback form trends from bugs toward ideas.
- Jude stops having to point out the little things.
