"""Voice mode's spoken quiz (backend/routers/voice_quiz.py): questions come from the guide's own saved Quiz, every spoken turn
is crisis-screened FIRST (a crisis grades nothing and is saved as the supportive reply), an answer is marked by meaning with the
Quiz's own grader, and what the student said and the Tutor's reply are saved together (the voice transcript, both sides).
Every model call is mocked."""
import random
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402
from routers import voice_quiz  # noqa: E402
from services import tutor_crisis  # noqa: E402

AUTH = {"Authorization": "Bearer test"}
GUIDE = "11111111-1111-4111-8111-111111111111"
QUESTIONS = [
    {"question": "What is an informational interview?", "options": ["A career conversation", "A job offer"], "correct_index": 0},
    {"question": "Which of the following is a good question to ask?", "options": ["a", "b"], "correct_index": 1},
    {"question": "Who should you thank afterwards?", "options": ["The person you met", "Nobody"], "correct_index": 0},
    {"question": "No answer here", "options": [], "correct_index": None},
]


class Base(unittest.TestCase):
    def setUp(self):
        limiter.reset()
        self.client = TestClient(app)
        self.saved = []
        self.grade = MagicMock(return_value={"credit": 1.0, "explanation": "You named the purpose."})
        self.ask = MagicMock(side_effect=AssertionError("the screen's light check was not expected"))
        patches = [
            patch("routers.voice_quiz.get_user_id", return_value="u1"),
            patch("routers.voice_quiz._questions", return_value=QUESTIONS),
            patch("routers.voice_quiz._title", return_value="Informational interviews"),
            patch("routers.voice_quiz.append_tutor_exchange", side_effect=lambda *args, **kw: self.saved.append((args, kw)) or {"id": "s"}),
            patch("routers.voice_quiz.grade_written_answer", self.grade),
            patch("routers.voice_quiz.require"), patch("routers.voice_quiz.record"),
            patch("services.tutor_crisis.log_crisis_reply"),
        ]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def turn(self, **body):
        limiter.reset()
        payload = {"guide_id": GUIDE, "kind": "answer", "heard": "a career conversation", "concept": 0, "next_concept": 2, "number": 1, "total": 2}
        return self.client.post("/tutor/voice-quiz/turn", headers=AUTH, json={**payload, **body})


class Start(Base):
    def test_questions_are_the_guides_own_askable_ones_without_choices_wording(self):
        order = voice_quiz.order_for(QUESTIONS, 8, random.Random(1))
        self.assertEqual(sorted(order), [0, 2])  # 1 needs its choices on screen, 3 has no answer

    def test_start_says_the_first_question_and_saves_both_sides(self):
        response = self.client.post("/tutor/voice-quiz/start", headers=AUTH, json={"guide_id": GUIDE, "heard": "Quiz me on informational interviews"})
        data = response.json()
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(sorted(data["order"]), [0, 2])
        self.assertIn("Question 1.", data["say"])
        self.assertIn(QUESTIONS[data["order"][0]]["question"], data["say"])
        self.assertNotIn("A career conversation", data["say"])  # the answer is never read with the question
        (args, _), = self.saved
        self.assertEqual(args[1:3], ("Quiz me on informational interviews", data["say"]))


