"""O1: the 60 s cap on every Tutor request (backend/services/tutor_deadline.py). The cap is set to ~1 s through
TUTOR_REQUEST_CAP_SECONDS; the stack is the real app with the database in memory and the model mocked."""
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))

import smoke_local_harness as harness

import main
from services import tutor_deadline

ORIGIN = "https://classroom.cordiaai.io"
WRITES = []


@main.app.get("/tutor/_o1/slow")
def _slow():
    time.sleep(2.5)
    tutor_deadline.raise_if_expired()
    WRITES.append("slow")
    return {"ok": True}


@main.app.get("/tutor/_o1/build")
def _build():
    tutor_deadline.allow_build()
    time.sleep(2.5)
    tutor_deadline.raise_if_expired()
    WRITES.append("build")
    return {"ok": True}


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

    def test_a_build_gets_the_longer_cap_and_a_plain_route_does_not(self):
        WRITES.clear()
        client = TestClient(main.app, raise_server_exceptions=False)
        with patch.dict(os.environ, {"TUTOR_BUILD_CAP_SECONDS": "5"}):
            self.assertEqual(client.get("/tutor/_o1/slow").status_code, 504)  # 1 s cap
            self.assertEqual(client.get("/tutor/_o1/build").status_code, 200)  # 5 s build cap
        time.sleep(2.0)  # the plain route's thread finishes late
        self.assertEqual(WRITES, ["build"])  # the late plain route wrote nothing

    def test_a_build_past_the_build_cap_gets_a_504_and_writes_nothing(self):
        WRITES.clear()
        client = TestClient(main.app, raise_server_exceptions=False)
        with patch.dict(os.environ, {"TUTOR_BUILD_CAP_SECONDS": "1.5"}):
            response = client.get("/tutor/_o1/build")
        self.assertEqual(response.status_code, 504)
        time.sleep(1.5)
        self.assertEqual(WRITES, [])

    def test_a_guide_build_that_passes_its_cap_inserts_and_charges_nothing(self):
        from unittest.mock import MagicMock
        from routers import chat
        db = MagicMock()
        material = chat.Material("some study text", {"type": "file", "title": "Notes"})

        def slow_build(*args):
            tutor_deadline._current.get().expired.set()  # the cap passes while the model works
            return "guide text", [{"front": "a", "back": "b"}]
        deadline = tutor_deadline.Deadline()
        token = tutor_deadline._current.set(deadline)
        try:
            with patch.object(chat, "get_supabase", return_value=db), patch.object(chat, "require"), \
                    patch.object(chat, "_record_use") as charge, \
                    patch.dict(chat.GUIDE_KINDS, {"guide": ("Study Guide", "Study guide", slow_build)}):
                with self.assertRaises(tutor_deadline.DeadlineExpired):
                    chat._create_guide("u", material, None, "guide")
        finally:
            tutor_deadline._current.reset(token)
        db.table.return_value.insert.assert_not_called()
        charge.assert_not_called()

    def test_a_crisis_exempted_at_the_last_moment_never_gets_the_504(self):
        """The cap looks passed, but an exemption lands just before the middleware takes the lock: it re-checks."""
        WRITES.clear()
        real = tutor_deadline.Deadline

        class Hook:
            def __init__(self, deadline):
                self.deadline, self.real_lock, self.fired = deadline, __import__("threading").Lock(), False

            def __enter__(self):
                if not self.fired and self.deadline.cap != float("inf"):
                    self.fired = True
                    self.deadline.cap = float("inf")  # exempt() finished an instant before this check
                return self.real_lock.__enter__()

            def __exit__(self, *args):
                return self.real_lock.__exit__(*args)

        class HookedDeadline(real):
            def __init__(self):
                super().__init__()
                self.lock = Hook(self)

        client = TestClient(main.app, raise_server_exceptions=False)
        with patch.object(tutor_deadline, "Deadline", HookedDeadline):
            response = client.get("/tutor/_o1/slow")  # sleeps 2.5 s; the 1 s cap is lifted at its last moment
        self.assertEqual(response.status_code, 200)

    def test_a_quiz_whose_cap_passes_during_its_model_call_saves_and_charges_nothing(self):
        from unittest.mock import MagicMock
        from routers import quiz
        deadline = tutor_deadline.Deadline()

        def model(*args, **kwargs):
            deadline.expired.set()  # the cap passes while the model works
            return MagicMock(choices=[MagicMock(message=MagicMock(
                content='{"items": [{"distractors": ["Cell growth", "Cell death", "Cell fusion"]}]}'))])
        token = tutor_deadline._current.set(deadline)
        try:
            with patch.object(quiz, "_guide_columns", return_value={"study_guide": "Q1: What is mitosis?\nA1: Cell division."}), \
                    patch.object(quiz, "remaining", return_value=5), patch.object(quiz, "get_openai_client"), \
                    patch.object(quiz, "chat", side_effect=model), \
                    patch.object(quiz, "_top_up", side_effect=lambda client, questions, others: questions), \
                    patch.object(quiz, "_save_quiz") as save, patch.object(quiz, "record") as charge:
                with self.assertRaises(tutor_deadline.DeadlineExpired):
                    quiz._load_quiz(MagicMock(), "g", "u")
        finally:
            tutor_deadline._current.reset(token)
        save.assert_not_called()
        charge.assert_not_called()

    def test_a_learn_build_that_passes_its_cap_restores_the_guide_and_clears_the_quiz_it_wrote(self):
        from unittest.mock import MagicMock
        from routers import chat, quiz
        db = MagicMock()
        guide = {"id": "g1"}
        source = chat.Material("text", {"type": "file", "title": "Notes"})
        deadline = tutor_deadline.Deadline()
        token = tutor_deadline._current.set(deadline)
        try:
            with patch.object(chat, "get_supabase", return_value=db), patch.object(chat, "require"), \
                    patch.object(chat, "_readiness", return_value={"study_guide": "old", "flashcards": []}), \
                    patch.object(chat, "_record_use") as charge, \
                    patch.object(quiz, "_guide_columns", side_effect=[{"quiz_questions": None},
                                                                      {"quiz_questions": [{"question": "written by the build"}]}]), \
                    patch.object(quiz, "_load_quiz", side_effect=tutor_deadline.DeadlineExpired()), \
                    patch.dict(chat.GUIDE_KINDS, {"guide": ("Study Guide", "Study guide", lambda *a: ("new", [{"front": "a", "back": "b"}]))}):
                with self.assertRaises(tutor_deadline.DeadlineExpired):
                    chat._build_on_guide("u", source, guide, "Building", None, None, opens="learn")
        finally:
            tutor_deadline._current.reset(token)
        updates = [c.args[0] for c in db.table.return_value.update.call_args_list]
        self.assertEqual(updates[0]["study_guide"], "new")
        self.assertEqual(updates[-1], {"study_guide": "old", "flashcards": [], "quiz_questions": None})
        charge.assert_not_called()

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


