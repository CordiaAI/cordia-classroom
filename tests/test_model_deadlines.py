"""SCALE1: every model call has a whole-call deadline and holds one of MODEL_SLOTS while it runs; the crisis check is
exempt from both (never queued, refused or given a deadline by this code), and it still answers when every slot is taken.
Every model call is faked: no test calls a paid API."""
import asyncio
import json
import sys
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

import anthropic  # noqa: E402
import httpx2  # noqa: E402  (the HTTP library the Anthropic SDK runs on)

import main  # noqa: E402
from services import llm_calls, tutor_crisis  # noqa: E402


def openai_client(answer="ok", seen=None):
    def create(**kwargs):
        if seen is not None:
            seen.append(kwargs)
        return SimpleNamespace(usage=None, choices=[SimpleNamespace(message=SimpleNamespace(content=answer, tool_calls=None),
                                                                    finish_reason="stop", stop_reason=None)])
    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)),
                           with_options=lambda **_: openai_client(answer, seen))


class StalledStream:
    """A Claude stream that never finishes until it is closed."""
    def __init__(self):
        self.closed = threading.Event()
        self.current_message_snapshot = SimpleNamespace(usage=None)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def close(self):
        self.closed.set()

    def get_final_message(self):
        if not self.closed.wait(5):
            raise AssertionError("the stream was never closed")
        raise RuntimeError("stream closed")


def claude_client(stream):
    return SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(stream=lambda **_: stream)))


class Slots(unittest.TestCase):
    def setUp(self):
        self.patches = [patch("services.models.ANTHROPIC", False), patch.object(llm_calls, "_slots", threading.BoundedSemaphore(1)),
                        patch.object(llm_calls, "REQUEST_WAIT_SECONDS", 0.05), patch.object(llm_calls, "BACKGROUND_WAIT_SECONDS", 0.05)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    def test_the_exempt_set_is_the_crisis_check(self):
        self.assertEqual(llm_calls.EXEMPT, {tutor_crisis.FEATURE})
        self.assertIsNone(llm_calls.deadline_for(tutor_crisis.FEATURE))

    def test_a_call_waits_for_a_slot_then_is_refused_as_busy(self):
        llm_calls._slots.acquire()
        started = time.monotonic()
        with self.assertRaises(llm_calls.ModelBusy):
            llm_calls.chat(openai_client(), "tutor_short", messages=[{"role": "user", "content": "q"}])
        self.assertLess(time.monotonic() - started, 1)

    def test_a_slot_is_freed_after_a_call_and_after_a_failure(self):
        llm_calls.chat(openai_client(), "tutor_short", messages=[{"role": "user", "content": "q"}])
        broken = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=MagicMock(side_effect=RuntimeError("x")))))
        with self.assertRaises(RuntimeError):
            llm_calls.chat(broken, "tutor_short", messages=[{"role": "user", "content": "q"}])
        self.assertTrue(llm_calls._slots.acquire(timeout=0))

    def test_the_crisis_check_answers_with_every_slot_taken(self):
        llm_calls._slots.acquire()
        client = openai_client(json.dumps({"first_person_crisis": True}))
        with patch("services.llm.get_openai_client", return_value=client):
            started = time.monotonic()
            self.assertEqual(tutor_crisis.check_answer("no one would miss me"), (True, ""))
        self.assertLess(time.monotonic() - started, 0.05)

    def test_the_crisis_check_keeps_its_own_timeout_and_gets_no_deadline(self):
        seen = []
        with patch("services.llm.get_openai_client", return_value=openai_client(json.dumps({"first_person_crisis": False}), seen)):
            tutor_crisis.check_answer("no one would miss me")
        self.assertEqual(seen[0]["timeout"], tutor_crisis.CHECK_TIMEOUT_SECONDS)

    def test_other_calls_get_their_role_deadline_as_the_timeout(self):
        seen = []
        llm_calls.chat(openai_client(seen=seen), "tutor_short", messages=[{"role": "user", "content": "q"}])
        self.assertEqual(seen[0]["timeout"], llm_calls.deadline_for("tutor_short"))

    def test_the_tutor_agent_holds_a_slot_too(self):
        llm_calls._slots.acquire()
        with self.assertRaises(llm_calls.ModelBusy):
            llm_calls.agent_call(openai_client(), "tutor_agent", system=["p"], messages=[{"role": "user", "content": "q"}], tools=[])


