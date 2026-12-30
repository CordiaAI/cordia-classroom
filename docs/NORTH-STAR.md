# Cordia Classroom — North Star

Read this with CORDIA-HANDOFF.md at the start of every session. HANDOFF says how to work: the rules, how we ship, which doc wins, and what counts as done. This says only what we're building and how good it has to be.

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

## How we know it's working
- The crisis table passes 10/10, and the scheduled smoke test is green.
- The Tutor eval (TU2/TB1 replay) at 95% or higher, with zero "pick a guide" deflections.
- No feature Jude asked for is missing from the Roadmap or was silently removed.
- Jude's feedback form trends from bugs toward ideas.
- Jude stops having to point out the little things.
