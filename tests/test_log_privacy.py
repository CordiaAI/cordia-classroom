"""C-01B: nothing private reaches the backend's log. The whole pipeline runs as in production (the Dockerfile's own
uvicorn command, in its own process, everything it writes captured) and is sent made-up private values every way a
request can carry them. Every made-up value holds MARK, so one search of the output covers them all."""
import ast
import http.client
import json
import logging
import os
import pathlib
import re
import socket
import subprocess
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
sys.path.insert(0, str(BACKEND))
os.environ.setdefault("SUPABASE_URL", "http://localhost")
os.environ.setdefault("SUPABASE_KEY", "test")

import main  # noqa: E402
from services import log_scrub, request_watch  # noqa: E402

MARK = "zqxsynthetic"
STUDENT = "00000000-0000-4000-8000-00000000abcd"
FEED_KEY = "0123456789abcdef0123456789abcdef"
EMAIL = f"{MARK}@example.edu"
PRIVATE = (MARK, STUDENT, FEED_KEY)


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class FakeDatabase(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(401 if self.path.startswith("/auth/") else 200)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(b"[]")

    def log_message(self, *args):
        pass


class Server:
    """The backend in its own process, started with the Dockerfile's command (plus `extra`)."""

    def __init__(self, extra=()):
        self.database = HTTPServer(("127.0.0.1", 0), FakeDatabase)
        threading.Thread(target=self.database.serve_forever, daemon=True).start()
        command = json.loads(re.search(r"^CMD (\[.*\])$", (BACKEND / "Dockerfile").read_text(), re.M).group(1))
        self.port = free_port()
        command[command.index("--port") + 1] = str(self.port)
        command[command.index("--host") + 1] = "127.0.0.1"
        command[command.index("main:app")] = "log_privacy_app:app"
        env = {**os.environ, "SUPABASE_URL": f"http://127.0.0.1:{self.database.server_port}", "SUPABASE_KEY": "eyJhbGciOiJIUzI1NiJ9.e30.x",
               "SUPABASE_SERVICE_ROLE_KEY": "eyJhbGciOiJIUzI1NiJ9.e30.x", "RETAIN_SIGNING_KEY": "test", "PYTHONUNBUFFERED": "1", "NO_PROXY": "*"}
        self.process = subprocess.Popen([sys.executable, "-m", *command, *extra], cwd=ROOT / "tests", env=env,
                                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.lines = []
        self.reader = threading.Thread(target=lambda: self.lines.extend(iter(self.process.stdout.readline, "")), daemon=True)
        self.reader.start()
        for _ in range(200):
            try:
                socket.create_connection(("127.0.0.1", self.port), 0.2).close()
                return
            except OSError:
                time.sleep(0.1)
        self.stop()
        raise AssertionError("the backend did not start:\n" + "".join(self.lines))

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        try:
            data = json.dumps(body) if isinstance(body, dict) else body
            connection.request(method, path, data, {"content-type": "application/json", **(headers or {})})
            response = connection.getresponse()
            try:
                response.read()
            except http.client.IncompleteRead:
                pass
            return response.status, response.headers.get("x-request-id")
        finally:
            connection.close()

    def raw(self, data: bytes):
        with socket.create_connection(("127.0.0.1", self.port), 5) as sock:
            sock.sendall(data)
            sock.settimeout(3)
            try:
                sock.recv(4096)
            except OSError:
                pass

    def stop(self) -> str:
        time.sleep(0.5)
        self.process.terminate()
        try:
            self.process.wait(25)
        except subprocess.TimeoutExpired:
            self.process.kill()
        self.reader.join(5)
        self.database.shutdown()
        self.database.server_close()
        self.process.stdout.close()
        return "".join(self.lines)


class PipelineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server = Server()
        cls.answers = {}
        try:
            def go(name, *args, **kwargs):
                cls.answers[name] = server.request(*args, **kwargs)
            note = {"note": f"{MARK} my essay about home", "id": STUDENT, "email": EMAIL,
                    "address": f"https://user:{MARK}@school.example/feeds/{MARK}.ics?token={MARK}"}
            token = {"authorization": f"Bearer eyJhbGciOiJIUzI1NiJ9.{MARK}.{MARK}"}
            go("ok", "GET", f"/_log/{MARK}/ok?q={MARK}%20{EMAIL.replace('@', '%40')}")
            go("search", "GET", f"/search?q={MARK}", headers=token)
            go("feed", "GET", f"/calendar-feed/{STUDENT}.{FEED_KEY}.ics")
            go("guide", "GET", f"/guides/{STUDENT}?title={MARK}", headers=token)
            go("unknown", "GET", f"/{MARK}/{STUDENT}?key={FEED_KEY}")
            go("wrong method", "DELETE", f"/calendar-feed/{STUDENT}.{FEED_KEY}.ics")
            go("made-up method", MARK.upper(), f"/{MARK}")
            go("bad json", "POST", "/auth/refresh", f'{{"refresh_token": "{MARK}')
            go("bad field", "POST", "/auth/refresh", {"refresh_token": [MARK]})
            go("raise", "POST", f"/_log/{MARK}/raise", note)
            go("database", "POST", f"/_log/{MARK}/database", note)
            go("handled", "POST", f"/_log/{MARK}/handled", note)
            go("task", "POST", f"/_log/{MARK}/task")
            go("stream", "GET", f"/_log/{MARK}/stream")
            server.raw(f"BROKEN {MARK} {STUDENT}\r\n\r\n".encode())
            server.raw((f"GET /{MARK}?q={MARK} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"
                        "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n").encode())
        finally:
            cls.output = server.stop()

    def line(self, name: str, start: str) -> str:
        request_id = self.answers[name][1]
        found = [line for line in self.output.splitlines() if f"{start} request_id={request_id} " in line]
        self.assertEqual(len(found), 1, f"{name}: {found}")
        return found[0]

    def test_no_private_value_reaches_the_output(self):
        lower = self.output.lower()
        for value in PRIVATE:
            at = lower.find(value)
            self.assertEqual(at, -1, self.output[max(0, at - 300):at + 200])

    def test_the_requests_did_what_the_test_means(self):
        self.assertEqual({name: status for name, (status, _) in self.answers.items()},
                         {"ok": 200, "search": 401, "feed": 404, "guide": 401, "unknown": 404, "wrong method": 405, "made-up method": 404,
                          "bad json": 422, "bad field": 422, "raise": 500, "database": 500, "handled": 409, "task": 200, "stream": 200})

    def test_every_request_can_still_be_followed(self):
        self.assertRegex(self.line("ok", "Request served"), r"method=GET path=/_log/\{name\}/ok status=200 duration_ms=\d+$")
        self.assertRegex(self.line("feed", "Request failed"), r"status=404 method=GET path=/calendar-feed/\{token\}\.ics$")
        self.assertRegex(self.line("guide", "Request failed"), r"status=401 method=GET path=/guides/\{guide_id\}$")
        self.assertRegex(self.line("unknown", "Request failed"), r"status=404 method=GET path=unmatched$")
        self.assertRegex(self.line("wrong method", "Request failed"), r"status=405 method=DELETE path=/calendar-feed/\{token\}\.ics$")
        self.assertRegex(self.line("made-up method", "Request failed"), r"method=OTHER path=unmatched$")
        self.assertRegex(self.line("raise", "Request start"), r"method=POST path=/_log/\{name\}/raise user=-$")
        self.assertRegex(self.line("raise", "Request end"), r"status=500 duration_ms=\d+ .*db_ms=\d+")
        self.assertRegex(self.line("handled", "Request end"), r"status=409 ")

    def test_an_error_still_says_what_and_where(self):
        self.assertIn("Unhandled request error request_id=" + self.answers["raise"][1], self.output)
        self.assertRegex(self.output, r"(?s)in fail\n.*?\nValueError\n\nThe above led to:\n.*?\nRuntimeError\n")
        self.assertIn("APIError code=23505", self.output)
        self.assertIn("handled: KeyError", self.output)
        self.assertRegex(self.output, r"A log line could not be formatted \(log_privacy_app:\d+\)")
        self.assertRegex(self.output, r"(?s)Uncaught error in a background thread\n.*?<lambda>.*?\nValueError")
        self.assertRegex(self.output, r"(?s)Task exception was never retrieved\n.*?in lost\n.*?\nValueError\n")
        self.assertRegex(self.output, r"log_privacy_app\.py:\d+: UserWarning\n")
        self.assertIn("ids [id] and [email] from https://school.example/[redacted]", self.output)

    def test_the_health_check_does_not_fill_the_log(self):
        self.assertNotIn("path=/ ", self.output)


class AccessLogTests(unittest.TestCase):
    def test_the_access_log_stays_off_even_when_the_server_is_started_with_it(self):
        server = Server(extra=("--access-log",))
        try:
            server.request("GET", f"/{MARK}?q={MARK}")
        finally:
            output = server.stop()
        self.assertIn("path=unmatched", output)
        self.assertNotIn(MARK, output)


class RouteTemplateTests(unittest.TestCase):
    def template(self, method, path):
        return request_watch.route_template({"type": "http", "app": main.app, "method": method, "path": path, "root_path": ""})

    def test_every_route_is_named_by_its_template(self):
        """FastAPI nests included routers; if an update hides them, everything becomes "unmatched" and this fails."""
        paths = main.app.openapi()["paths"]
        self.assertGreater(len(paths), 100)
        for template, methods in paths.items():
            for method in methods:
                got = self.template(method.upper(), re.sub(r"\{[^}]+\}", STUDENT, template))
                self.assertNotEqual(got, request_watch.UNMATCHED, template)
                self.assertNotIn(STUDENT, got)
                self.assertIn(got, paths)

    def test_a_broken_scope_never_fails_the_request(self):
        self.assertEqual(request_watch.route_template({"type": "http", "path": f"/{MARK}"}), "unmatched")


class ScrubTests(unittest.TestCase):
    def test_private_shapes_are_replaced_and_operational_ones_kept(self):
        for text in (STUDENT, f"{STUDENT}.{FEED_KEY}.ics", EMAIL, f"/calendar-feed/{MARK}", f"/x?q={MARK}", f"webcal://h.example/{MARK}",
                     f"Bearer {MARK}{MARK}", f"token={MARK}", f"sk-ant-{MARK}", f"cus_{MARK}", "203.0.113.9", "2001:db8:0:0:1::9", "2001:db8::9",
                     f"https://{MARK}:pw@h.example/a"):
            out = log_scrub.scrub(f"before {text} after")
            for value in (*PRIVATE, "203.0.113.9", "2001:db8"):
                self.assertNotIn(value, out)
            self.assertTrue(out.startswith("before ") and out.endswith(" after"), out)
        kept = ("Request end request_id=3f9a1c07d2be method=POST path=/guides/{guide_id} status=200 duration_ms=34512 at 20:35:44 "
                "user=9c1f0b2a7e44 model=claude-haiku-5-5 Uvicorn running on http://0.0.0.0:8080")
        self.assertEqual(log_scrub.scrub(kept), kept)

    def test_a_rate_limit_line_keeps_the_event_and_drops_who_and_where(self):
        record = logging.LogRecord("slowapi", logging.WARNING, "x", 1, "ratelimit %s (%s) exceeded at endpoint: %s",
                                   ("30 per 1 minute", MARK, f"/u/{MARK}"), None)
        log_scrub.ScrubFilter().filter(record)
        self.assertEqual(record.getMessage(), "Rate limit reached (30 per 1 minute)")

    def test_an_exception_group_and_a_cycle_are_written_without_messages(self):
        first, second = ValueError(MARK), KeyError(MARK)
        first.__context__, second.__context__ = second, first
        out = log_scrub.format_error(ExceptionGroup(MARK, [first, second]))
        self.assertNotIn(MARK, out)
        for name in ("ExceptionGroup", "ValueError", "KeyError"):
            self.assertIn(name, out)


class CallSiteTests(unittest.TestCase):
    """The filter can't recognise a name, a title or a sentence. So a log call may not be handed one: an exception goes in
    as itself (the filter writes its class), and never through an f-string, str(), .text or .detail."""

    def test_no_log_call_is_given_an_error_text_an_answer_or_an_account(self):
        allowed = {"chat.py request.url.path"}  # only POST /chat reaches it, and that address holds nothing
        bad = []
        for path in sorted(BACKEND.rglob("*.py")):
            if "scripts" in path.parts:
                continue  # run by hand, on the owner's machine
            for call in ast.walk(ast.parse(path.read_text())):
                if not isinstance(call, ast.Call) or not call.args:
                    continue
                if isinstance(call.func, ast.Name) and call.func.id == "print":
                    bad.append(f"{path.name}:{call.lineno} print")
                if not (isinstance(call.func, ast.Attribute) and call.func.attr in ("debug", "info", "warning", "error", "exception", "critical")
                        and re.search(r"^(logger|log|logging)\b", ast.unparse(call.func.value))):
                    continue
                for arg in call.args:
                    if isinstance(arg, ast.Constant):
                        continue
                    text = ast.unparse(arg)
                    in_words = isinstance(arg, ast.JoinedStr) and re.search(r"\{(e|exc|error|err|ex)\b(?!\))[}!:]", text)
                    if f"{path.name} {text}" not in allowed and (in_words or re.search(r"\bstr\((e|exc|error|err|ex)\)|\.(text|detail|content|url)\b|(?<!_who\()\buser_id\b|\bemail\b|\braw\b(?!\))", text)):
                        bad.append(f"{path.name}:{call.lineno} {text[:80]}")
        self.assertEqual(bad, [])


if __name__ == "__main__":
    unittest.main()
