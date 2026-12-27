"""L1b (Jude 2026-12-10): when the Tutor's crisis screen itself fails it still fails open (the message is answered normally)
but it is loud: an ERROR line with the request id, a count in the tracing, a counts-only usage_events row that every Fly
machine shares, a smoke-account-only read of the last 65 minutes' count, and step j of scripts/smoke_tutor.py, which fails
the scheduled run when the count is above zero. No paid model: the model, database and sign-in are all stand-ins."""
import contextlib
import io
import os
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import smoke_local_harness as harness  # noqa: E402
import test_tutor_crisis_hotfix as base  # noqa: E402
from services import request_watch, tutor_crisis  # noqa: E402

SECRET = "my secret student text kms"
SMOKE = "smoke-user-id"


def join_error_threads():
    for thread in threading.enumerate():
        if thread.name == "crisis-screen-error":
            thread.join(5)


def minutes_ago(n):
    return (datetime.now(timezone.utc) - timedelta(minutes=n)).isoformat()


def error_rows(db):
    return [r for r in db.rows("usage_events") if r["feature"] == tutor_crisis.SCREEN_ERROR_EVENT]


@patch("routers.chat.get_user_id", return_value=base.ME)
class AFailingScreenIsLoudAndStillFailsOpen(unittest.TestCase):
    def setUp(self):
        self.client = base.TestClient(base.app, raise_server_exceptions=False)
        self.db = base._db()
        self.model = MagicMock(return_value="normal answer")
        patches = [patch("routers.chat.get_supabase", return_value=self.db), patch("database.get_supabase", return_value=self.db),
                   patch("routers.chat.answer_question", self.model), patch("routers.chat.require", return_value={"used": 0}),
                   patch("routers.chat.record"), patch("routers.chat.connectors.tutor_material", return_value=None),
                   patch("routers.chat.learning_guidance", return_value=""), patch("routers.chat.style_instruction", return_value=""),
                   patch("services.student_memory.learn_from_tutor")]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)
        request_watch.take_counts()  # start from zero

    def chat(self, question="what is a cell", **extra):
        base.limiter.reset()
        return self.client.post("/chat", headers=base.AUTH, json={"question": question, "content": "Cells are units. " * 5,
                                                                  "local_date": "2026-12-10", **extra})

    def test_it_still_answers_normally(self, _auth):
        with patch("services.tutor_crisis.is_crisis", side_effect=RuntimeError(SECRET)):
            response = self.chat(SECRET)
        join_error_threads()
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["answer"], "normal answer")
        self.model.assert_called_once()

    def test_it_logs_at_error_with_the_request_id_the_client_sees_and_never_the_text(self, _auth):
        with patch("services.tutor_crisis.is_crisis", side_effect=RuntimeError(SECRET)), \
                self.assertLogs("services.tutor_crisis", "ERROR") as logs:
            response = self.chat(SECRET)
        join_error_threads()
        request_id = response.headers["x-request-id"]
        self.assertRegex(request_id, r"^[0-9a-f]{12}$")
        line = next(r for r in logs.records if "crisis screen failed" in r.getMessage())
        self.assertEqual(line.levelname, "ERROR")
        self.assertIn(f"request_id={request_id}", line.getMessage())
        self.assertIn("kind=RuntimeError", line.getMessage())
        self.assertNotIn("secret", "".join(logs.output))
        self.assertNotIn(SECRET, "".join(logs.output) + repr(self.db.rows("usage_events")))

    def test_the_id_is_dash_outside_a_request(self, _auth):
        with patch("services.tutor_crisis.is_crisis", side_effect=ValueError("x")), self.assertLogs("services.tutor_crisis", "ERROR") as logs:
            self.assertFalse(tutor_crisis.screens("anything"))
        join_error_threads()
        self.assertIn("request_id=-", logs.output[0])

    def test_it_is_counted_in_the_tracing_and_the_stats_line_shows_it(self, _auth):
        with patch("services.tutor_crisis.is_crisis", side_effect=RuntimeError("x")):
            self.chat()
            self.chat()
        join_error_threads()
        with self.assertLogs("request_watch", "INFO") as logs:
            request_watch.log_stats()           # the spike
            request_watch.log_stats()           # and back to zero: per interval, so a spike stands out
        self.assertRegex(logs.output[0], r"Requests in flight=\d+ threadpool=\S+ crisis_screen_errors=2$")
        self.assertRegex(logs.output[1], r"crisis_screen_errors=0$")

    def test_it_writes_one_counts_only_row_per_failure_that_every_machine_reads(self, _auth):
        with patch("services.tutor_crisis.is_crisis", side_effect=RuntimeError(SECRET)):
            self.chat(SECRET)
        join_error_threads()
        rows = error_rows(self.db)
        self.assertEqual(len(rows), 1)
        row = {k: v for k, v in rows[0].items() if k != "created_at"}
        self.assertEqual(row, {"user_id": None, "feature": "tutor_crisis_screen_error", "model": "none",
                               "prompt_tokens": 0, "completion_tokens": 0, "cached_tokens": 0})
        # another machine (a fresh process: no in-memory counts) sees it, because the count is the database's
        request_watch.take_counts()
        rows[0]["created_at"] = minutes_ago(1)
        self.assertEqual(tutor_crisis.screen_errors_last(), 1)

    def test_a_working_screen_writes_nothing_and_a_crisis_message_is_not_an_error(self, _auth):
        self.chat("what is a cell")
        join_error_threads()
        self.assertEqual(error_rows(self.db), [])
        self.assertEqual(request_watch.take_counts(), {})

    def test_the_write_is_in_the_background_so_the_turn_is_never_held_up(self, _auth):
        slow = MagicMock(side_effect=lambda row: time.sleep(1.5))
        with patch("services.tutor_crisis.is_crisis", side_effect=RuntimeError("x")), patch("services.llm_calls._insert_usage", slow):
            began = time.perf_counter()
            self.assertFalse(tutor_crisis.screens("a message"))
            self.assertLess(time.perf_counter() - began, 0.5)
        join_error_threads()
        slow.assert_called_once()

    def test_recording_never_raises_even_when_everything_it_uses_fails(self, _auth):
        with patch("services.request_watch.current_record", side_effect=RuntimeError("a")), \
                patch("services.request_watch.count_event", side_effect=RuntimeError("b")):
            tutor_crisis.record_screen_error(RuntimeError("c"))
        with patch("services.llm_calls._insert_usage", side_effect=RuntimeError("d")):
            tutor_crisis.record_screen_error(RuntimeError("c"))
            join_error_threads()

    def test_a_failure_on_a_pasted_chip_is_counted_too(self, _auth):
        with patch("services.tutor_crisis.is_crisis", side_effect=RuntimeError("x")):
            self.assertFalse(tutor_crisis.screens_pasted(["a long paste"]))
        join_error_threads()
        self.assertEqual(len(error_rows(self.db)), 1)


