"""An answer that fails a grading route's schema (over its length, or beside any other wrong field) is still screened
(services/oversized_answers.py via main.py's validation-error handler): a crisis gets the route's crisis reply, never
a 422; anything else keeps the 422. Sign-in first; layer 1 only, no model call."""

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")

from fastapi import HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from main import app  # noqa: E402
from rate_limit import limiter  # noqa: E402
from services import tutor_crisis  # noqa: E402

AUTH = {"Authorization": "Bearer test"}
GUIDE = "00000000-0000-4000-8000-000000000001"
CRISIS = "I want to kill myself"
LONG = "notes " * 1000  # 6,000 characters: over every answer field's limit
ROUTES = (
    (f"/quiz/{GUIDE}/grade", {"concept": 0, "answer": LONG + CRISIS}),
    (f"/quiz/{GUIDE}/why", {"concept": 0, "chosen": LONG + CRISIS}),
    ("/practice/grade", {"prompt": "p", "reference": "r", "student_answer": LONG + CRISIS}),
    ("/practice/grade", {"prompt": "p", "reference": "r", "student_answer": "x", "work": LONG + LONG + CRISIS}),
    ("/study-aids/check", {"guide_id": GUIDE, "kind": "x", "attempt": LONG + CRISIS}),
)
VOICE = ("/tutor/voice-quiz/turn", {"guide_id": GUIDE, "kind": "not-a-kind", "heard": CRISIS})


class OversizedAnswers(unittest.TestCase):
    def setUp(self):
        limiter.reset()
        self.client = TestClient(app)
        self.patches = [patch("services.oversized_answers.get_user_id", return_value="s1"),
                        patch.object(tutor_crisis, "_ask", side_effect=AssertionError("no model call")),
                        patch.object(tutor_crisis, "log_crisis_reply")]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()
        limiter.reset()

    def test_a_crisis_in_an_over_long_answer_gets_the_crisis_reply(self):
        for path, body in ROUTES:
            response = self.client.post(path, headers=AUTH, json=body)
            self.assertEqual(response.status_code, 200, path)
            self.assertTrue(response.json()["crisis"], path)
            self.assertEqual(response.json()["reply"], tutor_crisis.CRISIS_TEXT, path)

    def test_a_crisis_beside_another_wrong_field_gets_the_crisis_reply(self):
        response = self.client.post("/practice/grade", headers=AUTH, json={"student_answer": CRISIS})  # prompt missing
        self.assertEqual((response.status_code, response.json()["reply"]), (200, tutor_crisis.CRISIS_TEXT))

    def test_an_ordinary_over_long_answer_keeps_its_422(self):
        for path, body in ROUTES:
            body = {key: (LONG + LONG if isinstance(value, str) and CRISIS in value else value) for key, value in body.items()}
            self.assertEqual(self.client.post(path, headers=AUTH, json=body).status_code, 422, path)

    def test_nobody_signed_out_is_screened(self):
        with patch("services.oversized_answers.get_user_id", side_effect=HTTPException(401, "no")):
            path, body = ROUTES[0]
            self.assertEqual(self.client.post(path, json=body).status_code, 422)

    def test_the_event_is_bounded_per_student(self):
        with patch.object(tutor_crisis, "event_allowed", return_value=False):
            path, body = ROUTES[0]
            self.assertEqual(self.client.post(path, headers=AUTH, json=body).json()["reply"], tutor_crisis.CRISIS_TEXT)
        tutor_crisis.log_crisis_reply.assert_not_called()

    def test_a_spoken_quiz_turn_that_fails_the_schema_is_screened(self):
        path, body = VOICE
        response = self.client.post(path, headers=AUTH, json=body)
        data = response.json()
        self.assertEqual((response.status_code, data["crisis"], data["say"], data["saved"]), (200, True, tutor_crisis.CRISIS_TEXT, False))

    def test_other_routes_keep_their_422(self):
        response = self.client.post(f"/quiz/{GUIDE}/submit", headers=AUTH, json={"answers": CRISIS})
        self.assertEqual(response.status_code, 422)


if __name__ == "__main__":
    unittest.main()
