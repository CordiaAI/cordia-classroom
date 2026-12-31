# Cordia Classroom Chrome Extension

A Chrome side panel that turns the page you are studying into a Cordia Classroom study guide, with Cordia Tutor beside it.

## Install (Developer Mode)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and pick this `extension` folder.

## Open the panel

- Click the Cordia Classroom toolbar icon, or
- Press **Ctrl+Shift+Y** (**Command+Shift+Y** on Mac). You can change it at `chrome://extensions/shortcuts`.
- Or select text on a page, right-click, and choose **Make guide from selection**. The panel opens and starts a guide from that text.

Sign in once at **classroom.cordiaai.io**. The panel picks up that sign-in and shows "Connected as …". Until then it shows a **Connect** link and the buttons stay off.

## Make a study guide

Click **Make guide**. Four steps light up as it works:

1. **Capture** – takes a picture of the visible page (skipped if Chrome can't).
2. **Read** – reads the page or its document.
3. **Focus** – keeps the material worth studying.
4. **Create** – writes the study guide.

The guide shows in the panel and saves to your Library by itself. Click **Open guide** to open it in a new tab. If saving fails, **Save to Classroom** tries again.

### What gets read, in order

1. Text you selected on the page
2. A document embedded in the page (PDF, PowerPoint, Word, Google Docs/Slides/Sheets, text, images)
3. The page's own text
4. A document the page links to (when the page itself has little text)
5. The screenshot, if the page can't be read at all

Documents are downloaded with your browser sign-in and read by the Cordia Classroom server.

## Cordia Tutor

Under the guide button, ask Cordia about the current page. It reads the page first if you haven't made a guide yet, and remembers the conversation.

- **New chat** clears the conversation.
- **Full screen** gives the tutor the whole panel (**Exit full screen** shrinks it back).
- If a chat gets too long, Cordia asks you to start a new one.
- If the page can't be read (a new tab, a `chrome://` page, a page with no text, or a read that fails), your question is still sent, with no page, and Cordia answers it without the page. Reading the page never blocks a message.

## Free plan limits

When you run out of free guides or tutor questions, an upgrade sheet explains the limit and links to the Cordia Classroom paid plans. Close it with **×**.

## Quizzes and exams

Cordia does not read quiz or exam pages. `examGuard.js` checks the page's address and what it embeds before anything is captured (background.js refuses the capture; the panel shows a calm note with a link to the policy). It covers Canvas quizzes and New Quizzes, Blackboard (Original and Ultra), Moodle and Brightspace attempt and review pages, and Respondus, Proctorio and similar proctoring tools. When a page cannot be told apart from an active attempt, it is refused. The server has the same list (`backend/services/exam_guard.py`); both are tested against `tests/fixtures/exam_urls.json`, so change all three together.

## Files

- `manifest.json` – extension settings (Manifest V3), shortcut, permissions
- `popup.html`, `popup.js`, `styles.css` – the side panel (old "popup" names kept on purpose)
- `tutor-chat.js` – Cordia Tutor chat in the panel
- `background.js` – talks to the Cordia Classroom server, downloads documents, adds the right-click item
- `content.js` – finds the selection, document, or page text to read
- `examGuard.js` – the quiz and exam page check (see below)
- `asai-bridge.js` – shares your sign-in from classroom.cordiaai.io

The server address is set in `background.js` (`const API = 'https://autostudy-ai.fly.dev'`).

See the main [README](../README.md) for the rest of the project.

## Versions

- **2.1.7** – A paid student who runs out of guides sees their own limit, not the Free plan's message, and the reset date reads the same in every time zone.
- **2.1.7** also adds the quiz and exam page check (`examGuard.js`). No version bump: 2.1.7 has not been released yet.
- **2.1.7** – A page that can't be read no longer blocks a Tutor message: the question is sent with no page, so the server's crisis screen (the 988 reply) always sees it.
- **2.1.7** also carries (from main, since 2.1.6) the Tutor reply fix in `tutor-chat.js`: a `> ` at the start of a list item or numbered step shows as a note instead of a literal `>`.