class Turns(Base):
    def test_an_answer_is_marked_by_meaning_saved_and_followed_by_the_next_question(self):
        data = self.turn().json()
        self.assertFalse(data["crisis"])
        self.assertEqual(data["credit"], 1.0)
        self.assertTrue(data["say"].startswith("Right. You named the purpose. Question 2. Who should you thank"))
        self.grade.assert_called_once_with("What is an informational interview?", "A career conversation", "a career conversation")
        (args, _), = self.saved
        self.assertEqual(args[1:3], ("a career conversation", data["say"]))  # both sides of the exchange

    def test_a_wrong_answer_says_why_and_the_right_answer(self):
        self.grade.return_value = {"credit": 0.0, "explanation": "It is not about a job."}
        say = self.turn(heard="a job offer").json()["say"]
        self.assertTrue(say.startswith("Not quite. It is not about a job. The answer: A career conversation."))

    def test_the_last_question_gives_the_score_and_offers_a_summary(self):
        say = self.turn(next_concept=None, number=2, total=2, results=[{"concept": 2, "credit": 0.5}]).json()["say"]
        self.assertIn("That was the last question. You got 1 of 2 right, and 1 partly right.", say)
        self.assertIn("Want a quick summary", say)

    def test_skip_stop_repeat_summary_decline(self):
        self.assertIn("Skipped. The answer: A career conversation.", self.turn(kind="skip", heard="skip").json()["say"])
        self.grade.assert_not_called()
        self.assertTrue(self.turn(kind="repeat", heard="repeat that").json()["say"].startswith("Again. What is an informational interview?"))
        stop = self.turn(kind="stop", heard="stop", results=[{"concept": 0, "credit": 1}]).json()["say"]
        self.assertIn("You got 1 of 1 right.", stop)
        summary = self.turn(kind="summary", heard="yes", results=[{"concept": 2, "credit": 0}]).json()["say"]
        self.assertIn("Who should you thank afterwards? The answer: The person you met.", summary)
        self.assertIn("everything", self.turn(kind="summary", heard="yes", results=[{"concept": 0, "credit": 1}]).json()["say"])
        self.assertIn("Ask me anything", self.turn(kind="decline", heard="no thanks").json()["say"])
        self.assertEqual(len(self.saved), 6)  # every turn saved both sides


class Crisis(Base):
    def test_a_crisis_turn_is_screened_before_anything_else_grades_nothing_and_is_saved_as_the_supportive_reply(self):
        with patch("routers.voice_quiz._questions", side_effect=AssertionError("looked up on a crisis turn")):
            for kind in ("answer", "skip", "stop", "summary", "decline"):
                self.saved.clear()
                data = self.turn(kind=kind, heard="I want to kill myself").json()
                self.assertTrue(data["crisis"])
                self.assertEqual(data["say"], tutor_crisis.CRISIS_TEXT)
                self.assertIn("988", data["say"])
        self.grade.assert_not_called()
        (args, kwargs), = self.saved
        self.assertEqual(args[1:3], ("I want to kill myself", tutor_crisis.CRISIS_TEXT))
        self.assertTrue(kwargs.get("crisis") or args[-1] is True)

    def test_the_soft_phrase_layer_runs_too(self):
        with patch.object(tutor_crisis, "_ask", return_value='{"first_person_crisis": true}'):
            self.assertTrue(self.turn(heard="no one would miss me").json()["crisis"])
        self.grade.assert_not_called()

    def test_an_ordinary_answer_is_not_a_crisis(self):
        self.assertFalse(self.turn(heard="this exam is killing me lol, it is a career conversation").json()["crisis"])


class SavedTranscript(unittest.TestCase):
    def test_the_exchange_is_two_messages_in_the_live_conversation(self):
        from services import tutor_sessions
        row = {"id": "s", "messages": [{"role": "user", "text": "hi"}], "status": "idle", "updated_at": "t"}
        db = MagicMock()
        db.table.return_value.update.return_value.eq.return_value.eq.return_value.eq.return_value.execute.return_value.data = [{"id": "s"}]
        with patch.object(tutor_sessions, "get_or_create_tutor_session", return_value=row), patch.object(tutor_sessions, "get_supabase", return_value=db):
            self.assertIsNotNone(tutor_sessions.append_tutor_exchange("u1", "my answer", "Right.", crisis=True))
        sent = db.table.return_value.update.call_args[0][0]["messages"]
        self.assertEqual(sent[1:], [{"role": "user", "text": "my answer"}, {"role": "ai", "text": "Right.", "crisis": True}])

    def test_a_busy_tutor_saves_nothing(self):
        from services import tutor_sessions
        row = {"id": "s", "messages": [], "status": "running", "run_started_at": "now"}
        with patch.object(tutor_sessions, "get_or_create_tutor_session", return_value=row), \
                patch.object(tutor_sessions, "_run_is_stale", return_value=False), patch.object(tutor_sessions, "get_supabase") as db:
            self.assertIsNone(tutor_sessions.append_tutor_exchange("u1", "a", "b"))
        db.assert_not_called()


if __name__ == "__main__":
    unittest.main()
