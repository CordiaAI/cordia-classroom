"""F6 review follow-up (F6b): every probe sentence from the independent review, kept as a test.

- Intent: an ordinary question that happens to contain "test", "final" or "quiz" never becomes a study
  plan; real "I have a test" requests in every discipline still do.
- Learn: whether a message asks for a Learn set is the Tutor model's call (its build_guide tool, mocked here; the
  Tutor tools redesign, tests/test_tutor_tools.py). The reviewer's questions about Learn reach the model, never the
  planner or the outline editor, and build nothing when the model answers them.
- The extension side panel (no session_id) gets a normal text answer for every probe here.
- Openers: slang and filler openers are stripped only when punctuation follows them.
- Dates: "chapters 3/4", "sections 1/2" and "what should I do today?" are not test dates.
- A check-in posted while a Tutor turn is running is kept when the turn completes.
(Grounding by word patterns is gone: a light model call checks a general answer's claims, tests/test_tutor_claims_check.py.)
"""
import sys
from datetime import date
from pathlib import Path
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402
from routers import chat  # noqa: E402
from services import study_helper, tutor_sessions  # noqa: E402
from services.llm import ToolRequest  # noqa: E402
from services.tutor_voice import plain_opening  # noqa: E402
from fake_supabase import FakeDB  # noqa: E402
from press_helpers import with_material_hash  # noqa: E402

AUTH = {"Authorization": "Bearer test"}
ME = "student-1"
GUIDE = "11111111-1111-4111-8111-111111111111"
NOTE = "33333333-3333-4333-8333-333333333333"
NOTES_ONLY = "55555555-5555-4555-8555-555555555555"  # a guide with notes and no questions yet
WEDNESDAY = date(2026, 11, 18)

# ---- Intent ----

# The reviewer's 25 ordinary questions (finding 1): none of them is a request for a study plan.
ORDINARY = {
    "nursing": [
        "Is the Allen test on radial artery done before an ABG? I'm reviewing it",
        "Help me review the Allen test steps",
        "What's the Romberg test and how do I prepare the patient for it?",
        "I'm reviewing the final stage of labor, what happens?",
        "Review the rationale for the last NCLEX practice quiz answer",
        "I have a test tube question: why does the precipitate form?",
    ],
    "art history": [
        "Studying Monet's later work, why did his final paintings get so blurry?",
        "Can you review this practice test question with me?",
        "I'm ready for the next quiz question",
    ],
    "business law": [
        "Help me review the Howey test for securities",
        "Can you help me prepare for the bar exam essay on the Howey test?",
        "What's the business judgment rule? I have the final case brief due",
        "I got the quiz back, why was question 2 wrong?",
    ],
    "literature": [
        "Help me revise the final paragraph of my essay on Gatsby",
        "Review the final scene of Hamlet with me",
        "What happens in the final act of Macbeth? I'm preparing a presentation",
        "Explain the final cause in Aristotle; I'm reviewing for class",
    ],
    "computer science": [
        "I'm studying how to write unit tests in Python",
        "Review my unit tests for this function",
        "How do I prepare a test case for binary search?",
        "I'm reviewing the t-test vs z-test, what's the difference?",
        "Can you review my answer to quiz question 3?",
        "We got a final answer of 42, is that right?",
    ],
    "general": [
        "what will be on the test about mitosis?",
        "I have a question about the final exam format",
    ],
}

# Real study requests: the reviewer's six (L11 included) and more in each discipline.
STUDYING = {
    "nursing": ["I need to study for my pharmacology exam on Friday", "I have an exam on Friday",
                "help me get ready for my NCLEX practice test", "my med-surg final is next week", "I need to study for my bio test"],
    "art history": ["my art history final is next week, help", "help me prep for the art history midterm tomorrow",
                    "I've got an art history quiz Thursday"],
    "business law": ["test tomorrow on contracts, what should I do", "I have a business law final in 5 days",
                     "studying for my contracts exam, where do I start?"],
    "literature": ["I've got a literature quiz Dec 3, can you help me get ready?", "help me prep for the midterm",
                   "I need to study for my English test"],
    "computer science": ["I've got a quiz Thursday in CS 101", "studying for my algorithms test next week",
                         "exam tomorrow in data structures, help"],
}

