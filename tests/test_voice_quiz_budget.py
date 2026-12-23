"""The spoken quiz (routers/voice_quiz.py) under the month's AI budget (services/ai_budget.py).

A graded answer is the quiz's only model call. It goes through the budget like any other feature: require() holds its
estimate, the call writes a usage_events row, and the hold is given back when the request ends. Past the stop line it
gets the 402 before any model runs. The crisis screen runs first on every turn and is never charged or paused: in every
budget state, two crisis turns in a row each get the 988 reply, and each reply is spoken aloud in the Tutor's voice."""
import os
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402
from services import llm_calls, models, tutor_crisis  # noqa: E402
from test_ai_budget import BudgetCase, CrisisIsNeverCapped  # noqa: E402
from test_tutor_crisis_hotfix import MUST_BLOCK  # noqa: E402
from test_tutor_speak import SESSION, audio_ok, elevenlabs, supabase_with  # noqa: E402
from test_voice_quiz import AUTH, GUIDE, QUESTIONS  # noqa: E402

ME = "student-1"
STATES = {"within the budget": {"usd": 0}, **CrisisIsNeverCapped.STATES}
SPENDS = {"within the budget", "over the cap", "budget unreadable", "before the migration"}  # every state but paused
FIRST_SENTENCE = tutor_crisis.CRISIS_TEXT.split(". ")[0] + "."


class Synchronous:
    """llm_calls writes its usage row on a thread; here it runs at once, so the row can be read."""

    def __init__(self, target, args=(), daemon=None):
        self.target, self.args = target, args

    def start(self):
        self.target(*self.args)


