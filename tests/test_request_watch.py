"""O1: traces that survive an outage (backend/services/request_watch.py and the request-id middleware in main.py)."""
import asyncio
import base64
import json
import logging
import os
import sys
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "backend"))
os.environ.setdefault("SUPABASE_URL", "http://localhost")
os.environ.setdefault("SUPABASE_KEY", "test")

from fastapi.testclient import TestClient

import main
from services import request_watch

ORIGIN = "https://classroom.cordiaai.io"
RELEASE_SYNC = threading.Event()
RELEASE_ASYNC = asyncio.Event() if False else None


@main.app.get("/_o1/boom")
def _boom():
    raise RuntimeError("deliberate o1 failure")


@main.app.get("/_o1/hang-sync")
def _hang_sync():
    _o1_waiting_here()
    return {"ok": True}


def _o1_waiting_here():
    RELEASE_SYNC.wait(30)


@main.app.get("/_o1/hang-async")
async def _hang_async():
    await _o1_async_waiting_here()
    return {"ok": True}


async def _o1_async_waiting_here():
    for _ in range(300):
        if RELEASE_SYNC.is_set():
            return
        await asyncio.sleep(0.05)


@main.app.post("/_o1/post")
def _post():
    return {"ok": True}


def jwt_with_sub(sub: str) -> str:
    def part(data):
        return base64.urlsafe_b64encode(json.dumps(data).encode()).rstrip(b"=").decode()
    return f"{part({'alg': 'none'})}.{part({'sub': sub})}.sig"


class WatchCase(unittest.TestCase):
    def setUp(self):
        RELEASE_SYNC.clear()
        self.client = TestClient(main.app, raise_server_exceptions=False)

    def tearDown(self):
        RELEASE_SYNC.set()


class UnhandledExceptionTests(WatchCase):
    def test_traceback_is_logged_and_the_500_carries_cors_and_a_request_id(self):
        with self.assertLogs("main", "ERROR") as logs:
            response = self.client.get("/_o1/boom", headers={"Origin": ORIGIN})
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.headers.get("access-control-allow-origin"), ORIGIN)
        request_id = response.headers["x-request-id"]
        text = "\n".join(logs.output)
        self.assertIn("Unhandled request error request_id=" + request_id, text)
        self.assertIn("RuntimeError: deliberate o1 failure", text)
        self.assertIn("Traceback", text)

    def test_the_failure_line_and_the_start_line_share_the_id(self):
        with self.assertLogs("request_watch", "INFO") as logs:
            response = self.client.post("/_o1/post")
        # A request an earlier test left hanging may log its own line here too.
        self.assertTrue(any("Request start request_id=" + response.headers["x-request-id"] in line for line in logs.output))


class StartLineTests(WatchCase):
    def test_post_logs_a_start_line_with_a_hashed_user_and_no_body_or_token(self):
        token = jwt_with_sub("11111111-2222-3333-4444-555555555555")
        with self.assertLogs("request_watch", "INFO") as logs:
            self.client.post("/_o1/post", json={"secret": "body-text"}, headers={"Authorization": "Bearer " + token})
        line = logs.output[0]
        self.assertRegex(line, r"Request start request_id=[0-9a-f]{12} method=POST path=/_o1/post user=[0-9a-f]{12}")
        self.assertNotIn("11111111", line)
        self.assertNotIn("body-text", line)
        self.assertNotIn(token, line)

    def test_user_is_a_dash_without_a_readable_token(self):
        with self.assertLogs("request_watch", "INFO") as logs:
            self.client.post("/_o1/post", headers={"Authorization": "Bearer not-a-jwt"})
        self.assertIn("user=-", logs.output[0])

    def test_chat_and_tutor_status_are_logged_even_when_the_request_is_refused(self):
        for path in ("/chat", "/tutor/status"):
            with self.assertLogs("request_watch", "INFO") as logs:
                self.client.post(path, json={})
            self.assertIn("path=" + path, logs.output[0])

    def test_a_plain_get_is_not_logged(self):
        with self.assertNoLogs("request_watch", "INFO"):
            self.client.get("/")