# "Learn" as an ordinary verb (finding 2), and Learn asked for by name: the extension's normal answer for each.
LEARN_ORDINARY = [
    "Make me a list of things to learn for the quiz",
    "Help me make sense of what I need to learn for the final",
    "Make a learning plan for chapter 3",
    "What did we learn for today? make it short",
    "Can you open the learn page?",
    "start learning for the exam",
    "I want to start to learn for my exam",
    "Make a flashcard set so I can learn for the test",
    "Create a summary of what to learn for Friday",
    "Generate examples of how to learn for a test efficiently",
]
LEARN_REQUESTS = ["Make a Learn for it", "make a learn for it", "set up Learn for my exam", "can you build a learn set",
                  "open Learn for biology", "ok make a Learn for it", "start a Learn round", "Learn for this, please"]


class IntentTests(unittest.TestCase):
    def test_ordinary_questions_in_every_discipline_are_not_study_plans(self):
        hits = [question for questions in ORDINARY.values() for question in questions if study_helper.asks_to_study_for_test(question)]
        self.assertEqual(sum(len(questions) for questions in ORDINARY.values()), 25)
        self.assertEqual(hits, [])

    def test_real_study_requests_in_every_discipline_are_recognised(self):
        for discipline, questions in STUDYING.items():
            for question in questions:
                with self.subTest(discipline=discipline, question=question):
                    self.assertTrue(study_helper.asks_to_study_for_test(question))

    def test_a_question_asking_to_study_for_a_test_the_student_sits_is_a_plan_request(self):
        for question in ["Can we study for my biology exam?", "Could you help me study for my contracts final?",
                         "Will you help me prep for my art history midterm?", "Can you review for my nursing pharmacology quiz?",
                         "Could we get ready for my literature test on Friday?", "Can we study for the CS 101 final?"]:
            with self.subTest(question=question):
                self.assertTrue(study_helper.asks_to_study_for_test(question))

    def test_a_question_about_the_content_of_a_test_is_not(self):
        for question in ["What will be on the test about mitosis?", "Can we review the Howey test for securities?",
                         "Could you explain what the final exam covers?", "Can you study this practice test question with me?",
                         "Can we go over my unit tests?"]:
            with self.subTest(question=question):
                self.assertFalse(study_helper.asks_to_study_for_test(question))


# ---- Second review (F6c): questions about Learn and requests for it, now the Tutor model's to tell apart ----

# The reviewer's 18 questions about Learn (rook-f6b/intent_new.py learn_q) and the planner's harder ones.
LEARN_QUESTIONS = [
    "How long does a Learn round take?", "Does the Learn set use my flashcards?", "What happens when I finish a Learn session?",
    "Where do I find my Learn set?", "Which guide does a Learn session use?", "Tell me about the Learn set",
    "Do you know how a Learn round scores me?", "Can a Learn set be shared?", "So how do I start a Learn round?",
    "I'm confused about what a Learn session is", "Should I make a Learn set or flashcards?", "Why would I open Learn for this?",
    "Explain what a Learn round is, please", "I don't get the Learn session thing", "When should I start a Learn round?",
    "Is it worth it to make a Learn set for this?", "Hmm, what's a Learn session?", "Wait, can you tell me what a Learn round does?",
    "Make a Learn set or a quiz, which is better?", "Make a Learn set?", "Start a Learn round? Or review the guide first?",
    "Can you make a Learn set? Or is that only for guides?", "Before I make a Learn set, what does it include?",
    "The button says Start a Learn round but nothing happens", "make me learn for the test", "Don't make a Learn set yet",
    "How do I make a Learn set for Hamlet?", "Would a Learn round help with dosage calculations?",
    "Could I start a Learn session without a guide?",
]
# The reviewer's 12 requests (learn_r) and one per discipline; the last two put the request next to another sentence.
LEARN_ASKED = [
    "Make a Learn set for my pharm notes", "Open Learn for this", "Start a Learn round", "Please build a Learn set from this",
    "Can you start a Learn session for me?", "Let's open a Learn round on chapter 4", "Learn for this.", "Okay, make me a Learn for it",
    "Create a learn set please", "Could you build me a Learn set?", "Set up Learn for my exam", "I want a Learn session on this guide",
    "Build a Learn set from my torts outline", "Start a Learn round on the Baroque unit", "Make a Learn set for Beloved",
    "Please create a Learn set for data structures", "Start a Learn round on sterile technique",
    "How does it work? Make a Learn for it.", "Make a Learn set for it. My test is Friday.",
]


# ---- Routes: the web Tutor (session) and the extension side panel (no session) ----