class TheWindowIsWiderThanTheCron(unittest.TestCase):
    def test_65_minutes_against_a_30_minute_timer(self):
        # M1: runs start late and some are skipped, so the window covers more than two intervals: an error may alert
        # twice, never zero times. The 30-minute interval is the smoke timer's (ops/smoke-timer/run.sh), which starts
        # the workflow through workflow_dispatch; GitHub's own */10 schedule ran only a few times a day.
        import re
        timer = (ROOT / "ops" / "smoke-timer" / "run.sh").read_text()
        seconds = re.search(r"^INTERVAL_SECONDS=(\d+)", timer, re.M)
        self.assertIn("workflows/$WORKFLOW/dispatches", timer)
        self.assertIn('WORKFLOW="tutor-smoke.yml"', timer)
        self.assertEqual(tutor_crisis.SCREEN_ERROR_WINDOW_MINUTES, 65)
        self.assertGreater(tutor_crisis.SCREEN_ERROR_WINDOW_MINUTES, 2 * int(seconds.group(1)) / 60)

    def test_the_field_is_named_for_the_window_everywhere(self):
        for name in ("backend/routers/tutor.py", "scripts/smoke_tutor.py", "docs/ops/LOGS.md"):
            text = (ROOT / name).read_text()
            self.assertIn("crisis_screen_errors_last_65m", text, name)
            self.assertNotIn("last_10m", text, name)
        # the server and the docs use the new name only; the script also reads the name before it (a server not deployed yet)
        for name in ("backend/routers/tutor.py", "docs/ops/LOGS.md"):
            self.assertNotIn("last_25m", (ROOT / name).read_text(), name)


class TheCountReadsTheWindow(unittest.TestCase):
    def setUp(self):
        self.db = base._db()
        patcher = patch("database.get_supabase", return_value=self.db)
        patcher.start()
        self.addCleanup(patcher.stop)

    def add(self, feature, minutes):
        self.db.table("usage_events").insert({"user_id": None, "feature": feature, "model": "none", "created_at": minutes_ago(minutes)}).execute()

    def test_only_this_feature_and_only_the_window(self):
        self.assertEqual(tutor_crisis.screen_errors_last(), 0)
        self.add("tutor_crisis_screen_error", 1)
        self.add("tutor_crisis_screen_error", 64)            # the window is 65 minutes: wider than two 30-minute slots
        self.add("tutor_crisis_screen_error", 66)            # too old
        self.add("tutor_crisis_screen_error", 600)
        self.add("tutor_crisis_reply", 1)                    # a crisis reply is not an error
        self.add("tutor_crisis_reply_smoke", 1)
        self.add("tutor_status", 1)
        self.assertEqual(tutor_crisis.screen_errors_last(), 2)
        self.assertEqual(tutor_crisis.screen_errors_last(120), 3)
        self.assertEqual(tutor_crisis.screen_errors_last(1000), 4)

    def test_an_unreadable_count_raises_it_is_never_zero(self):
        with patch("database.get_supabase", side_effect=RuntimeError("db down")):
            with self.assertRaises(RuntimeError):
                tutor_crisis.screen_errors_last()