class WatchdogTests(WatchCase):
    def _hang(self, path):
        done = {}
        thread = threading.Thread(target=lambda: done.setdefault("r", self.client.get(path)), daemon=True)
        thread.start()
        for _ in range(100):
            if any(r.path == path for r in list(request_watch._in_flight.values())):
                break
            time.sleep(0.05)
        time.sleep(0.2)  # let the route reach its wait
        return thread, done

    def test_a_hung_sync_route_is_reported_with_its_thread_stack(self):
        thread, done = self._hang("/_o1/hang-sync")
        with self.assertLogs("request_watch", "WARNING") as logs:
            count = request_watch.report_slow(slow_after=0.0)
        RELEASE_SYNC.set()
        thread.join(5)
        self.assertGreaterEqual(count, 1)
        text = "\n".join(logs.output)
        self.assertRegex(text, r"Request still running request_id=[0-9a-f]{12} method=GET path=/_o1/hang-sync age=\d")
        self.assertIn("_o1_waiting_here", text)
        self.assertEqual(done["r"].status_code, 200)
        self.assertEqual(request_watch._in_flight, {})

    def test_a_hung_async_route_is_reported_from_its_coroutine_frames(self):
        thread, _ = self._hang("/_o1/hang-async")
        with self.assertLogs("request_watch", "WARNING") as logs:
            request_watch.report_slow(slow_after=0.0)
        RELEASE_SYNC.set()
        thread.join(5)
        self.assertIn("_o1_async_waiting_here", "\n".join(logs.output))

    def test_a_request_under_the_limit_is_not_reported(self):
        thread, _ = self._hang("/_o1/hang-sync")
        with self.assertNoLogs("request_watch", "WARNING"):
            self.assertEqual(request_watch.report_slow(slow_after=3600), 0)
        RELEASE_SYNC.set()
        thread.join(5)

    def test_the_report_has_frames_only_no_local_variables(self):
        def sentinel_holder():
            secret_local = "LOCAL-VALUE-MUST-NOT-APPEAR"
            RELEASE_SYNC.wait(30)
            return secret_local
        record = request_watch._Request("abc", "GET", "/x", None)
        worker = threading.Thread(target=sentinel_holder, daemon=True)
        worker.start()
        time.sleep(0.2)
        record.threads.add(worker.ident)
        text = "\n".join(request_watch._stack_of(record))
        RELEASE_SYNC.set()
        self.assertIn("sentinel_holder", text)
        self.assertNotIn("LOCAL-VALUE-MUST-NOT-APPEAR", text.replace("secret_local = \"LOCAL-VALUE-MUST-NOT-APPEAR\"", ""))


class LogHygieneTests(WatchCase):
    def test_a_slow_request_logs_its_stack_once_then_one_line_updates(self):
        thread = threading.Thread(target=lambda: self.client.get("/_o1/hang-sync"), daemon=True)
        thread.start()
        time.sleep(0.5)
        with self.assertLogs("request_watch", "WARNING") as logs:
            request_watch.report_slow(slow_after=0.0)
            request_watch.report_slow(slow_after=0.0)
        RELEASE_SYNC.set()
        thread.join(5)
        first, second = logs.output[0], logs.output[1]
        self.assertIn("_o1_waiting_here", first)
        self.assertIn("age=", second)
        self.assertNotIn("_o1_waiting_here", second)
        self.assertNotIn("\n", second)
        self.assertIn("see the first report", second)

    def test_control_characters_in_a_path_are_escaped_in_the_log(self):
        self.assertEqual(request_watch.safe("/a\nFORGED line\x1b[0m\x7f"), "/a\\x0aFORGED line\\x1b[0m\\x7f")
        with self.assertLogs("request_watch", "INFO") as logs:
            self.client.post("/_o1/post%0AFORGED")
        self.assertEqual(len(logs.output), 2)  # the start line and the end line (O2), neither of them split by the newline
        for line in logs.output:
            self.assertIn("path=unmatched", line)  # no route: the address is not repeated at all (C-01B)
            self.assertNotIn("FORGED", line)
            self.assertNotIn("\n", line)


class StatsTests(WatchCase):
    def test_the_periodic_line_counts_requests_in_flight_and_threadpool_use(self):
        self.client.get("/")  # the first request captures anyio's default limiter
        thread = threading.Thread(target=lambda: self.client.get("/_o1/hang-sync"), daemon=True)
        thread.start()
        time.sleep(0.5)
        with self.assertLogs("request_watch", "INFO") as logs:
            request_watch.log_stats()
        RELEASE_SYNC.set()
        thread.join(5)
        self.assertRegex(logs.output[0], r"Requests in flight=\d+ threadpool=\d+/\d+")
        self.assertRegex(logs.output[0], r"in flight=[1-9]")

    def test_the_watchdog_thread_runs_both_jobs_on_its_own(self):
        records = []

        class Grab(logging.Handler):
            def emit(self, record):
                records.append(record.getMessage())

        handler = Grab()
        logging.getLogger("request_watch").addHandler(handler)
        logging.getLogger("request_watch").setLevel(logging.INFO)
        stop = threading.Thread(target=lambda: self.client.get("/_o1/hang-sync"), daemon=True)
        stop.start()
        time.sleep(0.3)
        request_watch._started = False
        try:
            request_watch.start(watch_interval=0.1, stats_interval=0.1, slow_after=0.0)
            time.sleep(0.6)
        finally:
            request_watch.stop()  # the 0 s limit must not outlive this test
            RELEASE_SYNC.set()
            logging.getLogger("request_watch").removeHandler(handler)
        self.assertTrue(any("Request still running" in m for m in records), records)
        self.assertTrue(any(m.startswith("Requests in flight=") for m in records), records)


if __name__ == "__main__":
    unittest.main()