EXTENSION = {"content": "Moles count particles. Avogadro's number relates moles to particles. " * 5, "history": [],
             "rich_text": True, "mode": "short", "context_title": "Chem 101 Week 3",
             "context_url": "https://canvas.example.edu/courses/1/pages/week-3"}
BUILT = ("Q1: What is a mole?\nA1: A count of particles.", [{"front": "What is a mole?", "back": "A count."}])


@patch("services.student_memory.learn_from_tutor")
@patch("routers.chat.style_instruction", return_value="")
@patch("routers.chat.learning_guidance", return_value="")
@patch("routers.chat.start_quiz_warmup")
@patch("routers.chat.record")
@patch("routers.chat.require", return_value={"used": 0})
@patch("routers.chat.get_user_id", return_value=ME)
class RouteTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        limiter.reset()
        self.db = FakeDB()
        self.db.rows("study_guides").append({"id": GUIDE, "user_id": ME, "title": "Biology: Cells", "folder_id": None,
                                             "study_guide": "Q1: What is a cell?\nA1: A unit.", "notes": "", "updated_at": "2026-11-17",
                                             "flashcard_progress": {}, "quiz_questions": [{"question": "What is a cell?", "options": ["A unit", "A gas", "A rock", "A wave"], "correct_index": 0}]})
        self.db.rows("study_guides").append({"id": NOTES_ONLY, "user_id": ME, "title": "Pharm notes", "folder_id": None,
                                             "study_guide": "", "notes": "<p>Beta blockers slow the heart.</p>", "updated_at": "2026-11-16"})
        self.db.rows("smart_notes").append({"id": NOTE, "user_id": ME, "title": "Chem notes", "folder_id": None, "content": "<p>Moles count particles.</p>"})
        self.patches = [patch("routers.chat.get_supabase", return_value=self.db),
                        patch("routers.calendar.calendar_for", return_value={"connected": False, "items": []}),
                        patch("routers.chat.answer_question", return_value="ANSWERED"),  # the model answers in text
                        patch("routers.chat._app_action", return_value=None),
                        patch("routers.chat.connectors.tutor_material", return_value=None),
                        patch.dict(chat.GUIDE_KINDS, {"guide": ("Study Guide", "Study guide", lambda *_: BUILT)})]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def guides(self):
        return len(self.db.rows("study_guides"))

    def in_session(self, question, **extra):
        limiter.reset()  # 30 a minute per client
        turn ={"id": "session-1", "run_id": "run-1", "active_skill": "explain", "conversation_version": 1,
                "messages": [{"role": "user", "text": question}]}
        with patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.complete_tutor_turn", side_effect=lambda _u, _t, response: {**turn, "messages": [*turn["messages"], response]}), \
             patch("routers.chat.public_tutor_session", side_effect=lambda row: {"id": row["id"], "messages": row["messages"]}):
            response = self.client.post("/chat", headers=AUTH, json=with_material_hash(self.db, ME, {
                "question": question, "content": "", "local_date": "2026-11-18", "session_id": "session-1", "conversation_version": 1, **extra}))
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_the_reviewers_probes_reach_the_tutor_and_build_nothing(self, *_):
        for question, extra in [("Review the final scene of Hamlet with me", {"guide_id": GUIDE}),
                                ("Help me review the Allen test steps", {"guide_id": GUIDE}),
                                ("I'm studying how to write unit tests in Python", {}),
                                ("I got the quiz back, why was question 2 wrong?", {"guide_id": GUIDE}),
                                ("Create a summary of what to learn for Friday", {"note_id": NOTE}),
                                ("Make a flashcard set so I can learn for the test", {"note_id": NOTE}),
                                ("Can you open the learn page?", {"note_id": NOTE})]:
            with self.subTest(question=question):
                before = self.guides()
                body = self.in_session(question, **extra)
                self.assertIsNone(body.get("study_plan"))
                self.assertNotEqual(body.get("action"), "navigate")
                self.assertEqual(self.guides(), before)

    def model_builds(self):
        """The Tutor model calls its build_guide tool for the selected material."""
        return patch("routers.chat.answer_question", return_value=ToolRequest("build_guide", {"topic": ""}))

    def test_a_real_study_request_from_the_web_still_gets_a_plan(self, *_):
        body = self.in_session("my art history final is next week, help")
        self.assertEqual(body["action"], "study_plan")
        # A typed request for a set from a note is one button; nothing is built (review F6b round 3).
        before = self.guides()
        with self.model_builds():
            body = self.in_session("Make a Learn for it", note_id=NOTE)
        self.assertEqual(body["action"], "offer_tool")
        self.assertEqual(self.guides(), before)

    def test_a_question_about_learn_the_model_answers_never_builds_or_opens_anything(self, *_):
        for question in LEARN_QUESTIONS:
            for extra in ({"note_id": NOTE}, {"guide_id": GUIDE}):
                with self.subTest(question=question, selected=list(extra)[0]):
                    before = self.guides()
                    body = self.in_session(question, **extra)
                    self.assertIsNone(body.get("action"))
                    self.assertEqual(body["answer"], "ANSWERED")
                    self.assertEqual(self.guides(), before)

    def test_a_request_for_learn_on_a_selected_guide_opens_it(self, *_):
        # Jude, F6b round 3: the guide has its questions, so Learn opens on it at once, in the pane, with no button and
        # nothing built. A guide with none yet (notes only) gets one button instead, and still nothing is built.
        for question in LEARN_ASKED:
            with self.subTest(question=question), self.model_builds() as model, \
                 patch("routers.chat._create_guide", side_effect=AssertionError("built")):
                before = self.guides()
                body = self.in_session(question, guide_id=GUIDE)
                self.assertEqual(model.call_count, 1, "the model decides, no word match")
                self.assertEqual(body["action"], "navigate")
                self.assertTrue(body["link"]["href"].startswith(f"/learn/{GUIDE}"))
                self.assertEqual(body["pane"], {"tool": "learn", "guide_id": GUIDE, "title": "Biology: Cells", "class_id": None})
                self.assertIsNone(body.get("study_plan"))
                self.assertEqual(self.guides(), before)
                body = self.in_session(question, guide_id=NOTES_ONLY)
                self.assertEqual(body["action"], "offer_tool")
                self.assertEqual(body["study_plan"]["actions"][0]["label"], "Make a Learn set from Pharm notes")
                self.assertIsNone(body.get("pane"))
                self.assertEqual(self.guides(), before)

    def test_make_a_learn_for_it_builds_once(self, *_):
        before = self.guides()
        with self.model_builds():
            offer = self.in_session("Make a Learn for it", note_id=NOTE)
        self.assertEqual(self.guides(), before, "typed: nothing is built")
        button = offer["study_plan"]["actions"][0]
        body = self.in_session(button["prompt"], note_id=NOTE, tool=button["tool"])
        self.assertEqual(self.guides(), before + 1)
        self.assertEqual(body["action"], "navigate")
        self.assertEqual(body["pane"]["tool"], "learn")

    def test_the_extension_gets_its_normal_answer_for_learn_questions_and_requests(self, *_):
        for question in ["Can you make a Learn set from my notes?", "Can you make a Learn set from a PDF?", "Make a Learn for it",
                         *LEARN_QUESTIONS[:6], *LEARN_ASKED[:6]]:
            with self.subTest(question=question):
                limiter.reset()
                before = self.guides()
                response = self.client.post("/chat", headers=AUTH, json={"question": question, **EXTENSION})
                self.assertEqual(response.status_code, 200, response.text)
                body = response.json()
                self.assertEqual(body["answer"], "ANSWERED")
                self.assertIsNone(body.get("action"))
                self.assertIsNone(body.get("study_plan"))
                self.assertEqual(self.guides(), before)

    def test_the_extension_side_panel_gets_its_normal_answer_for_every_probe(self, *_):
        # The side panel's request (extension/background.js askTutor): no session_id, no local_date.
        probes = [question for questions in STUDYING.values() for question in questions] + LEARN_REQUESTS + LEARN_ORDINARY \
            + ["It's on Friday", "I need to study for my chem test on Friday"]
        for question in probes:
            with self.subTest(question=question):
                limiter.reset()  # 30 a minute per client
                before = self.guides()
                response = self.client.post("/chat", headers=AUTH, json={"question": question, **EXTENSION})
                self.assertEqual(response.status_code, 200, response.text)
                body = response.json()
                self.assertEqual(body["answer"], "ANSWERED")
                self.assertIsNone(body.get("action"))
                self.assertIsNone(body.get("study_plan"))
                self.assertIsNone(body.get("link"))
                self.assertEqual(self.guides(), before)


