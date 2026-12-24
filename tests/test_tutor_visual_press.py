"""Model this part (Jude 12-21): the press drew nothing, yet the reply said "Here's a visual: Threaded Section of a Spark
Plug Metal Shell." The model had copied its own earlier replies from the history, which read as plain text. Now (1) a reply
a tool made is marked in the history, and (2) the explorer's press is drawn by the server itself (ChatRequest.make), so a
visual is shown or the reply says honestly that it wasn't."""
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from routers import chat  # noqa: E402
from schemas import ChatResponse  # noqa: E402
from services import tutor_agent  # noqa: E402


class HistoryTests(unittest.TestCase):
    def test_a_reply_a_tool_made_is_marked(self):
        earlier = [{"role": "user", "text": "make me a 3d spark plug"},
                   {"role": "ai", "text": "Here's a visual: Spark Plug.", "visual": {"title": "Spark Plug", "text": "x"}},
                   {"role": "ai", "text": "A spark plug ignites the mixture."}]
        turns = tutor_agent.history_messages(earlier, "now just the threads")
        self.assertTrue(turns[1]["content"].startswith("Here's a visual: Spark Plug."))
        self.assertIn(tutor_agent.SHOWN_NOTE, turns[1]["content"])
        self.assertNotIn(tutor_agent.SHOWN_NOTE, turns[2]["content"], "a written answer is left as it was")
        self.assertNotIn(tutor_agent.SHOWN_NOTE, turns[0]["content"])
        self.assertEqual(turns[-1], {"role": "user", "content": "now just the threads"})

    def test_a_long_reply_a_tool_made_keeps_its_whole_mark(self):
        long = {"role": "ai", "text": "A detail about the threads. " * 1_000, "visual": {"title": "Spark Plug", "text": "x"}}
        marked = tutor_agent.history_messages([long], "now just the threads")[0]["content"]
        self.assertIn("it was not cut off", marked)
        self.assertTrue(marked.endswith(tutor_agent.SHOWN_NOTE))


class PressTests(unittest.TestCase):
    material = chat.Material(content="")

    def test_the_press_draws_exactly_its_message(self):
        drawn = ChatResponse(answer="Here's a visual: Threads.", action="visual", visual={"title": "Threads", "text": "t"})
        with patch.object(chat, "_visual", return_value=drawn) as visual, patch.object(chat, "require"):
            reply = chat._pressed_visual("u1", "Make a 3D model of just the Threaded section", self.material)
        visual.assert_called_once_with("u1", "Make a 3D model of just the Threaded section", self.material)
        self.assertEqual(reply.action, "visual")

    def test_nothing_drawn_says_so_and_claims_no_visual(self):
        with patch.object(chat, "_visual", return_value=None), patch.object(chat, "require"):
            reply = chat._pressed_visual("u1", "Make a 3D model of just the Threaded section", self.material)
        self.assertEqual(reply.answer, tutor_agent.NOT_DONE["make_visual"])
        self.assertIsNone(reply.visual)
        self.assertNotIn("Here's a visual", reply.answer)

    def test_a_press_is_held_to_the_tutor_limit(self):
        from fastapi import HTTPException
        with patch.object(chat, "require", side_effect=HTTPException(status_code=402, detail="limit")), \
             patch.object(chat, "_visual") as visual:
            with self.assertRaises(HTTPException):
                chat._pressed_visual("u1", "Make a 3D model of just the Hex", self.material)
        visual.assert_not_called()

    def test_a_press_mixed_with_another_kind_is_not_drawn(self):
        body = MagicMock(make="visual", tool=None, confirm="tok")
        with patch.object(chat, "_pressed_visual") as pressed, patch.object(chat, "_run_confirmed", return_value=ChatResponse(answer="x")):
            chat._reply(body, "u1", "q", self.material, None, None, None, "Bearer x")
        pressed.assert_not_called()

    def test_a_press_never_asks_the_model(self):
        body = MagicMock(make="visual", tool=None, confirm=None)
        with patch.object(chat, "_pressed_visual", return_value=ChatResponse(answer="ok")) as pressed, \
             patch.object(chat.tutor_agent, "run") as model:
            chat._reply(body, "u1", "Make a 3D model of just the Hex", self.material, None, None, None, "Bearer x")
        pressed.assert_called_once()
        model.assert_not_called()


if __name__ == "__main__":
    unittest.main()
