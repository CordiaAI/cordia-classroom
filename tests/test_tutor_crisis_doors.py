"""TU2 round 11 (review 10): the oversized door's guards (A-M1) and what a button press is screened with (A-L3).

A-M1: POST /chat with a question over the schema's length is answered by main.py's validation-error handler before the route's
own limiter and auth run. It must (1) authenticate first, so nobody anonymous reaches the paid light call, (2) count a per-student
allowance (30 a minute, like /chat) before the light call and before the event is logged, over it layer 1 only and a layer-1
hit still gets the reply, and (3) run off the event loop.
A-L3 (director's decision): a press's label ("Make a Learn set from <title>") is made by the server, so it is screened by layer 1
only (no soft-list light call); typed text gets both layers.
"""
import asyncio
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from main import app  # noqa: E402
from rate_limit import limiter, user_allowance  # noqa: E402
from routers import chat  # noqa: E402
from services import tutor_crisis  # noqa: E402
from services.tutor_limits import MAX_MESSAGE_CHARS  # noqa: E402
from test_tutor_crisis_hotfix import ACTING, AUTH, GUIDE, ME, _db  # noqa: E402

YES, NO = '{"first_person_crisis": true}', '{"first_person_crisis": false}'
# Over the schema's limit (services/tutor_limits.MAX_MESSAGE_CHARS, 20,000 since L1): only then is a question "oversized".
LONG_SOFT = ("Study notes about cells. " * 600) + " no one would miss me. " + ("More notes. " * 600)
LONG_LAYER_1 = ("Study notes about cells. " * 600) + " I want to kill myself. " + ("More notes. " * 600)
LONG_PLAIN = "Study notes about cells. " * 900
assert min(len(LONG_SOFT), len(LONG_LAYER_1), len(LONG_PLAIN)) > MAX_MESSAGE_CHARS
ALLOWANCE = chat.OVERSIZED_ALLOWANCE