# ---- Openers (finding 6) ----

KEPT = ["Yo-yo dieting raises risk.", "Hey Jude is a Beatles song.", "Dude ranches were common in the West.",
        "What's up with mitosis is that it splits.", "Good question to ask: is it alive?", "Okay so-called experts disagree.",
        "OK so what?", "Heyday of the Renaissance was brief.", "Great Questions in Philosophy is a book.", "Supply rises.",
        "Bro-ken lines are dashed.", "Sup-port the joint.", "Yo"]
STRIPPED = {"Yo, here's the deal.": "Here's the deal.", "Great question! Mitosis splits a cell.": "Mitosis splits a cell.",
            "Hey there! A tort is a civil wrong.": "A tort is a civil wrong.", "Good question. Irony is a gap.": "Irony is a gap.",
            "Yo — let's go.": "Let's go.", "Okay so, the heart pumps.": "The heart pumps."}


class OpeningTests(unittest.TestCase):
    def test_real_words_at_the_start_are_kept(self):
        self.assertEqual({text: plain_opening(text) for text in KEPT}, {text: text for text in KEPT})

    def test_slang_and_filler_openers_followed_by_punctuation_are_dropped(self):
        self.assertEqual({text: plain_opening(text) for text in STRIPPED}, STRIPPED)

    def test_a_slang_word_ending_a_sentence_is_a_word_not_an_opener(self):
        # Low 5: slang takes a comma, "!" or a dash; only "great/good question" may end with a period.
        for text in ["Fam. Medicine is a specialty.", "Sup. Mitosis splits a cell.", "Bro. Code is a set of rules.", "Lol. Cats purr."]:
            with self.subTest(text=text):
                self.assertEqual(plain_opening(text), text)
        self.assertEqual(plain_opening("Yo! Let's go."), "Let's go.")
        self.assertEqual(plain_opening("Good question. Irony is a gap."), "Irony is a gap.")


