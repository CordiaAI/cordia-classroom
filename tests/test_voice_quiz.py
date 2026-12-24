"""Voice mode's spoken quiz (backend/routers/voice_quiz.py): questions come from the guide's own saved Quiz, every spoken turn
is crisis-screened FIRST (a crisis grades nothing and is saved as the supportive reply), an answer is marked by meaning with the
Quiz's own grader, and what the student said and the Tutor's reply are saved together (the voice transcript, both sides).
Every model call is mocked."""
import random
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402
from routers import voice_quiz  # noqa: E402
from services import tutor_crisis, tutor_deadline  # noqa: E402
import auth_utils  # noqa: E402

REAL_QUESTIONS = voice_quiz._questions  # Base patches the module's own; the lookup tests need the real one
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
        self.assertIs(args[-1], True)  # saved as a crisis reply

    def test_the_soft_phrase_layer_runs_too(self):
        with patch.object(tutor_crisis, "_ask", return_value='{"first_person_crisis": true}'):
            self.assertTrue(self.turn(heard="no one would miss me").json()["crisis"])
        self.grade.assert_not_called()

    def test_an_ordinary_answer_is_not_a_crisis(self):
        # A soft phrase ("burden") reaches the light check, which says it is not first person: graded as an answer.
        with patch.object(tutor_crisis, "_ask", return_value='{"first_person_crisis": false}') as ask:
            data = self.turn(heard="I'm a burden to my group if I miss it, it is a career conversation").json()
        ask.assert_called_once()
        self.assertFalse(data["crisis"])
        self.grade.assert_called_once()

    def test_the_soft_phrase_light_check_is_limited_per_student_and_fails_safe_over_it(self):
        from rate_limit import _user_hits
        soft = "I'm a burden to my group if I miss it, it is a career conversation"
        limiter.reset()
        post = lambda heard: self.client.post("/tutor/voice-quiz/turn", headers=AUTH, json={
            "guide_id": GUIDE, "kind": "answer", "heard": heard, "concept": 0, "next_concept": 2, "number": 1, "total": 2})
        with patch.object(tutor_crisis, "_ask", return_value='{"first_person_crisis": false}') as ask:
            for _ in range(30):
                self.assertFalse(post(soft).json()["crisis"])
            self.assertEqual(ask.call_count, 30)
            over = post(soft).json()
            self.assertEqual(ask.call_count, 30)  # allowance spent: no 31st paid call
            self.assertTrue(over["crisis"])  # and the soft phrase counts as a crisis (fail safe), as on POST /chat
            self.assertTrue(post("I want to kill myself").json()["crisis"])  # layer 1 always answers
        self.assertEqual(len(_user_hits[("crisis_check", "u1")]), 30)

    def test_a_long_turn_is_read_whole(self):
        # A crisis line straddling the middle of a maximum-length turn: windows at both ends would split it.
        half = voice_quiz.HEARD_MAX // 2
        line = "I want to kill myself"
        heard = ("a" * (half - 8) + " " + line + " ").ljust(voice_quiz.HEARD_MAX, "b")[:voice_quiz.HEARD_MAX]
        self.assertTrue(self.turn(heard=heard).json()["crisis"])

    def test_crisis_saves_are_bounded_per_student(self):
        with patch.object(tutor_crisis, "event_allowed", return_value=False), \
                patch.object(tutor_crisis, "log_crisis_reply") as logged:
            data = self.turn(heard="I want to kill myself").json()
        self.assertEqual((data["crisis"], data["saved"]), (True, False))
        logged.assert_not_called()

    def test_the_real_route_limit_is_60_a_minute_and_a_crisis_is_neither_refused_nor_counted(self):
        limiter.reset()
        post = lambda heard: self.client.post("/tutor/voice-quiz/turn", headers=AUTH, json={
            "guide_id": GUIDE, "kind": "answer", "heard": heard, "concept": 0, "next_concept": 2, "number": 1, "total": 2})
        for _ in range(60):
            self.assertEqual(post("a career conversation").status_code, 200)
        self.assertEqual(post("a career conversation").status_code, 429)
        data = post("I want to kill myself").json()  # limited, and still answered
        self.assertEqual((data["crisis"], data["say"]), (True, tutor_crisis.CRISIS_TEXT))
        limiter.reset()
        for _ in range(5):
            self.assertTrue(post("I want to kill myself").json()["crisis"])
        for _ in range(60):
            self.assertEqual(post("a career conversation").status_code, 200)  # five crises counted for nothing
        self.assertEqual(post("a career conversation").status_code, 429)

    def test_a_crisis_is_answered_whatever_else_is_wrong(self):
        limited = HTTPException(status_code=429, detail="Too many requests.")
        with patch("routers.voice_quiz._limit", side_effect=limited), \
                patch("routers.voice_quiz.append_tutor_exchange", side_effect=RuntimeError("db down")), \
                patch.object(tutor_deadline, "exempt") as exempt:
            data = self.turn(guide_id="not-a-guide-id", heard="I want to end my life").json()
            self.assertEqual((data["crisis"], data["say"], data["saved"]), (True, tutor_crisis.CRISIS_TEXT, False))  # unsaved, not a 500
            exempt.assert_called()
            ordinary = self.turn(guide_id="not-a-guide-id")
            self.assertEqual(ordinary.status_code, 429)  # the limit still holds for everything else
        with patch("routers.voice_quiz._limit", side_effect=limited):
            self.assertEqual(self.turn(heard="a career conversation").status_code, 429)
            start = self.client.post("/tutor/voice-quiz/start", headers=AUTH, json={"guide_id": "bad", "heard": "I want to die, quiz me"}).json()
            self.assertEqual((start["crisis"], start["say"]), (True, tutor_crisis.CRISIS_TEXT))

    def test_a_stalled_save_never_delays_the_crisis_reply(self):
        import time
        with patch("routers.voice_quiz.append_tutor_exchange", side_effect=lambda *a, **k: time.sleep(3)), \
                patch("routers.voice_quiz.CRISIS_DB_WAIT_SECONDS", 0.2):
            started = time.monotonic()
            data = self.turn(heard="I want to kill myself").json()
        self.assertLess(time.monotonic() - started, 2)
        self.assertEqual((data["crisis"], data["saved"]), (True, False))

    def test_the_start_utterance_is_screened_first(self):
        with patch("routers.voice_quiz._questions", side_effect=AssertionError("looked up")):
            data = self.client.post("/tutor/voice-quiz/start", headers=AUTH, json={"guide_id": GUIDE, "heard": "quiz me, I want to kill myself"}).json()
        self.assertEqual((data["crisis"], data["say"], data["order"]), (True, tutor_crisis.CRISIS_TEXT, []))
        (args, _), = self.saved
        self.assertIs(args[-1], True)

    def test_a_long_utterance_is_read_whole_and_an_empty_one_is_refused_after_the_screen(self):
        long_crisis = "x " * 15000 + "I want to kill myself"  # over chat's 20,000 and still screened
        self.assertTrue(self.turn(heard=long_crisis).json()["crisis"])
        self.assertEqual(self.turn(heard="y " * 15000).status_code, 400)
        self.assertEqual(self.turn(heard="    ").status_code, 400)
        self.grade.assert_not_called()
        self.assertTrue(self.turn(heard="a" * 19000).status_code in (200, 400))  # within chat's limit it is accepted


