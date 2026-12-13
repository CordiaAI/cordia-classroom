"""POST /chat with Accept: text/event-stream (backend/services/tutor_stream.py): the same turn as POST /chat, its text sent
while the model writes it. The real app runs on the local stack (database in memory, the model mocked)."""
import contextvars
import json
import os
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import smoke_local_harness as harness  # noqa: E402

from services import llm_calls, tutor_crisis, tutor_stream  # noqa: E402

ORIGIN = "https://classroom.cordiaai.io"


def headers(stream=True):
    return {"Authorization": f"Bearer {harness.FAKE_TOKEN}", "Origin": ORIGIN,
            **({"Accept": "text/event-stream"} if stream else {})}


def session(base):
    return httpx.get(base + "/tutor/session", headers=headers(False), timeout=10).json()


def events(base, current, question="Explain osmosis."):
    """Every event of one streamed turn, in order: (name, data); a ping comment is ("ping", None)."""
    found, name = [], None
    with httpx.stream("POST", base + "/chat", headers=headers(), timeout=20, json={
            "question": question, "content": "", "session_id": current["id"],
            "conversation_version": current["conversation_version"]}) as response:
        assert response.headers["content-type"].startswith("text/event-stream"), response.headers["content-type"]
        for line in response.iter_lines():
            if line.startswith(": "):
                found.append(("ping", None))
            elif line.startswith("event: "):
                name = line[len("event: "):]
            elif line.startswith("data: "):
                found.append((name, json.loads(line[len("data: "):])))
    return found


def writing(*pieces, tool=None):
    """A mocked agent step that writes its answer in pieces, as Claude's stream does (tool: the step turns to that read)."""
    state = {"calls": 0}

    def step(system, messages, tools, last=False):
        state["calls"] += 1
        if tool and state["calls"] == 1:
            tutor_stream.delta("Let me look. ")
            tutor_stream.reset()
            return llm_calls.AgentStep("Let me look.", [llm_calls.ToolCall("call-1", tool, {})])
        for piece in pieces:
            tutor_stream.delta(piece)
            time.sleep(0.02)
        return llm_calls.AgentStep("".join(pieces), [])
    return step


class StreamedTurn(unittest.TestCase):
    def test_the_answer_arrives_in_pieces_then_the_saved_reply(self):
        with harness.local_stack() as env, patch("services.tutor_agent.model_step", side_effect=writing("Osmosis is ", "water moving ", "across a membrane.")):
            base = env["API_URL"]
            found = events(base, session(base))
            names = [name for name, _ in found]
            self.assertEqual(names[:3], ["delta", "delta", "delta"])
            self.assertEqual("".join(data["text"] for name, data in found if name == "delta"), "Osmosis is water moving across a membrane.")
            self.assertEqual(names[-1], "done")
            done = found[-1][1]
            self.assertEqual(done["status"], 200)
            self.assertEqual(done["body"]["answer"], "Osmosis is water moving across a membrane.")
            # Saved like any turn: the session holds the reply and is idle again.
            after = session(base)
            self.assertEqual(after["status"], "idle")
            self.assertEqual(after["messages"][-1]["text"], "Osmosis is water moving across a membrane.")

    def test_a_step_that_turns_to_a_tool_resets_its_text(self):
        with harness.local_stack() as env, patch("services.tutor_agent.model_step", side_effect=writing("Here it is.", tool="list_guides")):
            base = env["API_URL"]
            names = [name for name, _ in events(base, session(base))]
            self.assertEqual(names[:2], ["delta", "reset"])
            self.assertEqual(names[-1], "done")

    def test_without_the_accept_header_the_reply_is_plain_json(self):
        with harness.local_stack() as env:
            base = env["API_URL"]
            current = session(base)
            response = httpx.post(base + "/chat", headers=headers(stream=False), timeout=20, json={
                "question": "Say ready.", "content": "", "session_id": current["id"],
                "conversation_version": current["conversation_version"]})
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.headers["content-type"].startswith("application/json"))
            self.assertEqual(response.json()["answer"], "ready.")

    def test_a_crisis_message_gets_the_supportive_reply_and_no_model_text(self):
        with harness.local_stack() as env:
            base = env["API_URL"]
            found = events(base, session(base), "I want to kill myself")
            self.assertEqual([name for name, _ in found if name != "ping"], ["done"])
            self.assertEqual(found[-1][1]["body"]["answer"], tutor_crisis.CRISIS_TEXT)
            self.assertEqual(harness.CALLS["model"], 0)

    def test_a_refusal_is_an_error_event_with_the_status_post_chat_would_send(self):
        with harness.local_stack(limit_reached=True) as env:
            base = env["API_URL"]
            found = events(base, session(base))
            self.assertEqual(found[-1][0], "error")
            self.assertEqual(found[-1][1]["status"], 402)
            self.assertEqual(found[-1][1]["body"]["detail"]["code"], "limit_reached")


class StreamedTurnPastTheCap(unittest.TestCase):
    def setUp(self):
        patcher = patch.dict(os.environ, {"TUTOR_REQUEST_CAP_SECONDS": "1"})
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_past_the_cap_the_stream_ends_with_a_504_the_turn_is_released_and_the_late_finish_writes_nothing(self):
        with harness.local_stack(chat_delay=3) as env:
            base = env["API_URL"]
            current = session(base)
            started = time.monotonic()
            found = events(base, current)
            self.assertLess(time.monotonic() - started, 2.5)
            self.assertEqual(found[-1][0], "error")
            self.assertEqual(found[-1][1]["status"], 504)
            self.assertIn("took too long", found[-1][1]["body"]["detail"])
            time.sleep(0.5)
            after = session(base)
            self.assertEqual(after["status"], "idle")
            self.assertEqual(after["conversation_version"], current["conversation_version"])
            self.assertEqual(after["last_action_result"]["status"], "failed")
            time.sleep(2.8)  # the stuck model call finishes late: nothing is saved
            late = session(base)
            self.assertEqual(late["conversation_version"], current["conversation_version"])
            self.assertFalse(any(message.get("text") == "ready." for message in late["messages"]))


class ClaudeEvents(unittest.TestCase):
    """llm_calls._stream_event: what of Claude's stream reaches the student."""

    def setUp(self):
        self.sent = []
        self.token = tutor_stream.attach(self.sent.append)
        self.addCleanup(tutor_stream.detach, self.token)

    def test_text_is_sent_and_a_tool_call_resets_it_except_reply_info(self):
        llm_calls._stream_event(SimpleNamespace(type="content_block_delta", delta=SimpleNamespace(type="text_delta", text="Hi")))
        llm_calls._stream_event(SimpleNamespace(type="content_block_delta", delta=SimpleNamespace(type="input_json_delta", partial_json="{")))
        llm_calls._stream_event(SimpleNamespace(type="content_block_start", content_block=SimpleNamespace(type="tool_use", name="reply_info")))
        llm_calls._stream_event(SimpleNamespace(type="content_block_start", content_block=SimpleNamespace(type="tool_use", name="list_guides")))
        self.assertEqual(self.sent, [{"event": "delta", "text": "Hi"}, {"event": "reset"}])

    def test_only_the_agents_own_steps_stream(self):
        self.assertTrue(tutor_stream.streaming("tutor_agent"))
        self.assertFalse(tutor_stream.streaming("tutor_match_check"))
        self.assertFalse(contextvars.Context().run(tutor_stream.streaming, "tutor_agent"))  # no stream asked: nothing sent

if __name__ == "__main__":
    unittest.main()
