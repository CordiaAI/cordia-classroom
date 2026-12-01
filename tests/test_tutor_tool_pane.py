"""The Tutor's "open places in the app" replies name the study tool they open (ChatResponse.pane), so the web
chat can open the real tool in a pane beside the conversation (docs/redesign/PLAN.md T6). The link stays as it
was, so the extension and any client without panes behave exactly as before."""
import sys
from pathlib import Path
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from main import app
from rate_limit import limiter  # noqa: E402
from routers import chat  # noqa: E402
from services import tutor_sessions  # noqa: E402
from fake_supabase import FakeDB  # noqa: E402
from press_helpers import with_material_hash  # noqa: E402
from services.llm import ToolRequest  # noqa: E402

AUTH = {"Authorization": "Bearer test"}
ME = "student-1"
GUIDE = "11111111-1111-4111-8111-111111111111"
CLASS = "77777777-7777-4777-8777-777777777777"


class PlanMyWeekIntentTests(unittest.TestCase):
    def test_requests_to_plan_the_week_are_told_apart_from_questions(self):
        for request in ["Plan my week", "plan my week please", "Can you plan my week?", "help me plan out my week",
                        "Please plan my whole week around the econ paper"]:
            self.assertTrue(chat._asks_to_plan_week(request), request)
        for question in ["How should I plan my week?", "Don't plan my week yet", "what's due this week",
                         "Plan my essay on the Federalist Papers", "Is it worth it to plan my week?"]:
            self.assertFalse(chat._asks_to_plan_week(question), question)