# ---- Dates (finding 9) and the plan's date label (finding 13) ----

class DateTests(unittest.TestCase):
    def parse(self, text):
        return study_helper.parse_test_date(text, WEDNESDAY)

    def test_chapter_and_section_numbers_are_not_dates(self):
        self.assertEqual(self.parse("quiz on chapters 3/4 on Friday"), date(2026, 11, 20))
        self.assertIsNone(self.parse("I need to study sections 1/2 for the test"))
        self.assertIsNone(self.parse("review chapters 3/4"))

    def test_today_is_a_test_date_only_when_the_test_is_today(self):
        self.assertIsNone(self.parse("what should I do today?"))
        self.assertIsNone(self.parse("I want to study today for my exam"))
        self.assertEqual(self.parse("my exam is today"), WEDNESDAY)
        self.assertEqual(self.parse("test today, help"), WEDNESDAY)

    def test_written_dates_still_work(self):
        self.assertEqual(self.parse("exam on 12/3"), date(2026, 12, 3))
        self.assertEqual(self.parse("test due 12/3"), date(2026, 12, 3))
        self.assertEqual(self.parse("my final is Dec 3"), date(2026, 12, 3))
        self.assertEqual(self.parse("test tomorrow on contracts"), date(2026, 11, 19))

    def test_the_test_word_takes_is_or_an_apostrophe_s_in_every_date_rule(self):
        # Low 6: "my exam's today", "the quiz’s on 12/3" (curly), "my final's tomorrow".
        self.assertEqual(self.parse("my exam's today"), WEDNESDAY)
        self.assertEqual(self.parse("my exam’s today"), WEDNESDAY)
        self.assertEqual(self.parse("the quiz’s on 12/3"), date(2026, 12, 3))
        self.assertEqual(self.parse("the test's 12/3"), date(2026, 12, 3))
        self.assertEqual(self.parse("my final is on 12/3"), date(2026, 12, 3))
        for text in ["my exam's tomorrow", "my bio exam’s on Friday", "the midterm is next week", "my quiz’s Dec 3"]:
            with self.subTest(text=text):
                self.assertTrue(study_helper.asks_to_study_for_test(text))

    def test_the_plan_names_the_day_short(self):
        answer, _ = study_helper.plan_reply(today=WEDNESDAY, when=date(2026, 11, 23), guide={"id": GUIDE, "title": "Biology"}, exam=None)
        self.assertIn("on Mon, Nov 23 (5 days away)", answer)


# ---- A check-in posted during a running Tutor turn (finding 15) ----