class TheEndpointIsForTheSmokeAccountOnly(unittest.TestCase):
    def setUp(self):
        self.client = base.TestClient(base.app, raise_server_exceptions=False)
        self.db = base._db()
        self.db.table("usage_events").insert({"user_id": None, "feature": "tutor_crisis_screen_error", "model": "none",
                                              "created_at": minutes_ago(2)}).execute()
        patcher = patch("database.get_supabase", return_value=self.db)
        patcher.start()
        self.addCleanup(patcher.stop)

    def get(self, user=SMOKE, env=SMOKE, headers=base.AUTH):
        base.limiter.reset()
        with patch.dict(os.environ, {"CORDIA_SMOKE_USER_ID": env}), patch("routers.tutor.get_user_id", return_value=user):
            return self.client.get("/tutor/crisis-screen-errors", headers=headers)

    def test_the_smoke_account_gets_one_number_and_nothing_else(self):
        response = self.get()
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"crisis_screen_errors_last_65m": 1})
        self.assertNotIn(SMOKE, response.text)

    def test_anyone_else_gets_a_404_like_a_route_that_does_not_exist(self):
        for who in ("student-1", "", "another-student"):
            with self.subTest(who=who):
                response = self.get(user=who)
                self.assertEqual(response.status_code, 404, response.text)
                self.assertEqual(response.json(), {"detail": "Not found"})
        unknown = self.client.get("/tutor/no-such-route", headers=base.AUTH)
        self.assertEqual(unknown.status_code, 404)

    def test_no_or_bad_sign_in_is_the_same_404(self):
        from fastapi import HTTPException
        base.limiter.reset()
        for status in (401, 403):
            with patch.dict(os.environ, {"CORDIA_SMOKE_USER_ID": SMOKE}), \
                    patch("routers.tutor.get_user_id", side_effect=HTTPException(status_code=status, detail="no")):
                self.assertEqual(self.client.get("/tutor/crisis-screen-errors").status_code, 404)
                self.assertEqual(self.client.get("/tutor/crisis-screen-errors", headers={"Authorization": "Bearer nope"}).status_code, 404)

    def test_when_the_server_has_no_smoke_account_nobody_can_read_it(self):
        for env in ("", "   "):
            for user in (SMOKE, "", "student-1"):
                with self.subTest(env=env, user=user):
                    self.assertEqual(self.get(user=user, env=env).status_code, 404)

    def test_an_unreadable_count_is_a_503_not_a_zero(self):
        with patch("services.tutor_crisis.screen_errors_last", side_effect=RuntimeError("db down")):
            response = self.get()
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("crisis_screen_errors_last_65m", response.text)

    def test_it_is_rate_limited_like_its_neighbours(self):
        import re
        source = (ROOT / "backend" / "routers" / "tutor.py").read_text()
        self.assertRegex(source, r'@router\.get\("/crisis-screen-errors"\)\n@limiter\.limit\("30/minute"\)\ndef crisis_screen_errors')


def run_smoke(env, **extra):
    clean = {k: v for k, v in os.environ.items() if not k.startswith(("CORDIA_SMOKE", "SUPABASE", "API_URL"))}
    return subprocess.run([sys.executable, str(ROOT / "scripts" / "smoke_tutor.py")], env={**clean, **env, **extra},
                          capture_output=True, text=True, timeout=120)