class ClaudeDeadline(unittest.TestCase):
    def test_a_stalled_stream_is_closed_at_the_deadline(self):
        stream = StalledStream()
        with patch("services.models.ANTHROPIC", True), patch.dict("os.environ", {"MODEL_DEADLINE_LIGHT_SECONDS": "0.2"}):
            started = time.monotonic()
            with self.assertRaises(llm_calls.ModelDeadline):
                llm_calls.chat(claude_client(stream), "tutor_short", messages=[{"role": "user", "content": "q"}])
        self.assertLess(time.monotonic() - started, 2)
        self.assertTrue(stream.closed.is_set())

    def test_a_stream_that_ends_quietly_after_the_deadline_is_not_an_answer(self):
        class Quiet(StalledStream):
            def get_final_message(self):
                self.closed.wait(5)
                return SimpleNamespace(content=[SimpleNamespace(type="text", text="half an ans")], stop_reason=None,
                                       usage=SimpleNamespace(input_tokens=1, output_tokens=1))
        with patch("services.models.ANTHROPIC", True), patch.dict("os.environ", {"MODEL_DEADLINE_LIGHT_SECONDS": "0.2"}):
            with self.assertRaises(llm_calls.ModelDeadline):
                llm_calls.chat(claude_client(Quiet()), "tutor_short", messages=[{"role": "user", "content": "q"}])

    def test_the_crisis_check_never_gets_a_whole_call_timer(self):
        message = SimpleNamespace(content=[SimpleNamespace(type="text", text='{"first_person_crisis": true}')], stop_reason="end_turn",
                                  usage=SimpleNamespace(input_tokens=1, output_tokens=1))
        stream = MagicMock()
        stream.__enter__.return_value = stream
        stream.get_final_message.return_value = message
        with patch("services.models.ANTHROPIC", True), patch.object(llm_calls._watchdog, "watch", side_effect=AssertionError("timed")):
            llm_calls.chat(claude_client(stream), tutor_crisis.FEATURE, **tutor_crisis.check_request("x"))


def sdk_client(requests):
    """The real Anthropic SDK over a pretend network: what it refuses to send fails here as it does in production."""
    def answer(request):
        requests.append(request)
        events = [
            {"type": "message_start", "message": {"id": "m", "type": "message", "role": "assistant", "model": "claude", "content": [],
                                                  "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1}}},
            {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "hello"}},
            {"type": "content_block_stop", "index": 0},
            {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 1}},
            {"type": "message_stop"},
        ]
        body = "".join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in events)
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, text=body)
    return anthropic.Anthropic(api_key="test", max_retries=0, http_client=httpx2.Client(transport=httpx2.MockTransport(answer)))


class ClaudeRequest(unittest.TestCase):
    """The deadline handed to the real SDK. With httpx.Timeout it refused every call, so no guide, quiz or grading ran,
    and the stand-in clients above never noticed."""
    def call(self, feature, **kwargs):
        requests = []
        with patch("services.models.ANTHROPIC", True), patch.object(llm_calls, "log_usage"):
            reply = llm_calls.chat(sdk_client(requests), feature, messages=[{"role": "user", "content": "q"}], **kwargs)
        self.assertEqual(reply.choices[0].message.content, "hello")
        self.assertEqual(len(requests), 1)
        return requests[0].extensions["timeout"]

    def test_every_role_reaches_claude_with_its_deadline(self):
        for feature in ("study_guide", "practice_grade", "handwriting"):  # build, light, vision
            with self.subTest(feature=feature):
                timeout = self.call(feature)
                self.assertEqual(timeout["read"], min(llm_calls.deadline_for(feature), 120.0))
                self.assertEqual(timeout["connect"], 10.0)

    def test_a_calls_own_timeout_reaches_claude(self):
        self.assertEqual(self.call("tutor_status", timeout=7)["read"], 7)


class QueuedStudySets(unittest.TestCase):
    def run_job(self, attempts):
        from services import generation_jobs
        updates, failed = [], []
        with patch.object(generation_jobs, "_request_for", return_value=({}, "enough text to build from", {"notes": True, "study_guide": True, "flashcards": True})), \
                patch.object(generation_jobs, "_update", side_effect=lambda job_id, fields: updates.append(fields)), \
                patch.object(generation_jobs, "fail", side_effect=lambda job_id, message: failed.append(message)), \
                patch("services.entitlements.reserve", return_value="key"), patch("services.entitlements.release") as release, \
                patch("routers.materials.build_materials", side_effect=llm_calls.ModelBusy("guide")):
            generation_jobs._run({"id": "job-1", "user_id": "student-1", "attempts": attempts})
        release.assert_called_once()
        return updates, failed

    def test_a_busy_build_goes_back_in_the_queue_then_fails_after_its_tries(self):
        updates, failed = self.run_job(1)
        self.assertIn({"status": "queued", "progress": 0}, updates)
        self.assertEqual(failed, [])
        updates, failed = self.run_job(2)
        self.assertNotIn({"status": "queued", "progress": 0}, updates)
        self.assertEqual(len(failed), 1)


class Answers(unittest.TestCase):
    def run_handler(self, handler, error):
        request = SimpleNamespace(scope={"path": "/x"}, state=SimpleNamespace(request_id="r1"), url=SimpleNamespace(path="/chat"))
        return asyncio.run(handler(request, error))

    def test_busy_is_a_503_with_retry_after(self):
        response = self.run_handler(main.model_busy, llm_calls.ModelBusy("tutor_short"))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.headers["retry-after"], str(llm_calls.RETRY_AFTER_SECONDS))

    def test_a_deadline_is_a_504_and_still_a_timeout(self):
        self.assertTrue(issubclass(llm_calls.ModelDeadline, TimeoutError))
        self.assertEqual(self.run_handler(main.model_deadline, llm_calls.ModelDeadline("x")).status_code, 504)


if __name__ == "__main__":
    unittest.main()