@patch("routers.chat.start_quiz_warmup")
@patch("routers.chat.record")
@patch("routers.chat.require", return_value={"used": 0})
@patch("routers.chat.get_user_id", return_value=ME)
class ToolPaneReplyTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        limiter.reset()  # /chat allows 30 a minute per client; other modules' tests use it too
        self.db = FakeDB()
        self.db.rows("study_guides").append(
            {"id": GUIDE, "user_id": ME, "title": "Pharmacology Unit 2", "folder_id": CLASS,
             "study_guide": "Q1: What does a beta blocker do?\nA1: It slows the heart rate.", "notes": "",
             "updated_at": "2026-11-17", "flashcard_progress": {}, "quiz_questions": [{"question": "What is a cell?", "options": ["A unit", "A gas", "A rock", "A wave"], "correct_index": 0}]})
        self.db.rows("folders").append({"id": CLASS, "user_id": ME, "name": "NUR 210"})
        self.patches = [patch("routers.chat.get_supabase", return_value=self.db),
                        patch("routers.calendar.calendar_for", return_value={"connected": False, "items": []}),
                        patch("routers.chat.connectors.tutor_material", return_value=None),
                        patch("services.student_memory.learn_from_tutor")]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def post(self, question, **extra):
        payload = with_material_hash(self.db, ME, {"question": question, "content": "", "local_date": "2026-11-18", **extra})
        response = self.client.post("/chat", headers=AUTH, json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def ask(self, question, **extra):
        """The web app's Tutor: every message goes through the student's Tutor session."""
        turn = {"id": "session-1", "run_id": "run-1", "active_skill": "explain", "conversation_version": 1,
                "messages": [{"role": "user", "text": question}]}
        with patch("routers.chat.claim_tutor_turn", return_value=turn), \
             patch("routers.chat.complete_tutor_turn", side_effect=lambda _u, _t, response: {**turn, "messages": [*turn["messages"], response]}), \
             patch("routers.chat.public_tutor_session", side_effect=lambda row: {"id": row["id"], "messages": row["messages"]}):
            return self.post(question, session_id="session-1", conversation_version=1, **extra)

    def test_opening_a_guide_tool_names_the_tool_and_its_guide(self, *_):
        # A guide whose tools open without generating anything: cards and a saved practice set too (Jude's rule, F6b).
        self.db.rows("study_guides")[0].update({"flashcards": [{"front": "Beta blocker?", "back": "Slows the heart."}],
                                                "practice_state": {"problems": [{"prompt": str(n)} for n in range(10)]}})
        expected = {"flashcards": f"/flashcards/study?guideId={GUIDE}", "quiz": f"/quiz/{GUIDE}", "practice": f"/practice/{GUIDE}",
                    "outline": f"/guide/{GUIDE}", None: f"/guide/{GUIDE}"}
        for tab, href in expected.items():
            with self.subTest(tab=tab), \
                 patch("routers.chat.plan_app_action", return_value={"action": "open", "guide_id": GUIDE, **({"tab": tab} if tab else {})}):
                body = self.ask("Open the pharmacology guide")
            self.assertEqual(body["action"], "navigate")
            self.assertEqual(body["link"], {"href": href, "label": "Pharmacology Unit 2"})
            self.assertEqual(body["pane"], {"tool": tab or "outline", "guide_id": GUIDE, "title": "Pharmacology Unit 2", "class_id": CLASS})
            # The reply saved to the conversation carries it too, so the chat shows its tool card after a reload.
            self.assertEqual(body["session"]["messages"][-1]["pane"], body["pane"])

    def test_a_class_or_a_page_opens_as_before_with_no_pane(self, *_):
        for plan in [{"action": "open", "class_id": CLASS}, {"action": "open", "page": "calendar"}]:
            with self.subTest(plan=plan), patch("routers.chat.plan_app_action", return_value=plan):
                body = self.ask("Open my calendar")
            self.assertEqual(body["action"], "navigate")
            self.assertIsNone(body.get("pane"))

    def test_make_a_learn_opens_learn_on_its_guide(self, *_):
        # The Tutor model calls its build_guide tool; the guide already has its questions, so Learn opens at once in the
        # pane and nothing is built (Jude, F6b round 3).
        with patch("routers.chat.answer_question", return_value=ToolRequest("build_guide", {"topic": ""})), \
             patch("routers.chat._create_guide", side_effect=AssertionError("built")):
            body = self.ask("set up Learn for it", guide_id=GUIDE)
        self.assertEqual(body["link"]["href"], f"/learn/{GUIDE}?checkin=1")
        self.assertEqual(body["pane"], {"tool": "learn", "guide_id": GUIDE, "title": "Pharmacology Unit 2", "class_id": CLASS})

    def test_new_practice_problems_open_on_the_practice_board(self, *_):
        built = ("Q1: A patient's heart rate drops after a beta blocker. Why?\nA1: Beta blockers slow the heart rate.",
                 [{"front": "Why does heart rate drop?", "back": "Beta blockers slow it."}])
        board = {"problems": [{"prompt": str(n)} for n in range(10)], "subject_area": "Nursing"}
        with patch.dict(chat.GUIDE_KINDS, {"practice": ("Practice Problems", "Practice guide", lambda *_: built)}), \
             patch("routers.practice.get_supabase", return_value=self.db), patch("routers.practice.require"), patch("routers.practice.record"), \
             patch("routers.practice.learning_guidance", return_value=""), \
             patch("routers.practice.generate_verified_practice_set", return_value=board):
            # Typed: the guide has no practice set yet, so one button and nothing built; the press builds the board's set
            # of ten on the guide itself (review F6b round 4, M3).
            with patch("routers.chat.answer_question", return_value=ToolRequest("practice", {"topic": ""})):
                offer = self.ask("Create practice problems from this", guide_id=GUIDE)
            self.assertEqual(offer["action"], "offer_tool")
            self.assertEqual(len(self.db.rows("study_guides")), 1)
            button = offer["study_plan"]["actions"][0]
            body = self.ask(button["prompt"], guide_id=GUIDE, tool="practice", material_hash=button["material"]["hash"])
        self.assertEqual(body["action"], "navigate")
        self.assertEqual(len(self.db.rows("study_guides")), 1)
        self.assertEqual(len(self.db.rows("study_guides")[0]["practice_state"]["problems"]), 10)
        self.assertEqual(body["pane"], {"tool": "practice", "guide_id": GUIDE, "title": "Pharmacology Unit 2", "class_id": CLASS})

    def test_plan_my_week_opens_the_week_tool_in_the_web_app(self, *_):
        body = self.ask("Plan my week")
        self.assertEqual(body["action"], "navigate")
        self.assertEqual(body["link"], {"href": "/week", "label": "Plan my week"})
        self.assertEqual(body["pane"], {"tool": "week"})

    def test_the_extension_without_a_session_never_gets_the_week_tool(self, *_):
        body = self.post("Plan my week")
        self.assertNotEqual(body.get("action"), "navigate")
        self.assertIsNone(body.get("pane"))


class SavedReplyTests(unittest.TestCase):
    def test_the_pane_is_kept_on_the_saved_reply(self):
        db = FakeDB()
        db.rows("tutor_sessions").append({"id": "session-1", "user_id": ME, "run_id": "run-1", "status": "running",
                                          "messages": [{"role": "user", "text": "Quiz me on unit 2"}], "updated_at": "2026-11-18T10:00:00+00:00"})
        turn = {**db.rows("tutor_sessions")[0], "conversation_version": 3}
        pane = {"tool": "quiz", "guide_id": GUIDE, "title": "Pharmacology Unit 2", "class_id": CLASS}
        with patch("services.tutor_sessions.get_supabase", return_value=db):
            row = tutor_sessions.complete_tutor_turn(ME, turn, {"answer": "Opening Pharmacology Unit 2.", "action": "navigate",
                                                               "link": {"href": f"/quiz/{GUIDE}", "label": "Pharmacology Unit 2"}, "pane": pane})
        self.assertEqual(row["messages"][-1]["pane"], pane)
        self.assertEqual(row["messages"][-1]["link"]["href"], f"/quiz/{GUIDE}")


if __name__ == "__main__":
    unittest.main()