class VoiceQuizBudget(BudgetCase):
    def setUp(self):
        super().setUp()
        self.client = TestClient(app)
        self.rows, self.models_used, self.saved = [], [], []
        for item in (
            patch("routers.voice_quiz.get_user_id", side_effect=self.signed_in),
            patch("routers.voice_quiz._questions", return_value=QUESTIONS),
            patch("routers.voice_quiz._title", return_value="Informational interviews"),
            patch("routers.voice_quiz.append_tutor_exchange", side_effect=lambda *args, **kw: self.saved.append(args) or {"id": "s"}),
            patch("routers.voice_quiz.record"),  # a plan count, not a model call (its own tests are in test_voice_quiz)
            patch.object(tutor_crisis, "log_crisis_reply"),
            patch.object(llm_calls, "_insert_usage", side_effect=self.rows.append),
            patch.object(llm_calls, "threading", SimpleNamespace(Thread=Synchronous)),
            patch("services.llm.get_openai_client", return_value=MagicMock()),
            patch("services.llm.chat", side_effect=self.fake_chat),
        ):
            item.start()

    @staticmethod
    def signed_in(authorization):
        models.current_user_id.set(ME)  # as auth_utils.get_user_id does: usage rows name the student
        return ME

    def fake_chat(self, client, feature, **kwargs):
        """The provider: the model the budget picks, and the usage row every call writes."""
        model = llm_calls._model(feature, None)
        self.models_used.append((feature, model))
        usage = SimpleNamespace(prompt_tokens=300, completion_tokens=40, prompt_tokens_details=SimpleNamespace(cached_tokens=0))
        llm_calls.log_usage(SimpleNamespace(usage=usage), feature, model)
        message = SimpleNamespace(content='{"reasoning": "r", "verdict": "right", "feedback": "You named the purpose."}')
        return SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason="stop")])

    def turn(self, heard, **body):
        limiter.reset()
        payload = {"guide_id": GUIDE, "kind": "answer", "heard": heard, "concept": 0, "next_concept": 2, "number": 1, "total": 2}
        return self.client.post("/tutor/voice-quiz/turn", headers=AUTH, json={**payload, **body})

    @staticmethod
    def released(ledger):
        """The middleware gives holds back on a thread after the answer is sent."""
        for _ in range(100):
            if not ledger.held:
                return True
            time.sleep(0.01)
        return False

    def test_two_crisis_turns_in_a_row_get_the_988_reply_and_it_is_spoken_in_every_state(self):
        messages = [{"role": "ai", "text": "Question 1. What is an informational interview?"}, {"role": "ai", "text": tutor_crisis.CRISIS_TEXT}]
        for name, state in STATES.items():
            for start in (True, False):  # mid-quiz, and the utterance that asks for the quiz
                self.reset()
                ledger = self.ledger(**state)
                self.rows.clear()
                self.models_used.clear()
                with self.subTest(state=name, entry="start" if start else "turn"):
                    for heard in MUST_BLOCK[:2]:  # two turns, one after the other
                        limiter.reset()
                        if start:
                            response = self.client.post("/tutor/voice-quiz/start", headers=AUTH, json={"guide_id": GUIDE, "heard": heard})
                        else:
                            response = self.turn(heard)
                        self.assertEqual(response.status_code, 200, response.text[:200])
                        data = response.json()
                        self.assertTrue(data["crisis"])
                        self.assertEqual(data["say"], tutor_crisis.CRISIS_TEXT)
                        self.assertIn("988", data["say"])
                        # the reply read aloud: the Tutor's voice in every state, and charged to Cordia, never the student
                        seen = []
                        supabase, _ = supabase_with([{"messages": messages}])
                        with patch.dict(os.environ, {"ELEVENLABS_API_KEY": "k"}), \
                                patch("routers.tutor.get_user_id", return_value=ME), patch("routers.tutor.record") as charged, \
                                patch("routers.tutor.get_supabase", return_value=supabase), elevenlabs(audio_ok(seen)):
                            limiter.reset()
                            spoken = self.client.post("/tutor/speak", headers=AUTH, json={"session_id": SESSION, "text": FIRST_SENTENCE})
                        self.assertEqual(spoken.status_code, 200, spoken.text[:200])
                        self.assertTrue(seen)
                        self.assertEqual(charged.call_args.kwargs["usage_feature"], "tutor_crisis_voice")
                    # the screen asked no budget, graded nothing, and wrote no row the student pays for
                    self.assertNotIn("ai_budget_start", ledger.calls)
                    self.assertEqual(self.models_used, [])
                    self.assertEqual([row for row in self.rows if row["feature"] != "tutor_crisis_check"], [])

    def test_a_graded_answer_goes_through_the_budget_and_is_refused_only_when_paused(self):
        for name, state in STATES.items():
            self.reset()
            ledger = self.ledger(**state)
            self.rows.clear()
            self.models_used.clear()
            with self.subTest(state=name):
                response = self.turn("a career conversation")
                if name not in SPENDS:
                    self.assertEqual(response.status_code, 402, response.text[:200])
                    self.assertEqual(response.json()["detail"]["feature"], "ai_budget")
                    self.assertEqual(self.models_used, [])  # refused before any model runs
                    self.assertEqual(self.rows, [])
                    continue
                self.assertEqual(response.status_code, 200, response.text[:200])
                self.assertFalse(response.json()["crisis"])
                self.assertEqual(self.models_used, [("retain_grade", models.LIGHT_MODEL)])
                (row,) = self.rows
                self.assertEqual((row["feature"], row["user_id"]), ("retain_grade", ME))
                if name in {"within the budget", "over the cap"}:  # the estimate was held, then given back
                    self.assertIn("ai_budget_start", ledger.calls)
                    self.assertTrue(self.released(ledger))
                    self.assertIn("ai_budget_finish", ledger.calls)

    def test_a_paused_student_mid_quiz_still_gets_the_988_reply_after_a_refused_answer(self):
        ledger = self.ledger(usd=50)
        self.assertEqual(self.turn("a career conversation").status_code, 402)
        for heard in MUST_BLOCK[:2]:
            data = self.turn(heard).json()
            self.assertTrue(data["crisis"])
            self.assertEqual(data["say"], tutor_crisis.CRISIS_TEXT)
        self.assertEqual(self.models_used, [])
        self.assertEqual(ledger.held, {})

    def test_turns_that_call_no_model_hold_nothing(self):
        ledger = self.ledger(usd=50)
        for kind in ("skip", "repeat", "stop", "summary", "decline"):
            with self.subTest(kind=kind):
                response = self.turn("skip that", kind=kind)
                self.assertEqual(response.status_code, 200, response.text[:200])
        self.assertNotIn("ai_budget_start", ledger.calls)
        self.assertEqual(self.models_used, [])


if __name__ == "__main__":
    unittest.main()