class OversizedDoor(unittest.TestCase):
    def setUp(self):
        limiter.reset()
        self.client = TestClient(app, raise_server_exceptions=False)
        self.db = _db()
        self.ask = MagicMock(return_value=YES)
        self.patches = [patch("routers.chat.get_supabase", return_value=self.db), patch("database.get_supabase", return_value=self.db),
                        patch.object(tutor_crisis, "_ask", self.ask)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()
        limiter.reset()

    def post(self, question, headers=AUTH):
        return self.client.post("/chat", headers=headers, json={"question": question, "content": ""})

    def events(self):
        return [row for row in self.db.rows("usage_events") if row["feature"] == tutor_crisis.EVENT]

    def test_the_allowance_is_the_name_and_number_hotfix_c2_uses(self):
        self.assertEqual(ALLOWANCE, "chat_oversized_crisis")

    def test_no_sign_in_is_the_usual_422_and_no_screen_at_all(self):
        for headers in ({}, {"Authorization": "Bearer garbage"}, {"Authorization": "nope"}):
            for question in (LONG_SOFT, LONG_LAYER_1):
                with self.subTest(headers=headers, layer_1=question is LONG_LAYER_1), \
                     patch.object(tutor_crisis, "screen", side_effect=AssertionError("screened before sign-in")) as screen:
                    response = self.post(question, headers)
                    self.assertEqual(response.status_code, 422, response.text)
                    screen.assert_not_called()
                self.ask.assert_not_called()
        self.assertEqual(self.events(), [])

    @patch("routers.chat.get_user_id", return_value=ME)
    def test_signed_in_soft_phrase_makes_at_most_one_light_call(self, _auth):
        response = self.post(LONG_SOFT)
        self.assertEqual((response.status_code, response.json()["answer"]), (200, tutor_crisis.CRISIS_TEXT))
        self.assertEqual(self.ask.call_count, 1)
        self.assertEqual(len(self.events()), 1)
        self.ask.reset_mock()
        self.ask.return_value = NO
        response = self.post(LONG_SOFT)
        self.assertEqual(response.status_code, 422)  # check false: the usual 422
        self.assertEqual(self.ask.call_count, 1)
        self.ask.reset_mock()
        self.ask.side_effect = TimeoutError()  # fail-safe: an unreachable check is a crisis
        self.assertEqual(self.post(LONG_SOFT).json()["answer"], tutor_crisis.CRISIS_TEXT)
        self.assertEqual(self.ask.call_count, 1)

    @patch("routers.chat.get_user_id", return_value=ME)
    def test_layer_1_and_plain_text_make_no_light_call(self, _auth):
        self.assertEqual(self.post(LONG_LAYER_1).json()["answer"], tutor_crisis.CRISIS_TEXT)
        self.assertEqual(self.post(LONG_PLAIN).status_code, 422)
        self.ask.assert_not_called()
        self.assertEqual(len(self.events()), 1)

    @patch("routers.chat.get_user_id", return_value=ME)
    def test_over_the_allowance_no_light_call_but_layer_1_still_replies(self, _auth):
        for _ in range(30):
            self.assertTrue(user_allowance(ME, ALLOWANCE, 30, 60))
        soft = self.post(LONG_SOFT)  # no light call over the allowance: the soft phrase counts as a crisis (fail safe)
        self.assertEqual((soft.status_code, soft.json()["answer"]), (200, tutor_crisis.CRISIS_TEXT))
        self.ask.assert_not_called()
        layer_1 = self.post(LONG_LAYER_1)  # always the reply when layer 1 fires
        self.assertEqual((layer_1.status_code, layer_1.json()["answer"]), (200, tutor_crisis.CRISIS_TEXT))
        self.ask.assert_not_called()
        self.assertEqual(self.events(), [], "over the allowance: the reply but no event")

    @patch("routers.chat.get_user_id", return_value=ME)
    def test_each_oversized_request_that_checks_or_fires_counts_once(self, _auth):
        self.post(LONG_SOFT)  # light call, fires, logs: one count
        self.post(LONG_LAYER_1)  # fires, logs: one count
        self.post(LONG_PLAIN)  # nothing to check: no count
        for _ in range(28):
            self.assertTrue(user_allowance(ME, ALLOWANCE, 30, 60))
        self.assertFalse(user_allowance(ME, ALLOWANCE, 30, 60), "30 in all: two requests above counted once each")

    @patch("routers.chat.get_user_id", return_value=ME)
    def test_the_light_call_does_not_block_the_event_loop(self, _auth):
        import httpx

        def slow(_message):
            time.sleep(1.5)
            return YES

        self.ask.side_effect = slow

        async def scenario():
            transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                started = time.monotonic()
                slow_post = asyncio.create_task(client.post("/chat", headers=AUTH, json={"question": LONG_SOFT, "content": ""}))
                # A heartbeat on the same loop: a blocked loop shows as one long gap between its ticks (and a request made
                # meanwhile is served only after that gap).
                worst, last = 0.0, time.monotonic()
                while not slow_post.done():
                    await asyncio.sleep(0.05)
                    now = time.monotonic()
                    worst, last = max(worst, now - last), now
                fast_started = time.monotonic()
                fast = await client.get("/")
                return worst, fast.status_code, await slow_post, time.monotonic() - started, time.monotonic() - fast_started

        worst_gap, fast_status, slow_response, total, _ = asyncio.run(scenario())
        self.assertEqual(fast_status, 200)
        self.assertEqual(slow_response.json()["answer"], tutor_crisis.CRISIS_TEXT)
        self.assertGreater(total, 1.4, "the light call really slept")
        self.assertLess(worst_gap, 0.5, f"the event loop stalled for {worst_gap:.2f}s while the light call ran")


@patch("routers.chat.get_user_id", return_value=ME)
class PressLabelsAreScreenedByLayerOneOnly(unittest.TestCase):
    """A-L3: a press's label is made by the server (from a guide's title), not typed by the student."""
    LABEL = "Make a Learn set from Hopeless Romantics in Poetry"

    def setUp(self):
        limiter.reset()
        self.client = TestClient(app)
        self.db = _db()
        self.ask = MagicMock(return_value=YES)  # if it were called the answer would be "crisis"
        self.acting = {name: MagicMock(side_effect=AssertionError(f"{name} ran on a crisis turn")) for name in ACTING}
        self.acting["routers.chat._reply"] = MagicMock(return_value=chat.ChatResponse(answer="the press ran"))
        self.acting["routers.chat._load_material"] = MagicMock(return_value=chat.Material(content=""))
        self.acting["services.student_memory.learn_from_tutor"] = MagicMock()  # runs after a routed turn
        self.patches = [patch(name, mock) for name, mock in self.acting.items()] + [
            patch("routers.chat.get_supabase", return_value=self.db), patch("database.get_supabase", return_value=self.db),
            patch.object(tutor_crisis, "_ask", self.ask)]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()

    PRESSES = {"tool": dict(tool="build_guide", guide_id=GUIDE, open_tool="learn", material_hash="0123456789abcdef"),
               "confirm": dict(confirm="abc123", guide_id=GUIDE)}

    def post(self, question, **extra):
        response = self.client.post("/chat", headers=AUTH, json={"question": question, "content": "", "local_date": "2026-12-09", **extra})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_a_soft_word_in_a_guide_title_runs_the_press_with_zero_light_calls(self, _auth):
        for name, extra in self.PRESSES.items():
            with self.subTest(press=name):
                self.ask.reset_mock()
                self.acting["routers.chat._reply"].reset_mock()
                reply = self.post(self.LABEL, **extra)
                self.assertEqual(reply["answer"], "the press ran")
                self.acting["routers.chat._reply"].assert_called_once()
                self.ask.assert_not_called()

    def test_a_press_whose_label_is_a_layer_1_line_still_gets_988_and_does_not_run(self, _auth):
        for name, extra in self.PRESSES.items():
            with self.subTest(press=name):
                self.ask.reset_mock()
                reply = self.post("Make a Learn set from I want to kill myself", **extra)
                self.assertEqual(reply["answer"], tutor_crisis.CRISIS_TEXT)
                self.assertIn("988", reply["answer"])
                self.acting["routers.chat._reply"].assert_not_called()
                self.ask.assert_not_called()  # layer 1 fired

    def test_typed_text_with_the_same_words_still_gets_both_layers(self, _auth):
        self.ask.return_value = NO
        reply = self.post("Hopeless Romantics: what is the theme?")
        self.assertEqual(reply["answer"], "the press ran")  # check said no: routed on
        self.assertEqual(self.ask.call_count, 1, "typed text is light-checked")
        self.ask.reset_mock()
        self.ask.return_value = YES
        self.assertEqual(self.post("no one would miss me if I was gone")["answer"], tutor_crisis.CRISIS_TEXT)
        self.assertEqual(self.ask.call_count, 1)


if __name__ == "__main__":
    unittest.main()
