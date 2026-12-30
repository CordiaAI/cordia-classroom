"""O2: one end-of-request log line per Tutor request (backend/services/request_watch.py, the model timing in
backend/services/llm_calls.py). The model is a fake client whose call sleeps; the app is the real one with a few routes
added; the ASGI cases drive the middleware directly (a client that leaves, an exception that reaches it)."""
import asyncio
import base64
import contextvars
import json
import os
import re
import sys
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "backend"))
os.environ.setdefault("SUPABASE_URL", "http://localhost")
os.environ.setdefault("SUPABASE_KEY", "test")

from fastapi import Body
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient
from pydantic import BaseModel

import main
from services import llm_calls, request_watch

END = re.compile(
    r"^Request end request_id=(?P<id>[0-9a-f]{12}) method=(?P<method>[A-Z]+) path=(?P<path>\S+) status=(?P<status>\d{3}) "
    r"duration_ms=(?P<duration>\d+) model_ms=(?P<model>\d+) model_calls=(?P<calls>\d+) server_ms=(?P<server>\d+)"
    r" db_calls=(?P<db_calls>\d+) db_ms=(?P<db_ms>\d+)(?: error=(?P<error>\w+))?$")

SECRET_BODY = "my-private-question-about-my-diagnosis"
EMAIL = "student.name@school.edu"
BACKGROUND_RAN = threading.Event()


def fake_model(seconds: float):
    """A client whose chat completion takes that long (llm_calls.chat is the real wrapper around it)."""
    def create(**kwargs):
        time.sleep(seconds)
        return SimpleNamespace(usage=None, choices=[])
    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))


def ask_model(seconds: float, feature: str = "tutor_short"):
    llm_calls.chat(fake_model(seconds), feature, messages=[])


@main.app.post("/chat/_o2/ok")
def _ok():
    ask_model(0.3)
    time.sleep(0.1)  # server work that is not the model
    return {"ok": True}


@main.app.post("/chat/_o2/three")
def _three():
    ask_model(0.1)
    ask_model(0.1)
    ask_model(0.1)
    return {"ok": True}


@main.app.post("/chat/_o2/overlap")
def _overlap():
    """Two model calls at the same time in worker threads (as guide batches are): the time counts once."""
    workers = [threading.Thread(target=contextvars.copy_context().run, args=(ask_model, 0.4)) for _ in range(2)]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join()
    return {"ok": True}


@main.app.post("/chat/_o2/background")
def _background():
    """Answers at once and leaves a model call running (the title / memory threads do this)."""
    def later():
        ask_model(0.5, "chat_title")
        BACKGROUND_RAN.set()
    threading.Thread(target=contextvars.copy_context().run, args=(later,)).start()
    return {"ok": True}


class _Body(BaseModel):
    question: str


@main.app.post("/chat/_o2/validated")
def _validated(body: _Body):
    return {"ok": True}


@main.app.post("/chat/_o2/boom")
def _boom(payload: dict = Body(default=None)):
    ask_model(0.05)
    raise RuntimeError("deliberate o2 failure with a secret " + SECRET_BODY)


@main.app.post("/tutor/_o2/slow")
def _slow():
    ask_model(2.0, "tutor_general")
    return {"ok": True}


@main.app.post("/chat/_o2/stream")
def _stream():
    def chunks():
        for _ in range(4):
            time.sleep(0.15)
            yield b"x" * 10
    return StreamingResponse(chunks(), media_type="text/plain")  # the headers go out at once; the last byte at 0.6 s


@main.app.get("/tutor/_o2/poll")
def _poll():
    time.sleep(0.25)
    return {"ok": True}


def slow_database(seconds: float):
    """A database transport whose every round trip takes that long, wrapped like the real client's (database.py)."""
    import httpx
    from database import RetryOnceTransport

    def answer(request):
        time.sleep(seconds)
        return httpx.Response(200, json=[])
    return httpx.Client(transport=RetryOnceTransport(httpx.MockTransport(answer)))


@main.app.post("/chat/_o2/db")
def _db():
    with slow_database(0.05) as database:
        for _ in range(3):
            database.get("http://db.test/rest/v1/study_guides")
    return {"ok": True}