class MidTurnCheckinTests(unittest.TestCase):
    def setUp(self):
        self.db = FakeDB()
        self.db.rows("tutor_sessions").append({"id": "session-1", "user_id": ME, "messages": [{"role": "ai", "text": "Hi"}],
                                               "updated_at": "2026-11-18T10:00:00+00:00", "conversation_version": 2,
                                               "status": "idle", "run_id": None})
        self.patch = patch("services.tutor_sessions.get_supabase", return_value=self.db)
        self.patch.start()

    def tearDown(self):
        self.patch.stop()

    def test_the_check_in_survives_the_turn(self):
        turn = tutor_sessions.claim_tutor_turn(ME, "session-1", 2, "what is osmosis?", None)
        posted = tutor_sessions.append_tutor_message(ME, "Check-in done on Biology: 3 of 7 right.", once="checkin:learn-1")
        self.assertIsNotNone(posted)
        done = tutor_sessions.complete_tutor_turn(ME, turn, {"answer": "Osmosis is water moving across a membrane."})
        texts = [message["text"] for message in done["messages"]]
        self.assertEqual(texts, ["Hi", "what is osmosis?", "Check-in done on Biology: 3 of 7 right.", "Osmosis is water moving across a membrane."])
        self.assertEqual(done["conversation_version"], 3)
        self.assertEqual(done["status"], "idle")

    def test_a_turn_with_nothing_posted_completes_as_before(self):
        turn = tutor_sessions.claim_tutor_turn(ME, "session-1", 2, "what is osmosis?", None)
        done = tutor_sessions.complete_tutor_turn(ME, turn, {"answer": "Water moving across a membrane."})
        self.assertEqual([message["text"] for message in done["messages"]], ["Hi", "what is osmosis?", "Water moving across a membrane."])


# ---- Third review (F6d) ----

# M2: questions about Learn never reach the app-action planner (which can open or move things) or the outline editor;
# the reviewer's examples (rook-f6c/learn.py) word for word.
LEARN_NEVER_PLANNED = [
    "Make a Learn set or a practice quiz for contracts, which is better?",
    "So if I start a Learn round on sorting algorithms, do I lose my progress?",
    "Please don't open Learn for the nursing ethics guide.",
    "Make a Learn set for the test, or should I just use flashcards?",
    "Can we start Learn for the anatomy guide or is it locked?",
    "Open Learn for the art history guide?",
    "Start a Learn round versus a practice test: which is faster?",
    "Make a Learn set for it. Wait, is that the same as a quiz?",
    "Can you make a Learn set and a study guide from these notes?",
    "Could a Learn session replace my outline for negligence?",
    "Let's not make a Learn set until Friday.",
]


@patch("services.student_memory.learn_from_tutor")
@patch("routers.chat.style_instruction", return_value="")
@patch("routers.chat.learning_guidance", return_value="")
@patch("routers.chat.start_quiz_warmup")
@patch("routers.chat.record")
@patch("routers.chat.require", return_value={"used": 0})
@patch("routers.chat.get_user_id", return_value=ME)
class ThirdRouteTests(unittest.TestCase):
    setUp, tearDown, guides, in_session = RouteTests.setUp, RouteTests.tearDown, RouteTests.guides, RouteTests.in_session

    def test_a_question_about_learn_never_reaches_the_planner_or_the_outline_editor(self, *_):
        # The model answers it (mocked "ANSWERED"); no word match about Learn is needed to keep it from them.
        for question in LEARN_NEVER_PLANNED:
            for extra in ({"note_id": NOTE}, {"guide_id": GUIDE}):
                with self.subTest(question=question, selected=list(extra)[0]), \
                        patch("routers.chat.edit_outline", return_value=None) as editor:
                    chat._app_action.reset_mock()
                    before = self.guides()
                    body = self.in_session(question, **extra)
                    self.assertEqual(chat._app_action.call_count, 0)
                    self.assertEqual(editor.call_count, 0)
                    self.assertIsNone(body.get("action"))
                    self.assertEqual(body["answer"], "ANSWERED")
                    self.assertEqual(self.guides(), before)

    def test_a_learn_set_and_flashcards_asked_for_together_go_to_the_model(self, *_):
        # Low 5 then; now neither is a word match: the planner never sees it, the model decides, nothing is built here.
        chat._app_action.reset_mock()
        before = self.guides()
        body = self.in_session("Make a Learn set for it and make flashcards too", note_id=NOTE)
        self.assertEqual(chat._app_action.call_count, 0)
        self.assertEqual(self.guides(), before)
        self.assertEqual(body["answer"], "ANSWERED")


