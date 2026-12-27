# Upload, Create page, Canvas and Tutor front-end decisions

These notes are from October 2026, before the redesign. The behavior rules still help, but layouts and file names have moved: check the code, `docs/GLASS.md` and `docs/redesign/STATUS.md` first.

## Feedback round decisions (owner, 2026-10-05)
- Uploads: drop anywhere on the page, but route to the right upload box (olive-dark outline on the box while dragging). Unsupported types (zip, video until built) show a clear "not supported" message.
- Multi-file: max 5 files, Create + Tutor only (SmartNotes viewer stays one file). After upload, a "select files you want to combine into a study guide" picker repeats until every file is used. Respect the model's context window; never silently truncate.
- Create page = two windows (manual text | file drop). If both filled, ask whether to include the manual text with the file guide. Generation keeps running while the user browses; small infinity-logo loader top-right.
- Canvas: the ICS feed has no completion data. Owner wants the fewest student steps. Due-today items glow yellow (grid + list); left list becomes an auto-checked to-do list; checked items dissolve with a 5s undo.
- Quizlet import: dropped by the owner in October, since built (`web/components/QuizletImport.js`).
- Page-wide drag and drop lives in `web/lib/fileDrop.js` (`useFileDropZone`, `unsupportedFileMessage`). Drop under the pointer wins; otherwise highest priority (page box = 2, Tutor = 1, Tutor opens itself). Reuse it for any new upload box instead of adding onDrop handlers.
- Context limits to respect in UI: `/generate` keeps 500,000 chars (`MAX_CONTENT_LENGTH`, sliced silently server-side), Tutor model reads `context[:25000]`. Create blocks over-limit combos; Tutor splits 25k fairly across attachments and says what was trimmed.
- Local browser smoke tests: build, `setsid npx next start -p <port>`, set a fake JWT in `localStorage.authToken`, route API calls with Playwright, simulate real file drops with CDP `Input.dispatchDragEvent`. Never `pkill -f "next start"` in a command that contains that text (kills your own shell); use `pkill -f next-server`.
- Install links: all of them use `EXTENSION_STORE_URL` in `web/lib/extension.js` (ID-based listing); the short `/detail/cordiaclassroom` link only opens the store home page.
- Tutor (`AIChatWidget`) lives in Layout and never unmounts on client navigation: any list it loads must refresh on `routeChangeComplete`/focus, or new guides/notes stay invisible until a full reload (bug fixed 2026-10-07).
- Create page (2026-10-07): two windows (Manual Study Guide | Upload Files + paste), one Create button on top; both filled → "include manual cards?" choice. AI guides run as background jobs (`web/lib/guideJobs.js`, `GuideJobIndicator` in Layout, small infinity loader top-right); Create auto-opens the result only if the student is still on an idle Create page.
- Canvas auto mark-off: the owner DECLINED having the extension read Canvas with the student's login (2026-10-07). Don't build that. Canvas now connects with the student's access token (`backend/routers/canvas.py`).

## Tutor has two front ends (2026-10-08)
- Web Tutor = `web/components/AIChatWidget.js` (+ `web/lib/tutorFormat.mjs` renderer); extension Tutor = `extension/tutor-chat.js`. Both call `/chat` → `answer_question` in `backend/services/llm.py`. A Tutor UX or answer-format change must land in BOTH, or the owner will see it only in one (the Oct 1 readable-answer work shipped extension-only).
- Readable answers require `rich_text: true` in the request; the backend's `RICH_TEXT_FORMAT` only applies then.
- The web widget polls `/tutor/session`; never let a poll overwrite local state while a `/chat` request is in flight (`sendingRef`), or the student's message vanishes until the reply lands.