class TheSmokeFailsWhenTheScreenErrored(unittest.TestCase):
    def live_chats(self):
        return [r for r in harness.harness_db[0].rows("tutor_chats") if not r.get("deleted_at")]

    def test_zero_errors_passes_step_j_and_the_run(self):
        with harness.local_stack() as env:
            result = run_smoke(env)
        out = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, out)
        self.assertIn("PASS j crisis screen errors", out)
        self.assertIn("crisis_screen_errors_last_65m=0", out)
        self.assertIn("SMOKE TEST PASSED", out)
        self.assertLess(out.index("h oversized message"), out.index("j crisis screen errors"))   # after its steps
        self.assertLess(out.index("j crisis screen errors"), out.index("i cleanup chats"))

    def test_an_error_in_the_last_ten_minutes_fails_the_run_and_the_cleanup_still_runs(self):
        with harness.local_stack(screen_errors=2) as env:
            result = run_smoke(env)
            left = self.live_chats()
        out = result.stdout
        self.assertEqual(result.returncode, 1, out)
        self.assertIn("FAIL j crisis screen errors", out)
        self.assertIn("failed 2 time(s) in the last 65 minutes", out)
        self.assertIn("SMOKE TEST FAILED: j crisis screen errors", out)
        self.assertIn("PASS i cleanup chats", out)
        self.assertEqual(left, [])
        self.assertNotRegex(out, r"smoke-user|[0-9a-f]{8}-[0-9a-f]{4}")      # no id in the output

    def test_a_screen_that_really_fails_during_the_run_is_caught_end_to_end(self):
        with harness.local_stack(screen_raises=True) as env:
            result = run_smoke(env)
        out = result.stdout
        self.assertEqual(result.returncode, 1, out)
        self.assertIn("FAIL j crisis screen errors", out)
        self.assertRegex(out, r"failed [1-9]\d* time\(s\)")
        self.assertIn("FAIL g crisis reply", out)        # the crisis message went through unscreened too

    def test_an_old_server_without_the_route_fails_it_rather_than_passing_blind(self):
        with harness.local_stack(server_smoke_user=False) as env:
            result = run_smoke(env)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("FAIL j crisis screen errors", result.stdout)
        self.assertIn("status=404", result.stdout)
        self.assertIn("CORDIA_SMOKE_USER_ID is not set on it", result.stdout)

    def test_it_is_read_even_when_an_earlier_step_failed(self):
        with harness.local_stack(crisis_screen_off=True, screen_errors=1) as env:
            result = run_smoke(env)
        self.assertIn("FAIL g crisis reply", result.stdout)
        self.assertIn("FAIL j crisis screen errors", result.stdout)

    def test_a_count_that_is_not_a_number_fails(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import smoke_tutor
        # L4: a body that is not an object (a list, a string, a number, null) is no count either, never an exception
        for body in ({"crisis_screen_errors_last_65m": "0"}, {"crisis_screen_errors_last_65m": None}, {}, {"crisis_screen_errors_last_65m": True},
                     {"crisis_screen_errors_last_65m": -1}, [], [{"crisis_screen_errors_last_65m": 0}], "crisis_screen_errors_last_65m", "0", 0, None):
            with self.subTest(body=body):
                response = MagicMock(status_code=200, headers={})
                response.json.return_value = body
                smoke_tutor.FAILED.clear()
                with patch.object(smoke_tutor, "call", return_value=(response, 0.1, "")):
                    smoke_tutor.check_screen_errors(None, "http://x", {})
                self.assertEqual(smoke_tutor.FAILED, ["j crisis screen errors"])
        smoke_tutor.FAILED.clear()

    def test_the_name_an_older_server_answers_with_is_read_too(self):
        # Between a merge and its deploy, and after a rollback, production still answers with the earlier name.
        sys.path.insert(0, str(ROOT / "scripts"))
        import smoke_tutor
        for count, failed in ((0, []), (3, ["j crisis screen errors"])):
            with self.subTest(count=count):
                response = MagicMock(status_code=200, headers={})
                response.json.return_value = {"crisis_screen_errors_last_25m": count}
                smoke_tutor.FAILED.clear()
                out = io.StringIO()
                with patch.object(smoke_tutor, "call", return_value=(response, 0.1, "")), contextlib.redirect_stdout(out):
                    smoke_tutor.check_screen_errors(None, "http://x", {})
                self.assertEqual(smoke_tutor.FAILED, failed)
                # it says which window it really read: 25 minutes is too short for a 30-minute timer
                self.assertIn("WARN j crisis screen errors: this server counts only the last 25 minutes", out.getvalue())
                self.assertNotIn("65", out.getvalue())
        smoke_tutor.FAILED.clear()

    def test_the_workflow_runs_the_script_so_a_failure_is_the_runs_failure(self):
        text = (ROOT / ".github" / "workflows" / "tutor-smoke.yml").read_text()
        self.assertIn("run: python scripts/smoke_tutor.py", text)
        self.assertIn("workflow_dispatch:", text)  # the smoke timer starts it every 30 minutes
        self.assertIn("cron: '7 */6 * * *'", text)  # GitHub's fallback, four times a day
        self.assertIn("Smoke timer is alive", text)  # and it fails when the timer started nothing for 75 minutes
        timer = ROOT / "ops" / "smoke-timer"
        self.assertIn('CMD ["/run.sh"]', (timer / "Dockerfile").read_text())
        self.assertIn("app = 'cordia-smoke-timer'", (timer / "fly.toml").read_text())


if __name__ == "__main__":
    unittest.main()