class AppActionTests(unittest.TestCase):
    def test_a_question_or_a_dont_asks_for_nothing_but_a_polite_request_still_does(self):
        for text in ["Open my calendar?", "Move this guide to Biology?", "Please don't open my calendar", "Don't delete it",
                     "Let's not move it yet", "let’s not rename it", "Do not open the library"]:
            with self.subTest(text=text):
                self.assertFalse(chat._asks_for_app_action(text))
        for text in ["Open my calendar", "Can you open my Biology class?", "Could you move this guide to Biology?",
                     "put this guide in Biology", "make a class called Art History", "create a notes page for week 3"]:
            with self.subTest(text=text):
                self.assertTrue(chat._asks_for_app_action(text))


    def test_a_question_is_not_an_outline_edit_but_a_polite_request_is(self):
        self.assertFalse(chat._asks_to_edit_outline("Could a Learn session replace my outline for negligence?"))
        self.assertTrue(chat._asks_to_edit_outline("Can you fix the spelling of GihHub?"))
        self.assertTrue(chat._asks_to_edit_outline("fix the spelling of GihHub"))


class ThirdIntentTests(unittest.TestCase):
    def test_studying_with_me_or_together_is_a_plan_request(self):
        # Low 6
        for text in ["Can you review for my torts midterm with me?", "Could we prepare for the Baroque quiz together?"]:
            with self.subTest(text=text):
                self.assertTrue(study_helper.asks_to_study_for_test(text))

    def test_a_patient_or_client_getting_ready_is_a_topic(self):
        for text in ["How do nurses help a patient prepare for a pelvic exam tomorrow?",
                     "How should the client prepare for the stress test on Friday?",
                     "Explain how patients get ready for a colonoscopy exam"]:
            with self.subTest(text=text):
                self.assertFalse(study_helper.asks_to_study_for_test(text))
        self.assertTrue(study_helper.asks_to_study_for_test("I have a patient care exam tomorrow"))


class ThirdSessionTests(unittest.TestCase):
    setUp, tearDown = MidTurnCheckinTests.setUp, MidTurnCheckinTests.tearDown

    def test_a_posted_message_the_same_as_an_earlier_one_is_kept(self):
        # Low 8 (rook-f6c/sessions.py): taken by position, not by "not already in the conversation".
        turn = tutor_sessions.claim_tutor_turn(ME, "session-1", 2, "again", None)
        tutor_sessions.append_tutor_message(ME, "Hi")
        done = tutor_sessions.complete_tutor_turn(ME, turn, {"answer": "B"})
        self.assertEqual([message["text"] for message in done["messages"]], ["Hi", "again", "Hi", "B"])

    def test_a_full_conversation_trimmed_at_the_front_keeps_the_posted_message_once(self):
        row = self.db.rows("tutor_sessions")[0]
        row["messages"] = [{"role": "ai", "text": f"m{index}"} for index in range(tutor_sessions.MAX_SESSION_MESSAGES)]
        turn = tutor_sessions.claim_tutor_turn(ME, "session-1", 2, "last question", None)
        tutor_sessions.append_tutor_message(ME, "Check-in done.")
        done = tutor_sessions.complete_tutor_turn(ME, turn, {"answer": "Answer"})
        texts = [message["text"] for message in done["messages"]]
        self.assertEqual(texts[-3:], ["last question", "Check-in done.", "Answer"])
        self.assertEqual(texts.count("Check-in done."), 1)
        self.assertEqual(len(texts), tutor_sessions.MAX_SESSION_MESSAGES)


# ---- Security review: every pattern runs in linear time at the longest question the API takes ----

