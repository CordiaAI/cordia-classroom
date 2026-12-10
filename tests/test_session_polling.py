"""P2: the open chat does not re-send the whole session on every poll. GET /tutor/session?since_version=<poll_version>
answers {"unchanged": true} (no messages) while nothing the screen shows has changed, and the full session when it has.
The stack is the real app with the database in memory and the model mocked (tests/smoke_local_harness.py)."""
import random
import sys
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))

import smoke_local_harness as harness

from services.tutor_sessions import public_tutor_session, session_poll_version


def prose(rnd, characters):
    words = ["".join(rnd.choice("abcdefghijklmnopqrstuvwxyz") for _ in range(rnd.randint(2, 9))) for _ in range(2000)]
    out = []
    while sum(len(w) + 1 for w in out) < characters:
        out.append(rnd.choice(words))
    return " ".join(out)[:characters]


class PollVersionTests(unittest.TestCase):
    """The version is a fingerprint of the public session, nothing more."""

    def row(self, **fields):
        return {"id": "s1", "messages": [{"role": "user", "text": "hi"}], "conversation_version": 3, **fields}

    def test_the_same_session_has_the_same_version_and_any_visible_change_moves_it(self):
        base = public_tutor_session(self.row())
        self.assertEqual(base["poll_version"], public_tutor_session(self.row())["poll_version"])
        changes = [
            {"messages": [{"role": "user", "text": "hi"}, {"role": "ai", "text": "hello"}]},  # a reply
            {"messages": [{"role": "user", "text": "hi!"}]},                                   # an edited message
            {"conversation_version": 4},                                                        # another tab's turn
            {"status": "running"},                                                              # a turn started
            {"browser_content": "captured page"},                                               # extension capture
            {"browser_command": {"id": "c1", "status": "pending"}},
            {"updated_at": "2026-12-10T10:00:00+00:00"},
            {"active_guide_id": "g1"},
            {"last_action_result": {"status": "failed", "error": "x"}},
        ]
        for change in changes:
            self.assertNotEqual(public_tutor_session(self.row(**change))["poll_version"], base["poll_version"], change)

    def test_time_driven_changes_move_it_too(self):
        now = datetime.now(timezone.utc)
        fresh = self.row(status="running", run_id="r", run_started_at=now.isoformat(),
                         browser_available=True, browser_last_seen_at=now.isoformat())
        stuck = {**fresh, "run_started_at": (now - timedelta(minutes=10)).isoformat()}
        gone = {**fresh, "browser_last_seen_at": (now - timedelta(minutes=5)).isoformat()}
        running = public_tutor_session(fresh)
        self.assertEqual(running["status"], "running")
        self.assertEqual(public_tutor_session(stuck)["status"], "idle")  # a stuck run is shown idle
        self.assertNotEqual(public_tutor_session(stuck)["poll_version"], running["poll_version"])
        self.assertFalse(public_tutor_session(gone)["browser_available"])  # the browser went away
        self.assertNotEqual(public_tutor_session(gone)["poll_version"], running["poll_version"])

    def test_the_version_is_a_short_hash_that_holds_no_message_text(self):
        version = public_tutor_session(self.row(messages=[{"role": "user", "text": "my private question"}]))["poll_version"]
        self.assertRegex(version, r"^[0-9a-f]{16}$")
        self.assertEqual(session_poll_version({"a": 1}), session_poll_version({"a": 1}))