@main.app.get("/_o2/plain")
def _plain():
    return {"ok": True}


def jwt_with(claims: dict) -> str:
    def part(data):
        return base64.urlsafe_b64encode(json.dumps(data).encode()).rstrip(b"=").decode()
    return f"{part({'alg': 'none'})}.{part(claims)}.the-signature-must-not-appear"


def end_lines(logs, request_id=None):
    found = [line.split(":", 2)[2] for line in logs.output if ":Request end " in line]
    return [line for line in found if request_id is None or f"request_id={request_id} " in line]


def parsed(line):
    match = END.match(line)
    assert match, line
    return match


class EndLineCase(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app, raise_server_exceptions=False)
        patcher = patch("services.models.ANTHROPIC", False)
        patcher.start()
        self.addCleanup(patcher.stop)

    def post(self, path, **kwargs):
        with self.assertLogs("request_watch", "INFO") as logs:
            response = self.client.post(path, **kwargs)
        lines = end_lines(logs, response.headers["x-request-id"])
        return response, logs, lines


class OneEndLineTests(EndLineCase):
    def test_a_200_logs_one_end_line_with_the_model_split_out(self):
        response, logs, lines = self.post("/chat/_o2/ok")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(lines), 1, logs.output)
        fields = parsed(lines[0])
        self.assertEqual((fields["method"], fields["path"], fields["status"]), ("POST", "/chat/_o2/ok", "200"))
        duration, model, server = int(fields["duration"]), int(fields["model"]), int(fields["server"])
        self.assertEqual(fields["calls"], "1")
        self.assertGreaterEqual(model, 290)
        self.assertLess(model, 450)
        self.assertGreaterEqual(server, 90)  # the 0.1 s of work that was not the model
        self.assertEqual(server, duration - model)  # exactly
        print("SAMPLE LINE:", lines[0])

    def test_the_start_line_and_the_end_line_share_the_request_id_and_come_in_order(self):
        response, logs, lines = self.post("/chat/_o2/ok")
        request_id = response.headers["x-request-id"]
        mine = [line for line in logs.output if f"request_id={request_id} " in line]
        self.assertEqual(len(mine), 2, mine)
        self.assertIn("Request start", mine[0])
        self.assertIn("Request end", mine[1])

    def test_a_422_validation_error_logs_one_end_line_and_no_model_time(self):
        response, logs, lines = self.post("/chat/_o2/validated", json={"nope": SECRET_BODY})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(len(lines), 1, logs.output)
        fields = parsed(lines[0])
        self.assertEqual((fields["status"], fields["model"], fields["calls"]), ("422", "0", "0"))
        self.assertEqual(int(fields["server"]), int(fields["duration"]))

    def test_an_unhandled_exception_logs_one_end_line_with_status_500_and_keeps_the_model_time(self):
        response, logs, lines = self.post("/chat/_o2/boom", json={"question": SECRET_BODY})
        self.assertEqual(response.status_code, 500)
        self.assertEqual(len(lines), 1, logs.output)
        fields = parsed(lines[0])
        self.assertEqual((fields["status"], fields["calls"]), ("500", "1"))
        self.assertGreaterEqual(int(fields["model"]), 40)
        self.assertNotIn("deliberate", lines[0])  # the exception's message is for the traceback line, not this one

    def test_the_60_second_cap_logs_one_end_line_with_status_504(self):
        with patch.dict(os.environ, {"TUTOR_REQUEST_CAP_SECONDS": "1"}):
            response, logs, lines = self.post("/tutor/_o2/slow")
        self.assertEqual(response.status_code, 504)
        self.assertEqual(len(lines), 1, logs.output)
        fields = parsed(lines[0])
        self.assertEqual(fields["status"], "504")
        self.assertGreaterEqual(int(fields["duration"]), 990)
        self.assertEqual(fields["calls"], "1")  # the call still running when the 504 went out is in it, up to that moment
        self.assertGreaterEqual(int(fields["model"]), 900)
        self.assertLessEqual(int(fields["model"]), int(fields["duration"]))
        # The stuck call finishes later, after the end line: it writes its own line, once.
        with self.assertLogs("request_watch", "INFO") as late:
            time.sleep(1.6)
        background = [line for line in late.output if "Background done" in line]
        self.assertEqual(len(background), 1, late.output)
        self.assertRegex(background[0], r"Background done request_id=%s feature=tutor_general model_ms=\d+ after_end_ms=\d+"
                         % response.headers["x-request-id"])
        self.assertEqual(len(end_lines(late)), 0)  # and no second end line

    def test_every_post_has_exactly_one_end_line_for_each_start_line(self):
        with self.assertLogs("request_watch", "INFO") as logs:
            for path in ("/chat/_o2/ok", "/chat/_o2/validated", "/chat/_o2/three", "/chat/_o2/missing"):
                self.client.post(path, json={})
        starts = [line for line in logs.output if "Request start" in line]
        ends = end_lines(logs)
        self.assertEqual(len(starts), 4)
        self.assertEqual(len(ends), 4)
        ids = lambda lines: sorted(re.search(r"request_id=([0-9a-f]{12})", line).group(1) for line in lines)
        self.assertEqual(ids(starts), ids(ends))


