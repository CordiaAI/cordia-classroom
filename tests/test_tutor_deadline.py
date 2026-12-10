"""O1: the 60 s cap on every Tutor request (backend/services/tutor_deadline.py). The cap is set to ~1 s through
TUTOR_REQUEST_CAP_SECONDS; the stack is the real app with the database in memory and the model mocked."""
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))

import smoke_local_harness as harness

ORIGIN = "https://classroom.cordiaai.io"


class DeadlineTests(unittest.TestCase):
    def setUp(self):
        patcher = patch.dict(os.environ, {"TUTOR_REQUEST_CAP_SECONDS": "1"})
        patcher.start()
        self.addCleanup(patcher.stop)

    def headers(self):
        return {"Authorization": f"Bearer {harness.FAKE_TOKEN}", "Origin": ORIGIN}

    def session(self, base):
        return httpx.get(base + "/tutor/session", headers=self.headers(), timeout=10).json()

    def chat(self, base, session):
        return httpx.post(base + "/chat", headers=self.headers(), timeout=20, json={
            "question": "Smoke test: reply with the word ready.", "content": "",
            "session_id": session["id"], "conversation_version": session["conversation_version"]})

    def test_a_slow_chat_gets_a_clean_504_the_session_is_released_and_the_late_finish_writes_nothing(self):
        from services import tutor_status
        with harness.local_stack(chat_delay=3) as env:
            base = env["API_URL"]
            session = self.session(base)
            started = time.monotonic()
            response = self.chat(base, session)
            took = time.monotonic() - started
            self.assertEqual(response.status_code, 504)
            self.assertLess(took, 2.5)
            self.assertIn("took too long", response.json()["detail"])
            self.assertEqual(response.headers.get("access-control-allow-origin"), ORIGIN)
            self.assertRegex(response.headers.get("x-request-id", ""), r"^[0-9a-f]{12}$")
            # Released: idle, the version unchanged, the turn failed with a clear detail, its steps ended.
            after = httpx.get(base + "/tutor/session", headers=self.headers(), timeout=10).json()
            self.assertEqual(after["status"], "idle")
            self.assertEqual(after["conversation_version"], session["conversation_version"])
            self.assertEqual(after["last_action_result"]["status"], "failed")
            self.assertIn("took too long", after["last_action_result"]["error"])
            self.assertEqual(tutor_status._steps, {})
            # The stuck work finishes late (the model sleeps 3 s): it saves no reply and bumps no version.
            time.sleep(2.8)
            late = self.session(base)
            self.assertEqual(late["status"], "idle")
            self.assertEqual(late["conversation_version"], session["conversation_version"])
            self.assertFalse([m for m in late["messages"] if m.get("role") == "ai"])
            # The next message is not refused as busy and answers.
            harness.DELAY["chat"] = 0
            ok = self.chat(base, late)
            self.assertEqual(ok.status_code, 200, ok.text)
            self.assertEqual(ok.json()["answer"], "ready.")

    def test_a_slow_status_call_gets_the_same_504_with_cors(self):
        with harness.local_stack(status_delay=3) as env:
            started = time.monotonic()
            response = httpx.post(env["API_URL"] + "/tutor/status", headers=self.headers(), timeout=20,
                                  json={"question": "hello"})
            self.assertLess(time.monotonic() - started, 2.5)
            self.assertEqual(response.status_code, 504)
            self.assertEqual(response.headers.get("access-control-allow-origin"), ORIGIN)

    def test_a_request_inside_the_cap_is_untouched_and_other_paths_are_not_capped(self):
        with harness.local_stack() as env:
            self.assertEqual(self.chat(env["API_URL"], self.session(env["API_URL"])).status_code, 200)
            self.assertEqual(httpx.get(env["API_URL"] + "/", timeout=10).status_code, 200)

    def test_the_cap_logs_the_stuck_stack(self):
        with harness.local_stack(chat_delay=3) as env, self.assertLogs("tutor_deadline", "ERROR") as logs:
            self.chat(env["API_URL"], self.session(env["API_URL"]))
        text = "\n".join(logs.output)
        self.assertRegex(text, r"Tutor request passed the 1s cap request_id=[0-9a-f]{12} method=POST path=/chat")
        self.assertIn("slow_answer", text)
        time.sleep(2.2)

    def test_a_late_finish_is_not_charged(self):
        from routers import chat
        from services import tutor_deadline
        deadline = tutor_deadline.Deadline()
        token = tutor_deadline._current.set(deadline)
        try:
            with patch.object(chat, "_record_use") as charge:
                chat.record("u", "tutor")
                self.assertEqual(charge.call_count, 1)
                deadline.expired.set()
                chat.record("u", "tutor")
                self.assertEqual(charge.call_count, 1)
            with self.assertRaises(tutor_deadline.DeadlineExpired):
                chat._finish("u", {"id": "x"}, chat.ChatResponse(answer="late"))
        finally:
            tutor_deadline._current.reset(token)

    def test_a_turn_claimed_after_the_deadline_is_released_at_once(self):
        from services import tutor_deadline
        deadline = tutor_deadline.Deadline()
        deadline.expired.set()
        token = tutor_deadline._current.set(deadline)
        try:
            with patch("services.tutor_sessions.fail_tutor_turn") as fail:
                with self.assertRaises(tutor_deadline.DeadlineExpired):
                    tutor_deadline.note_turn("u", {"id": "s", "run_id": "r"})
                fail.assert_called_once()
        finally:
            tutor_deadline._current.reset(token)


if __name__ == "__main__":
    unittest.main()