class SessionPollingTests(unittest.TestCase):
    H = {"Authorization": f"Bearer {harness.FAKE_TOKEN}"}

    def get(self, base, since=None):
        return httpx.get(base + "/tutor/session", params={"since_version": since} if since else None, headers=self.H, timeout=20)

    def seed(self, messages=None, **fields):
        table = harness.harness_db[0].table("tutor_sessions")
        row = table.select("*").eq("user_id", "smoke-user").limit(1).execute().data[0]
        table.update({**({"messages": messages} if messages is not None else {}), **fields}).eq("id", row["id"]).execute()

    def test_an_unchanged_session_is_a_tiny_answer_with_no_message_bodies(self):
        rnd = random.Random(3)
        with harness.local_stack() as env:
            base = env["API_URL"]
            self.get(base)  # creates the session
            messages = [{"role": "user" if i % 2 == 0 else "ai", "text": prose(rnd, 20_000)} for i in range(30)]
            self.seed(messages)
            full = self.get(base)
            self.assertEqual(full.status_code, 200)
            self.assertGreater(len(full.content), 600_000)
            self.assertEqual(len(full.json()["messages"]), 30)
            version = full.json()["poll_version"]
            idle = self.get(base, version)
            self.assertEqual(idle.status_code, 200)
            self.assertEqual(idle.json(), {"id": full.json()["id"], "unchanged": True, "poll_version": version})
            self.assertLess(len(idle.content), 200)
            self.assertNotIn(messages[0]["text"][:40], idle.text)
            self.assertNotIn("messages", idle.json())
            # Asking again and again stays tiny, and the version does not drift by itself.
            for _ in range(3):
                again = self.get(base, version)
                self.assertTrue(again.json()["unchanged"])
                self.assertLess(len(again.content), 200)

    def test_a_change_gets_the_full_session_and_a_new_version(self):
        with harness.local_stack() as env:
            base = env["API_URL"]
            first = self.get(base).json()
            self.assertTrue(self.get(base, first["poll_version"]).json()["unchanged"])
            # Another tab (or the extension) posts a reply, a crisis message is written, a capture lands.
            self.seed([{"role": "user", "text": "hi"}, {"role": "ai", "text": "I'm here with you."}])
            moved = self.get(base, first["poll_version"]).json()
            self.assertNotIn("unchanged", moved)
            self.assertEqual([m["text"] for m in moved["messages"]], ["hi", "I'm here with you."])
            self.assertNotEqual(moved["poll_version"], first["poll_version"])
            self.assertTrue(self.get(base, moved["poll_version"]).json()["unchanged"])
            self.seed(browser_content="Approved course notes", browser_observation={"url": "https://x.test/", "title": "T"})
            captured = self.get(base, moved["poll_version"]).json()
            self.assertTrue(captured["browser_content_available"])
            self.assertEqual(captured["messages"], moved["messages"])
            self.seed(conversation_version=5)  # another tab finished a turn
            self.assertEqual(self.get(base, captured["poll_version"]).json()["conversation_version"], 5)

    def test_an_unknown_or_old_version_gets_the_full_session_and_a_bad_one_is_refused(self):
        with harness.local_stack() as env:
            base = env["API_URL"]
            self.get(base)  # creates the session
            self.seed([{"role": "user", "text": "hi"}])
            full = self.get(base).json()
            for since in ("0000000000000000", "not-a-version"):
                answer = self.get(base, since).json()
                self.assertEqual(answer["messages"], full["messages"])
                self.assertEqual(answer["poll_version"], full["poll_version"])
            self.assertEqual(self.get(base).json()["messages"], full["messages"])  # no version: always the full session
            self.assertEqual(httpx.get(base + "/tutor/session", params={"since_version": "x" * 65}, headers=self.H, timeout=20).status_code, 422)
            self.assertEqual(httpx.get(base + "/tutor/session", params={"since_version": full["poll_version"]}, timeout=20).status_code, 401)

    def test_a_running_turn_still_shows_its_progress_and_its_reply_arrives_in_one_full_read(self):
        with harness.local_stack(chat_delay=2.5) as env:
            base = env["API_URL"]
            idle = self.get(base).json()
            sent = {}

            def ask():
                sent["response"] = httpx.post(base + "/chat", headers=self.H, timeout=30, json={
                    "question": "What is a ledger?", "content": "", "session_id": idle["id"],
                    "conversation_version": idle["conversation_version"]})

            worker = threading.Thread(target=ask)
            worker.start()
            try:
                running = None
                for _ in range(40):  # the turn is claimed: the next poll is a full session that says running
                    answer = self.get(base, idle["poll_version"]).json()
                    if not answer.get("unchanged"):
                        running = answer
                        break
                    time.sleep(0.1)
                self.assertIsNotNone(running)
                self.assertEqual(running["status"], "running")
                self.assertEqual(running["messages"][-1], {"role": "user", "text": "What is a ledger?"})
                # While it runs and nothing else changes, polls are tiny; the real steps come from /tutor/steps.
                tiny = self.get(base, running["poll_version"])
                self.assertTrue(tiny.json()["unchanged"])
                self.assertLess(len(tiny.content), 200)
                steps = httpx.get(base + "/tutor/steps", params={"session_id": idle["id"]}, headers=self.H, timeout=20).json()
                self.assertTrue(steps["steps"], steps)
            finally:
                worker.join(30)
            self.assertEqual(sent["response"].status_code, 200, sent["response"].text)
            done = self.get(base, running["poll_version"]).json()
            self.assertNotIn("unchanged", done)
            self.assertEqual(done["status"], "idle")
            self.assertEqual(done["messages"][-1]["text"], "ready.")
            self.assertEqual(done["conversation_version"], idle["conversation_version"] + 1)

    def test_the_stale_version_conflict_is_still_a_409_and_the_poll_hands_over_the_new_version(self):
        with harness.local_stack() as env:
            base = env["API_URL"]
            seen = self.get(base).json()
            self.seed([{"role": "user", "text": "from another tab"}, {"role": "ai", "text": "reply"}], conversation_version=seen["conversation_version"] + 1)
            stale = httpx.post(base + "/chat", headers=self.H, timeout=20, json={
                "question": "Hello", "content": "", "session_id": seen["id"], "conversation_version": seen["conversation_version"]})
            self.assertEqual(stale.status_code, 409, stale.text)
            self.assertIn("Tutor conversation changed", stale.json()["detail"])
            fresh = self.get(base, seen["poll_version"]).json()  # the poll the open chat makes next
            self.assertNotIn("unchanged", fresh)
            self.assertEqual(fresh["conversation_version"], seen["conversation_version"] + 1)
            ok = httpx.post(base + "/chat", headers=self.H, timeout=20, json={
                "question": "Hello", "content": "", "session_id": fresh["id"], "conversation_version": fresh["conversation_version"]})
            self.assertEqual(ok.status_code, 200, ok.text)
            self.assertIn("poll_version", ok.json()["session"])  # a send's own answer carries the version too


if __name__ == "__main__":
    unittest.main()
