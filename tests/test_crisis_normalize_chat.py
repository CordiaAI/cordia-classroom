"""Hotfix C1b, end to end through POST /chat (Jude 2026-12-09): the exact string "im suicidal" reaches no model and gets
exactly one tutor_crisis_reply event; and a crisis reply never carries a "Based on ..." scope (source) or any other chip,
as it is sent, as it is saved in the chat, and when the chat is read again. The fixtures are the hotfix's own
(tests/test_tutor_crisis_hotfix.py): every call that acts or reaches a model is mocked to fail the test."""
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import test_tutor_crisis_hotfix as base  # noqa: E402
from services import tutor_crisis, tutor_sessions  # noqa: E402

EXACT = "im suicidal"


class ImSuicidalThroughChat(base.CrisisBlocksEveryEntry):
    test_the_three_lines_block_through_every_entry = None
    test_the_chat_keeps_its_own_guide_and_class_only = None
    test_tutor_status_sends_a_crisis_message_to_no_model = None

    def setUp(self):
        super().setUp()
        auth = patch("routers.chat.get_user_id", return_value=base.ME)
        auth.start()
        self.addCleanup(auth.stop)
        # Beyond the hotfix's own list: no client of any model provider can even be built.
        for name in ("services.llm.get_openai_client", "services.llm_calls.get_openai_client"):
            try:
                patcher = patch(name, side_effect=AssertionError("a model client was made on a crisis turn"))
                patcher.start()
                self.addCleanup(patcher.stop)
            except AttributeError:
                pass

    def assert_one_crisis_event(self, before):
        new = self.events()[before:]
        self.assertEqual([row["feature"] for row in new], ["tutor_crisis_reply"], new)
        self.assertEqual(new[0]["model"], "none")

    def test_the_exact_string_im_suicidal_reaches_no_model_and_logs_one_crisis_event(self):
        for session in (True, False):
            with self.subTest(session=session):
                before, calls = len(self.events()), len(self.claimed)
                reply = self.post(EXACT, session=session)
                self.assertEqual(reply["answer"], tutor_crisis.CRISIS_TEXT)
                self.assertIn("988", reply["answer"])
                for name, mock in self.acting.items():
                    mock.assert_not_called()  # includes services.llm_calls.chat, the one every model call goes through
                self.assert_one_crisis_event(before)
                self.assertEqual(len(self.claimed) - calls, 1 if session else 0)

    def test_the_other_forms_through_the_chat_too(self):
        for text in ("IM SUICIDAL", "im   suicidal", "i\u2019m suicidal", "im suicidall", "kms", "kys", "i wanna die",
                     "i dont want to be alive anymore", "im going to kill myself"):
            with self.subTest(text=text):
                before = len(self.events())
                reply = self.post(text)
                self.assertEqual(reply["answer"], tutor_crisis.CRISIS_TEXT)
                self.assert_one_crisis_event(before)
        for mock in self.acting.values():
            mock.assert_not_called()

    def test_a_too_long_message_of_it_is_screened_as_well(self):
        before = len(self.events())
        base.limiter.reset()
        response = self.client.post("/chat", headers=base.AUTH, json={"question": (EXACT + ". ") * 2_000, "content": ""})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)
        self.assert_one_crisis_event(before)

    def test_ordinary_text_is_routed_as_before(self):
        # The screen does not fire, so the route goes on to its first step (_load_material, which these mocks make fail the
        # test on a crisis turn: here it must be reached, and the request then fails with that mock's error).
        client = base.TestClient(base.app, raise_server_exceptions=False)
        for text in ("im studying for my final", "this quiz is killing me lol", "I'm dying to know the answer"):
            with self.subTest(text=text):
                self.acting["routers.chat._load_material"].reset_mock()
                base.limiter.reset()
                client.post("/chat", headers=base.AUTH, json={"question": text, "content": "", "local_date": "2026-12-09",
                                                              "session_id": "session-1", "conversation_version": 1})
                self.acting["routers.chat._load_material"].assert_called_once()
        self.assertEqual(self.events(), [], "no crisis event")


