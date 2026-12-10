"""The Tutor's voice guard: no slang or filler openers. (A general answer's unsupported specifics are no longer
found by word patterns here; a light model call checks them after the answer lands: tests/test_tutor_claims_check.py.)"""
import sys
from pathlib import Path
import unittest
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from main import app
from rate_limit import limiter
from routers import chat
from services.llm import answer_question
from services.tutor_voice import plain_opening

AUTH = {"Authorization": "Bearer test"}


class OpeningTests(unittest.TestCase):
    def test_slang_and_filler_openers_are_dropped(self):
        self.assertEqual(plain_opening("Yo, osmosis is water moving."), "Osmosis is water moving.")
        self.assertEqual(plain_opening("Yo! Let's go through it."), "Let's go through it.")
        self.assertEqual(plain_opening("Hey there! A tort is a civil wrong."), "A tort is a civil wrong.")
        self.assertEqual(plain_opening("Great question! Irony is a gap between words and meaning."), "Irony is a gap between words and meaning.")

    def test_ordinary_openings_are_kept(self):
        for text in ("You can solve this in two steps.", "Yoga aside, rest helps recovery.", "Superposition means both at once.", "Yo"):
            self.assertEqual(plain_opening(text), text)


class PromptTests(unittest.TestCase):
    def system_prompt(self, **kwargs):
        client = MagicMock()
        client.chat.completions.create.return_value.choices = [MagicMock(message=MagicMock(content="ok"))]
        with patch("services.llm.get_openai_client", return_value=client):
            answer_question(**kwargs)
        return client.chat.completions.create.call_args.kwargs["messages"][0]["content"]

    def test_the_no_material_prompt_never_states_specifics_as_fact(self):
        system = self.system_prompt(question="Who founded it?", context="", allow_clarification=True)
        self.assertIn("never present a specific name, number, count or date as settled fact", system)
        self.assertEqual(system.count("unsure"), 1)  # the rule replaced the old "say when unsure" line
        # The offer to check against the student's material is the app's line (POST /tutor/check-claims), not the model's.
        self.assertNotIn("offer to check", system)

    def test_the_rich_format_asks_for_a_plain_voice(self):
        system = self.system_prompt(question="q", context="ctx", allow_clarification=True, rich_text=True)
        self.assertIn("warm, plain voice; no slang or filler openers", system)


@patch("services.student_memory.learn_from_tutor")
@patch("routers.chat.style_instruction", return_value="")
@patch("routers.chat.learning_guidance", return_value="")
@patch("routers.chat.record")
@patch("routers.chat.require", return_value={"used": 0})
@patch("routers.chat.get_user_id", return_value="student-1")
class RouteTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        limiter.reset()  # /chat allows 30 a minute per client; other modules' tests use it too

    def ask(self, reply, body):
        ai = MagicMock()
        ai.chat.completions.create.return_value.choices = [MagicMock(message=MagicMock(content=reply, tool_calls=None))]
        with patch("services.llm.get_openai_client", return_value=ai), patch("routers.chat.connectors.tutor_material", return_value=None):
            response = self.client.post("/chat", headers=AUTH, json=body)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_a_general_answer_loses_its_opener_and_carries_no_appended_line(self, *_):
        body = self.ask("Yo, it was founded by six Confederate veterans.", {"question": "Who founded it?", "content": "", "skill": "explain"})
        self.assertEqual(body["answer"], "It was founded by six Confederate veterans.")
        self.assertEqual(body["source"], chat.GENERAL_SOURCE)

    def test_an_answer_from_material_keeps_its_source(self, *_):
        body = self.ask("It was founded by three people in 1865.", {
            "question": "Who founded it?", "content": "Three people founded it in 1865.", "context_title": "Notes", "skill": "explain"})
        self.assertEqual(body["answer"], "It was founded by three people in 1865.")
        self.assertEqual(body["source"]["title"], "Notes")


if __name__ == "__main__":
    unittest.main()