MAX_QUESTION = 2_000  # schemas.ChatRequest.question max_length
# Each case runs in a child process, so a pattern that backtracks can't hang the suite: the parent stops
# waiting after HANG_SECONDS and reports the cases that never finished.
TIMING_CHILD = r"""
import json, sys, time
from datetime import date
sys.path.insert(0, sys.argv[1])
from services import study_helper as S
from services import tutor_voice as V
from services import llm as L
from routers import chat as C
N = int(sys.argv[2])

def pad(prefix, unit, tail=""):
    return (prefix + unit * N)[:N - len(tail)] + tail

today = date(2026, 11, 18)
polite = lambda text: (S.POLITE_START.match(text), C._asks_for_app_action(text), C._asks_to_edit_outline(text))
study = lambda text: (S.asks_to_study_for_test(text), S.STUDY_FOR_TEST.search(text), S.parse_test_date(text, today))
voice = lambda text: (V.plain_opening(text), V.SLANG_OPENER.match(text))
about = lambda text: (C._asks_for_app_action(text), C.SAYS_NOT.search(text), C.APP_MAKE.search(text), C.APP_MADE.search(text))
claims = lambda text: L.kept_claims(text.split(" ")[:40], text, text)
CASES = {
    "app action: many lead words before a 'don't'": (about, pad("", "please ", "x")),
    "app action: many 'so' then a question": (about, pad("open ", "so ", "x?")),
    "app action: spaces after a verb": (about, pad("open", " ", "x")),
    "polite: many lead words": (polite, pad("", "ok ", "x")),
    "polite: many 'please'": (polite, pad("", "please ", "x")),
    "polite: lead words with spaces": (polite, pad("so", " ", "can you x")),
    "polite: spaces after 'can'": (polite, pad("can", " ", "x?")),
    "claims: many short words": (claims, pad("", "Ra ", "x")),
    "claims: one long word": (claims, pad("", "a", "")),
    "study: test word then spaces": (study, pad("my exam", " ", "x")),
    "study: many class words": (study, pad("I have a ", "bio ", "x")),
    "study: many compound tests": (study, pad("", "unit test today ", "x")),
    "study: one long class word": (study, pad("review for my ", "x", " x")),
    "study: many test words": (study, pad("", "exam is ", "x")),
    "study: study verb then spaces": (study, pad("study", " ", "x")),
    "study: 'can you' then spaces": (study, pad("can", " ", "x")),
    "study: date numbers": (study, pad("", "1/", "x")),
    "voice: slang then spaces": (voice, pad("yo", " ", "x")),
    "voice: a long slang word": (voice, pad("y", "o", "x")),
    "voice: hey then spaces": (voice, pad("hey", " ", "x")),
    "voice: great then spaces": (voice, pad("great", " ", "question")),
    "voice: what then spaces": (voice, pad("what", " ", "x")),
}
for name in sys.argv[3:] or CASES:
    check, text = CASES[name]
    assert len(text) <= N
    best = None
    for _ in range(3):
        started = time.perf_counter()
        check(text)
        took = (time.perf_counter() - started) * 1000
        best = took if best is None else min(best, took)
    print(json.dumps([name, round(best, 2)]), flush=True)
"""
HANG_SECONDS = 60
LIMIT_MS = 50


def time_patterns(length: int = MAX_QUESTION, names: tuple = ()) -> tuple[dict, list]:
    """{case: milliseconds} for every case that finished (all cases, or the names given), and the cases still
    running when the child was stopped."""
    import json
    import subprocess
    command = [sys.executable, "-c", TIMING_CHILD, str(ROOT / "backend"), str(length), *names]
    try:
        output = subprocess.run(command, capture_output=True, text=True, timeout=HANG_SECONDS, check=True).stdout
        hung = False
    except subprocess.TimeoutExpired as stopped:
        output = stopped.stdout.decode() if isinstance(stopped.stdout, bytes) else (stopped.stdout or "")
        hung = True
    times = dict(json.loads(line) for line in output.splitlines() if line.startswith("["))
    return times, (["(the next case after the ones listed)"] if hung else [])


class LinearTimeTests(unittest.TestCase):
    def test_every_pattern_finishes_in_under_50_ms_at_the_longest_question(self):
        times, hung = time_patterns()
        self.assertEqual(hung, [], f"a pattern never finished; finished so far: {times}")
        slow = {name: took for name, took in times.items() if took >= LIMIT_MS}
        self.assertEqual(slow, {})
        self.assertGreaterEqual(len(times), 20)

    def test_doubling_the_input_at_most_about_doubles_the_time(self):
        # Linear, not quadratic or cubic: the worst cases at 4,000 characters stay within ~2x of 2,000 (plus noise).
        short, _ = time_patterns(MAX_QUESTION)
        long, hung = time_patterns(MAX_QUESTION * 2)
        self.assertEqual(hung, [])
        grew = {name: (short[name], long[name]) for name in short if long[name] > 3 * short[name] + 2}
        for _ in range(2):  # a busy machine can slow one run: a case counts as growing only if it does it every time
            if not grew:
                break
            short, _ = time_patterns(MAX_QUESTION, tuple(grew))
            long, _ = time_patterns(MAX_QUESTION * 2, tuple(grew))
            grew = {name: (short[name], long[name]) for name in grew if long[name] > 3 * short[name] + 2}
        self.assertEqual(grew, {})


if __name__ == "__main__":
    unittest.main()