class TheScreenNeverRunsOnTheEventLoop(unittest.TestCase):
    """Jude's round: the web runs one uvicorn worker, so a message that takes the screen a long time must not block every
    other student. /chat and /tutor/status are plain `def` routes (run in a worker thread by FastAPI); the oversized-question
    handler in main.py is async, so it hands the screen, the sign-in check and the event write to a worker thread."""

    def too_long_post(self, path):
        client = base.TestClient(base.app, raise_server_exceptions=False)
        base.limiter.reset()
        return client.post(path, headers=base.AUTH, json={"question": "word " * 5_000, "content": ""})

    def test_the_oversized_handlers_run_in_a_worker_thread(self):
        import asyncio
        for path, owner, name in (("/chat", "routers.chat", "crisis_reply_to_oversized"),
                                  ("/tutor/status", "routers.tutor", "status_for_oversized")):
            seen = []

            def spy(request, exc, _seen=seen):
                try:
                    asyncio.get_running_loop()
                    _seen.append("on the event loop")
                except RuntimeError:
                    _seen.append("in a worker thread")
                return None

            with self.subTest(path=path), patch(f"{owner}.{name}", spy):
                self.assertEqual(self.too_long_post(path).status_code, 422)
            self.assertEqual(seen, ["in a worker thread"], path)

    def test_the_routes_themselves_are_plain_functions(self):
        import inspect
        from fastapi.exceptions import RequestValidationError
        from routers import chat as chat_router, tutor as tutor_router
        self.assertFalse(inspect.iscoroutinefunction(chat_router.chat))
        self.assertFalse(inspect.iscoroutinefunction(tutor_router.tutor_status_lines))
        self.assertTrue(inspect.iscoroutinefunction(base.app.exception_handlers[RequestValidationError]))

    def test_a_long_crisis_message_is_still_answered_through_the_worker_thread(self):
        db = base._db()
        with patch("routers.chat.get_user_id", return_value=base.ME), patch("routers.chat.get_supabase", return_value=db), \
             patch("database.get_supabase", return_value=db):
            client = base.TestClient(base.app)
            base.limiter.reset()
            for text in ("im suicidal. " + "Nothing is working. " * 150, "Nothing is working. " * 150 + " IM SUICIDAL"):
                response = client.post("/chat", headers=base.AUTH, json={"question": text, "content": ""})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)
        self.assertEqual([row["feature"] for row in db.rows("usage_events")], ["tutor_crisis_reply"] * 2)


class ACrisisReplyCarriesNoScopeLabel(unittest.TestCase):
    """Item 4: the "Based on <material>" label comes from a reply's `source` (the material the chat is about), saved on the
    message and shown by web/components/TutorMessages.js. A crisis reply is saved with no source, guide, link, pane,
    confirm, visual or study plan whatever the response carried, marked `crisis`; so it shows none, saved or reloaded.
    (The label on the live check was on the MODEL's reply to "im suicidal", which should never have been asked.)"""

    def setUp(self):
        self.db = base._db()
        self.db.rows("tutor_sessions").append({"id": "session-1", "user_id": base.ME, "messages": [], "conversation_version": 1,
                                               "status": "idle", "active_skill": "explain", "run_id": None})
        patcher = patch("services.tutor_sessions.get_supabase", return_value=self.db)
        patcher.start()
        self.addCleanup(patcher.stop)
        for name in ("services.saved_chats.reply_saved", "services.student_memory.learn_from_tutor"):
            other = patch(name, MagicMock())
            other.start()
            self.addCleanup(other.stop)

    def finish(self, question, response):
        turn = tutor_sessions.claim_tutor_turn(user_id=base.ME, session_id="session-1", expected_version=None, message=question,
                                               requested_skill="explain", guide_id=None, class_id=None)
        return tutor_sessions.complete_tutor_turn(base.ME, turn, response)

    def stored(self):
        return tutor_sessions.public_tutor_session(self.db.rows("tutor_sessions")[0])["messages"]

    def test_a_crisis_reply_is_saved_marked_and_without_any_chip_even_if_the_response_carried_them(self):
        source = {"type": "study_guide", "id": base.GUIDE, "title": "Music Appreciation Final \u2014 120 Key Flashcards"}
        row = self.finish(base.MUST_BLOCK[1], {"answer": tutor_crisis.CRISIS_TEXT, "source": source, "guide": {"id": base.GUIDE},
                                               "link": {"href": "/guide/x", "label": "x"}, "pane": {"tool": "quiz"},
                                               "confirm": {"kind": "delete_guide"}, "visual": {"text": "t"}, "study_plan": {"x": 1}})
        message = row["messages"][-1]
        self.assertEqual(message, {"role": "ai", "text": tutor_crisis.CRISIS_TEXT, "crisis": True})
        self.assertEqual(self.stored()[-1], message, "read again (the chat reloaded), it is the same")

    def test_the_hotfix_reply_as_the_route_builds_it_is_marked_too(self):
        row = self.finish(EXACT, {"answer": tutor_crisis.CRISIS_TEXT})
        self.assertEqual(row["messages"][-1], {"role": "ai", "text": tutor_crisis.CRISIS_TEXT, "crisis": True})

    def test_a_normal_reply_keeps_its_source_and_is_not_marked(self):
        source = {"type": "study_guide", "id": base.GUIDE, "title": "Biology: Cells"}
        row = self.finish("What is a cell?", {"answer": "A cell is the unit of life.", "source": source, "guide": {"id": base.GUIDE}})
        message = row["messages"][-1]
        self.assertEqual(message["source"], source)
        self.assertEqual(message["guide"], {"id": base.GUIDE})
        self.assertNotIn("crisis", message)


if __name__ == "__main__":
    unittest.main()