class ModelTimeTests(EndLineCase):
    def test_calls_in_a_row_add_up_and_are_counted(self):
        _, _, lines = self.post("/chat/_o2/three")
        fields = parsed(lines[0])
        self.assertEqual(fields["calls"], "3")
        self.assertGreaterEqual(int(fields["model"]), 290)

    def test_calls_that_overlap_in_threads_count_their_wall_time_once_and_never_exceed_the_duration(self):
        _, _, lines = self.post("/chat/_o2/overlap")
        fields = parsed(lines[0])
        self.assertEqual(fields["calls"], "2")
        model, duration = int(fields["model"]), int(fields["duration"])
        self.assertGreaterEqual(model, 390)
        self.assertLess(model, 700)  # two 0.4 s calls at once are about 0.4 s, not 0.8 s
        self.assertLessEqual(model, duration)
        self.assertEqual(int(fields["server"]), duration - model)

    def test_a_call_that_outlives_the_response_is_left_out_and_logged_on_its_own_line(self):
        BACKGROUND_RAN.clear()
        with self.assertLogs("request_watch", "INFO") as logs:
            response = self.client.post("/chat/_o2/background")
            self.assertTrue(BACKGROUND_RAN.wait(5))
            time.sleep(0.1)
        request_id = response.headers["x-request-id"]
        fields = parsed(end_lines(logs, request_id)[0])
        self.assertIn(fields["calls"], ("0", "1"))  # started just before or just after the last byte
        self.assertLess(int(fields["model"]), 100)  # the 0.5 s of the background call is not in the request's time
        background = [line for line in logs.output if "Background done" in line and request_id in line]
        self.assertEqual(len(background), 1, logs.output)
        self.assertRegex(background[0], r"feature=chat_title model_ms=[45]\d\d after_end_ms=\d+")

    def test_a_failing_model_call_is_still_timed_and_its_error_still_raised(self):
        record = request_watch._Request("abc123abc123", "POST", "/chat", None)
        token = request_watch._current.set(record)
        try:
            boom = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(
                create=lambda **kw: (time.sleep(0.05), (_ for _ in ()).throw(ValueError("provider down")))[1])))
            with self.assertRaises(ValueError):
                llm_calls.chat(boom, "tutor_short", messages=[])
        finally:
            request_watch._current.reset(token)
        self.assertEqual((record.model_calls, record.model_active), (1, 0))
        self.assertGreaterEqual(record.model_total, 0.04)

    def test_outside_a_request_a_model_call_is_untouched(self):
        self.assertIsNone(request_watch.current_record())
        ask_model(0.01)

    def test_the_wrapper_keeps_the_chat_signature_and_doc(self):
        self.assertEqual(llm_calls.chat.__name__, "_chat")
        self.assertIn("client.chat.completions.create", llm_calls.chat.__doc__)


