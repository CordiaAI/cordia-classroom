"""Retain written grading (backend/services/llm.py grade_written_answer): the reply is held to a fixed schema, and a
reply with no usable verdict (refusal, empty) is asked once more before the student sees an error."""
import os
import sys
from types import SimpleNamespace as N

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

import services.llm as llm  # noqa: E402


def _fake(monkeypatch, replies):
    calls = []
    replies = iter(replies)

    def chat(client, feature, **kw):
        calls.append(kw["response_format"]["type"])
        return N(choices=[N(message=N(content=next(replies)), finish_reason="stop", stop_reason="end_turn")])

    monkeypatch.setattr(llm, "chat", chat)
    monkeypatch.setattr(llm, "get_openai_client", lambda: None)
    return calls


def test_second_try_rescues_an_unusable_reply(monkeypatch):
    calls = _fake(monkeypatch, ["", '{"reasoning": "x", "verdict": "partial", "feedback": "You missed the third requirement."}'])
    assert llm.grade_written_answer("Q", "A", "B") == {"credit": 0.5, "explanation": "You missed the third requirement."}
    assert calls == ["json_schema", "json_schema"]


def test_gives_up_after_two_tries(monkeypatch):
    calls = _fake(monkeypatch, ["", '{"verdict": "incorrect"}'])
    assert llm.grade_written_answer("Q", "A", "B") == {}
    assert len(calls) == 2