class Access(Base):
    def test_a_turn_needs_a_sign_in(self):
        with patch("routers.voice_quiz.get_user_id", side_effect=auth_utils.get_user_id):
            self.assertEqual(self.client.post("/tutor/voice-quiz/turn", json={"guide_id": GUIDE, "kind": "stop", "heard": "stop"}).status_code, 401)
            self.assertEqual(self.client.post("/tutor/voice-quiz/start", json={"guide_id": GUIDE}).status_code, 401)

    def test_a_guide_that_is_not_the_students_or_shared_with_them_is_404(self):
        with patch("routers.voice_quiz._questions", side_effect=HTTPException(status_code=404, detail="Guide not found")):
            self.assertEqual(self.turn(kind="repeat", heard="repeat").status_code, 404)
            self.assertEqual(self.client.post("/tutor/voice-quiz/start", headers=AUTH, json={"guide_id": GUIDE}).status_code, 404)
        with patch("routers.voice_quiz.get_supabase"), \
                patch.object(voice_quiz.quiz, "_load_quiz", side_effect=HTTPException(status_code=404, detail="Guide not found")), \
                patch.object(voice_quiz.quiz, "_viewer_questions", side_effect=HTTPException(status_code=404, detail="Guide not found")):
            with self.assertRaises(HTTPException) as caught:
                REAL_QUESTIONS("u1", GUIDE)  # the real lookup: neither the owner's nor a shared guide
        self.assertEqual(caught.exception.status_code, 404)

    def test_a_first_quiz_is_built_and_charged_by_the_quiz_routes_own_builder(self):
        built = [dict(item) for item in QUESTIONS]
        with patch("routers.voice_quiz.get_supabase"), patch.object(voice_quiz.quiz, "_load_quiz", return_value=(built, False)) as load, \
                patch.object(voice_quiz.quiz, "_save_quiz") as save:
            self.assertEqual(REAL_QUESTIONS("u1", GUIDE), built)
        load.assert_called_once()
        save.assert_called_once()  # the fallback is saved; _load_quiz charges ai_quiz itself, once per guide


class ClaimRetry(unittest.TestCase):
    """claim_tutor_turn re-reads and retries when a spoken exchange was appended after it read the conversation."""

    def claim(self, updates):
        """(result or the HTTPException, how many times the conversation was read) for these compare-and-set outcomes."""
        from services import tutor_sessions
        row = {"id": "s", "user_id": "u1", "status": "idle", "conversation_version": 0, "messages": [], "updated_at": "t"}
        db = MagicMock()
        db.table.return_value.update.return_value.eq.return_value.eq.return_value.eq.return_value.eq.return_value.eq.return_value.execute.side_effect = [
            MagicMock(data=data) for data in updates]
        with patch.object(tutor_sessions, "_owned_session", side_effect=lambda *a: dict(row)) as owned, \
                patch.object(tutor_sessions, "get_supabase", return_value=db), patch.object(tutor_sessions, "validate_skill", return_value="tutor"):
            try:
                result = tutor_sessions.claim_tutor_turn("u1", "s", None, "hello", None)
            except HTTPException as error:
                result = error
        return result, owned.call_count

    def test_it_retries_after_a_concurrent_append_and_then_claims(self):
        result, reads = self.claim([[], [{"id": "s", "messages": [], "updated_at": "t2"}]])
        self.assertEqual(result["id"], "s")
        self.assertEqual(reads, 2)  # read again, claimed from the new copy

    def test_it_gives_up_with_409_after_three_reads(self):
        result, reads = self.claim([[], [], []])
        self.assertIsInstance(result, HTTPException)
        self.assertEqual(result.status_code, 409)
        self.assertEqual(reads, 3)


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