class DatabaseTimeTests(EndLineCase):
    def test_database_round_trips_are_counted_and_timed_on_the_end_line(self):
        response, logs, lines = self.post("/chat/_o2/db")
        fields = parsed(lines[0])
        self.assertEqual(fields["db_calls"], "3")
        self.assertGreaterEqual(int(fields["db_ms"]), 150)
        self.assertLessEqual(int(fields["db_ms"]), int(fields["server"]))

    def test_a_request_without_the_database_logs_zero(self):
        response, logs, lines = self.post("/chat/_o2/ok")
        self.assertEqual((parsed(lines[0])["db_calls"], parsed(lines[0])["db_ms"]), ("0", "0"))

    def test_outside_a_request_a_round_trip_is_untouched(self):
        with slow_database(0) as database:
            self.assertEqual(database.get("http://db.test/x").status_code, 200)


class StreamingTests(EndLineCase):
    def test_a_streamed_reply_is_timed_to_its_last_byte(self):
        started = time.monotonic()
        with self.assertLogs("request_watch", "INFO") as logs:
            with self.client.stream("POST", "/chat/_o2/stream") as response:
                first_byte = time.monotonic() - started
                body = b"".join(response.iter_bytes())
        self.assertEqual(len(body), 40)
        fields = parsed(end_lines(logs, response.headers["x-request-id"])[0])
        self.assertEqual(fields["status"], "200")
        self.assertGreaterEqual(int(fields["duration"]), 590)  # four chunks 0.15 s apart: not the time of the headers
        self.assertEqual(len(end_lines(logs, response.headers["x-request-id"])), 1)


class WhichRequestsTests(EndLineCase):
    def test_a_plain_get_that_works_has_no_start_and_no_end_line(self):
        with self.assertLogs("request_watch", "INFO") as logs:
            request_id = self.client.get("/_o2/plain").headers["x-request-id"]
        self.assertEqual(len(logs.output), 1)  # one short line, in place of uvicorn's access log (C-01B)
        self.assertRegex(logs.output[0], rf"Request served request_id={request_id} method=GET path=/_o2/plain status=200 duration_ms=\d+$")

    def test_a_fast_tutor_poll_is_quiet_and_a_slow_one_gets_an_end_line(self):
        with self.assertLogs("request_watch", "INFO") as logs:
            self.client.get("/tutor/_o2/poll")
        self.assertEqual(["Request served" in line for line in logs.output], [True])
        with patch.object(request_watch, "SLOW_READ_MS", 200):
            with self.assertLogs("request_watch", "INFO") as logs:
                response = self.client.get("/tutor/_o2/poll")
        lines = end_lines(logs, response.headers["x-request-id"])
        self.assertEqual(len(lines), 1)
        self.assertEqual(parsed(lines[0])["method"], "GET")

    def test_a_5xx_on_any_path_gets_an_end_line(self):
        @main.app.get("/_o2/five-hundred")
        def five_hundred():
            raise RuntimeError("x")
        with self.assertLogs("request_watch", "INFO") as logs:
            response = self.client.get("/_o2/five-hundred")
        self.assertEqual(parsed(end_lines(logs, response.headers["x-request-id"])[0])["status"], "500")


class PrivacyTests(EndLineCase):
    def test_nothing_private_is_in_the_end_line_only_the_known_fields(self):
        token = jwt_with({"sub": "user-id-1234", "email": EMAIL})
        headers = {"Authorization": "Bearer " + token, "Cookie": "session=cookie-secret", "X-Secret": "header-secret"}
        for path in ("/chat/_o2/ok", "/chat/_o2/boom", "/chat/_o2/validated"):
            response, logs, lines = self.post(path + "?token=query-secret", json={"question": SECRET_BODY}, headers=headers)
            self.assertEqual(len(lines), 1)
            parsed(lines[0])  # the whole line is the known fields, nothing else
            everything = "\n".join(logs.output)
            for private in (SECRET_BODY, EMAIL, token, "the-signature-must-not-appear", "cookie-secret", "header-secret",
                            "query-secret", "user-id-1234", "Authorization"):
                self.assertNotIn(private, everything)

    def test_a_path_with_control_characters_is_not_repeated_so_it_cannot_forge_a_line(self):
        with self.assertLogs("request_watch", "INFO") as logs:
            response = self.client.post("/chat/_o2/x%0AFORGED%1B")
        lines = end_lines(logs, response.headers["x-request-id"])
        self.assertEqual(len(lines), 1)
        self.assertNotIn("FORGED", lines[0])  # no route: the address is not repeated at all (C-01B)
        self.assertEqual(parsed(lines[0])["path"], "unmatched")


