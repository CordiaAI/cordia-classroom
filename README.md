# Cordia Classroom

Cordia Classroom is an AI study app for college students that turns course material (slides, PDFs, lectures and Canvas pages) into study guides, flashcards and practice tests.

**Website:** [classroom.cordiaai.io](https://classroom.cordiaai.io) · **Chrome extension:** [Chrome Web Store](https://chromewebstore.google.com/detail/cordiaclassroom/eddmfjcnfjfbaknmeccjbjdgpeipjbaf) · **Support:** support@cordiaai.io

Cordia Classroom is made by [CordiaAI](https://cordiaai.io).

## What it does

- **Study guides:** an outline, questions and answers, and flashcards, written from the material a student adds.
- **Learn, flashcards and quizzes:** spaced flashcard review, and multiple choice, written, fill in the blank and matching questions.
- **Practice:** practice problems, plus NCLEX-style questions from a nursing student's own material.
- **Cordia Tutor:** answers questions, looks to the student's own material first, and never searches the web.
- **Lectures:** records a lecture and writes it up as outline notes.
- **Canvas:** reads classes, deadlines, grades and course files with an access token (read-only), or deadlines from a Canvas calendar feed.
- **Claude:** a [connector](https://classroom.cordiaai.io/connect/claude) lets Claude search a student's notes and quiz them from their flashcards.

### What students can add

- PDF, PowerPoint (.pptx), Word (.docx), text and Markdown files, and photos of notes
- Pasted text, web page links and recorded lectures
- YouTube videos, with the Chrome extension
- The page open in Chrome, including Canvas, Blackboard, Moodle and D2L Brightspace pages and Google Docs, Slides and Sheets

The extension does not read quiz or exam pages.

## Plans

The Free plan includes 3 study guides a month. Pro is $4.99 a month and Academic Weapon is $9.99 a month. New accounts can try Academic Weapon free for 7 days with no card. Current limits are on the [pricing page](https://classroom.cordiaai.io/pricing).

## How it is built

| Part | What it is | Where |
|---|---|---|
| Web app | Next.js on Vercel | `web/` |
| Backend | FastAPI on Fly.io | `backend/` |
| Chrome extension | Manifest V3 side panel | `extension/` |
| Database, sign-in and files | Supabase | `supabase/` |

Captured material is cleaned first, then written into guides:

1. The extension or an upload supplies the page or file.
2. `backend/services/text_processing.py` removes navigation and other page clutter and splits the text into sections.
3. `backend/services/llm.py` writes the outline, questions and answers from that text.

### AI models

Anthropic's Claude writes study guides, questions and Tutor replies, and reads images. Whisper transcribes lectures. Groq and OpenAI are backups for writing when Claude is not configured. Model choices live in `backend/services/models.py` and `web/lib/server/aiProvider.mjs`.

## More documentation

- [Chrome extension](extension/README.md)
- [How work ships](docs/CORDIA-HANDOFF.md)
- [Claude connector setup](docs/mcp/SETUP.md)

## License

MIT