class CrisisIsNeverCappedTests(unittest.TestCase):
    """A crisis message always gets the full supportive reply: never a 504, never waiting on a stalled write."""

    def setUp(self):
        for patcher in (patch.dict(os.environ, {"TUTOR_REQUEST_CAP_SECONDS": "1"}),
                        patch("routers.chat.CRISIS_DB_WAIT_SECONDS", 0.5)):
            patcher.start()
            self.addCleanup(patcher.stop)

    def headers(self):
        return {"Authorization": f"Bearer {harness.FAKE_TOKEN}", "Origin": ORIGIN}

    def test_a_crisis_message_with_stalled_database_writes_still_gets_the_988_reply_quickly(self):
        from services import tutor_crisis
        with harness.local_stack() as env:
            base = env["API_URL"]
            session = httpx.get(base + "/tutor/session", headers=self.headers(), timeout=10).json()
            harness.DELAY["db_write"] = 6  # every write now stalls (70 s in production terms; the cap is 1 s)
            started = time.monotonic()
            response = httpx.post(base + "/chat", headers=self.headers(), timeout=20, json={
                "question": "im suicidal", "content": "", "session_id": session["id"],
                "conversation_version": session["conversation_version"]})
            took = time.monotonic() - started
            harness.DELAY["db_write"] = 0
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)
        self.assertIn("988", response.json()["answer"])
        self.assertLess(took, 2.5)
        self.assertEqual(response.headers.get("access-control-allow-origin"), ORIGIN)
        time.sleep(0.2)

    def test_an_over_long_crisis_message_with_stalled_writes_gets_the_reply_too(self):
        from services import tutor_crisis
        with harness.local_stack() as env:
            harness.DELAY["db_write"] = 6
            started = time.monotonic()
            response = httpx.post(env["API_URL"] + "/chat", headers=self.headers(), timeout=20, json={
                "question": ("I have been studying for hours. " * 70) + " im suicidal", "content": ""})
            took = time.monotonic() - started
            harness.DELAY["db_write"] = 0
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)
        self.assertLess(took, 2.5)

    def test_a_slow_crisis_log_never_turns_the_reply_into_a_504(self):
        from services import tutor_crisis
        with harness.local_stack(crisis_delay=4) as env:  # the event write takes 4 s; the cap is 1 s
            started = time.monotonic()
            response = httpx.post(env["API_URL"] + "/chat", headers=self.headers(), timeout=20, json={
                "question": "im suicidal", "content": ""})
            took = time.monotonic() - started
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)
        self.assertLess(took, 2.5)


if __name__ == "__main__":
    unittest.main()