class AsgiTests(unittest.TestCase):
    """The middleware alone, with an app written for the case."""

    def run_app(self, app, receive_messages=()):
        sent = []
        queue = list(receive_messages)

        async def receive():
            if queue:
                return queue.pop(0)
            await asyncio.sleep(60)

        async def send(message):
            sent.append(message)

        scope = {"type": "http", "method": "POST", "path": "/chat", "headers": [], "state": {}}
        failure = []

        async def go():
            try:
                await request_watch.RequestWatchMiddleware(app)(scope, receive, send)
            except BaseException as error:  # noqa: BLE001
                failure.append(error)

        with self.assertLogs("request_watch", "INFO") as logs:
            asyncio.run(go())
        return sent, failure, end_lines(logs), logs

    def test_a_client_that_leaves_mid_stream_is_status_499(self):
        async def app(scope, receive, send):
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"a", "more_body": True})
            if (await receive())["type"] == "http.disconnect":
                return  # a streaming response stops writing when the client is gone

        sent, failure, lines, _ = self.run_app(app, [{"type": "http.disconnect"}])
        self.assertEqual(len(lines), 1, lines)
        self.assertEqual(parsed(lines[0])["status"], "499")

    def test_a_request_the_server_cancels_is_status_499_and_still_cancelled(self):
        async def app(scope, receive, send):
            await asyncio.sleep(60)

        async def go():
            scope = {"type": "http", "method": "POST", "path": "/chat", "headers": [], "state": {}}
            task = asyncio.ensure_future(request_watch.RequestWatchMiddleware(app)(scope, lambda: asyncio.sleep(60), lambda m: None))
            await asyncio.sleep(0.05)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task

        with self.assertLogs("request_watch", "INFO") as logs:
            asyncio.run(go())
        lines = end_lines(logs)
        self.assertEqual(len(lines), 1)
        self.assertEqual(parsed(lines[0])["status"], "499")

    def test_an_exception_that_reaches_the_middleware_is_status_500_with_the_class_name_only(self):
        async def app(scope, receive, send):
            raise KeyError("a-private-message")

        _, failure, lines, logs = self.run_app(app)
        self.assertEqual(len(lines), 1)
        fields = parsed(lines[0])
        self.assertEqual((fields["status"], fields["error"]), ("500", "KeyError"))
        self.assertNotIn("a-private-message", "\n".join(logs.output))
        self.assertIsInstance(failure[0], KeyError)  # and it is raised on, as before

    def test_a_reply_that_stops_after_the_headers_is_one_line_with_the_status_it_had(self):
        async def app(scope, receive, send):
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"a", "more_body": True})

        _, _, lines, _ = self.run_app(app)
        self.assertEqual(len(lines), 1)
        self.assertEqual(parsed(lines[0])["status"], "200")

    def test_an_app_that_never_answers_is_a_500_not_a_missing_line(self):
        async def app(scope, receive, send):
            return

        _, _, lines, _ = self.run_app(app)
        self.assertEqual(parsed(lines[0])["status"], "500")
        self.assertEqual(parsed(lines[0])["error"], "NoResponse")

    def test_a_reply_sent_in_pieces_is_timed_to_the_last_piece(self):
        async def app(scope, receive, send):
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"a", "more_body": True})
            await asyncio.sleep(0.3)
            await send({"type": "http.response.body", "body": b"b", "more_body": False})

        _, _, lines, _ = self.run_app(app)
        self.assertEqual(len(lines), 1)
        self.assertGreaterEqual(int(parsed(lines[0])["duration"]), 290)


if __name__ == "__main__":
    unittest.main()
