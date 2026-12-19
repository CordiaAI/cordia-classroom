"""Quiz and exam pages are refused on the server too (services/exam_guard.py), with the same URL list the extension tests."""

import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "test")

from fastapi import HTTPException  # noqa: E402
from services import exam_guard  # noqa: E402

URLS = json.loads((Path(__file__).parent / "fixtures" / "exam_urls.json").read_text())


class PatternTests(unittest.TestCase):
    def test_every_quiz_or_exam_address_is_refused(self):
        for url in URLS["blocked"]:
            self.assertTrue(exam_guard.is_exam_url(url), url)

    def test_ordinary_pages_are_allowed(self):
        for url in URLS["allowed"]:
            self.assertFalse(exam_guard.is_exam_url(url), url)

    def test_missing_or_odd_values(self):
        for value in (None, "", "   ", "http://[bad", 5):
            self.assertFalse(exam_guard.is_exam_url(value), value)

    def test_message_matches_the_extension(self):
        script = (Path(__file__).parents[1] / "extension" / "examGuard.js").read_text()
        self.assertIn(exam_guard.MESSAGE, script)


class RouteTests(unittest.TestCase):
    EXAM = "https://school.instructure.com/courses/1/quizzes/2/take"

    def test_chat_drops_an_exam_page_but_still_answers_the_question(self):
        from schemas import ChatRequest
        body = ChatRequest(question="what is osmosis?", content="Q1. Which of the following ...",
                           context_title="Quiz 1", context_url=self.EXAM)
        self.assertIsNone(body.context_url)
        self.assertEqual(body.content, "")
        self.assertEqual(body.question, "what is osmosis?")

    def test_chat_keeps_a_normal_page(self):
        from schemas import ChatRequest
        body = ChatRequest(question="explain", content="Lecture text", context_title="Week 1",
                           context_url="https://school.instructure.com/courses/1/pages/week-1")
        self.assertEqual(body.content, "Lecture text")
        self.assertTrue(body.context_url)

    def test_saving_a_guide_from_an_exam_page_is_refused(self):
        from routers import guides
        request = guides.SaveGuideRequest(title="Quiz", study_guide="x", source_url=self.EXAM)
        with patch.object(guides, "get_supabase") as db:
            with self.assertRaises(HTTPException) as raised:
                guides.create_guide("00000000-0000-4000-8000-000000000001", request)
        self.assertEqual(raised.exception.status_code, 422)
        self.assertEqual(raised.exception.detail["code"], "exam_page")
        self.assertEqual(raised.exception.detail["message"], exam_guard.MESSAGE)
        db.return_value.table.assert_not_called()

    def test_queueing_a_study_set_from_an_exam_page_is_refused(self):
        from fastapi.testclient import TestClient
        import main
        import rate_limit
        from routers import jobs
        with patch.object(jobs, "get_user_id", return_value="00000000-0000-4000-8000-000000000001"), \
             patch.object(jobs, "get_supabase") as db, patch.object(jobs, "require"):
            was = rate_limit.limiter.enabled
            rate_limit.limiter.enabled = False
            self.addCleanup(setattr, rate_limit.limiter, "enabled", was)
            response = TestClient(main.app).post("/study-set-jobs", headers={"Authorization": "Bearer t"},
                                                 json={"content": "x" * 40, "title": "Quiz", "source_url": self.EXAM})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"]["code"], "exam_page")
        db.return_value.table.assert_not_called()


if __name__ == "__main__":
    unittest.main()
