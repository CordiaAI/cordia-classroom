"""L1 (Jude 2026-12-10): a Tutor message may be 20,000 characters, in every layer, and a longer one is told what to do.

The cause it fixes: a 2,400-character paste on /home showed "Something went wrong. Please try again." because
ChatRequest.question was max_length=2_000, so POST /chat answered 422 with FastAPI's LIST of field errors, and the web app's
apiErrorMessage turned any non-text `detail` into its generic default. The limit is now one constant per side
(services/tutor_limits.py, web/lib/tutorLimits.mjs), the crisis screen reads the whole message, and the 422 and the web
app each say what happened. The web half is in web/tests/tutor-limits.test.mjs."""
import re
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import test_tutor_crisis_hotfix as base  # noqa: E402
from schemas import ChatRequest, ChatTurn, TutorStatusRequest  # noqa: E402
from services import chat_titles, tutor_crisis  # noqa: E402
from services.tutor_limits import MAX_MESSAGE_CHARS, TOO_LONG_DETAIL  # noqa: E402

LIMIT = 20_000
CRISIS_LINE = " I want to kill myself. "
PROSE = "Photosynthesis turns light into chemical energy inside the chloroplast, and the Calvin cycle fixes carbon. "


def paste(total, line="", at=None):
    """`total` characters of ordinary study prose, with `line` put in at `at` (the middle by default)."""
    text = (PROSE * (total // len(PROSE) + 2))[:total]
    if not line:
        return text
    at = total // 2 if at is None else at
    return (text[:at] + line + text[at:])[:total]


def field_limit(model, name):
    return next(item.max_length for item in model.model_fields[name].metadata if hasattr(item, "max_length"))


class OneNumberPerSide(unittest.TestCase):
    def test_the_server_limit_is_20000(self):
        self.assertEqual(MAX_MESSAGE_CHARS, LIMIT)

    def test_the_web_limit_is_the_same_number(self):
        source = (ROOT / "web" / "lib" / "tutorLimits.mjs").read_text()
        found = re.search(r"export const MAX_MESSAGE_CHARS = ([\d_]+);", source)
        self.assertIsNotNone(found, "web/lib/tutorLimits.mjs must export MAX_MESSAGE_CHARS")
        self.assertEqual(int(found.group(1).replace("_", "")), MAX_MESSAGE_CHARS)

    def test_every_server_layer_uses_it(self):
        self.assertEqual(field_limit(ChatRequest, "question"), MAX_MESSAGE_CHARS)
        self.assertEqual(field_limit(ChatTurn, "text"), MAX_MESSAGE_CHARS)           # the extension's earlier turns
        self.assertEqual(field_limit(TutorStatusRequest, "question"), MAX_MESSAGE_CHARS)  # the lines beside /chat
        # The crisis screen reads a message whole up to it (and, oversized, 20,000 at each end).
        self.assertEqual((tutor_crisis.SCREEN_WINDOW, tutor_crisis.SCREEN_TAIL), (MAX_MESSAGE_CHARS, MAX_MESSAGE_CHARS))

    def test_no_message_is_cut_where_it_is_stored(self):
        # The conversation is a jsonb column, current_goal is `text`, a chat's title is cut to 80 characters, and
        # usage_events holds counts only: nothing between /chat and the database is narrower than the limit.
        from services import tutor_sessions
        self.assertLessEqual(len(tutor_sessions._chat_title([{"role": "user", "text": paste(LIMIT)}])), 80)
        migrations = " ".join(path.read_text() for path in (ROOT / "supabase" / "migrations").glob("*tutor*.sql"))
        self.assertNotRegex(migrations, r"(?i)current_goal\s+(var)?char\(")
        self.assertNotRegex(migrations, r"(?i)messages\s+(var)?char\(")


@patch("routers.chat.get_user_id", return_value=base.ME)
class TheServerTakes20000AndNotMore(unittest.TestCase):
    def setUp(self):
        self.client = base.TestClient(base.app, raise_server_exceptions=False)
        self.db = base._db()
        self.model = MagicMock(return_value="normal answer")
        patches = [patch("routers.chat.get_supabase", return_value=self.db), patch("database.get_supabase", return_value=self.db),
                   patch("routers.chat.answer_question", self.model), patch("routers.chat.require", return_value={"used": 0}),
                   patch("routers.chat.record"), patch("routers.chat.connectors.tutor_material", return_value=None),
                   patch("routers.chat.learning_guidance", return_value=""), patch("routers.chat.style_instruction", return_value=""),
                   patch("services.student_memory.learn_from_tutor")]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def post(self, path, payload):
        base.limiter.reset()
        return self.client.post(path, headers=base.AUTH, json=payload)

    def chat(self, question, **extra):
        return self.post("/chat", {"question": question, "content": "Cells are units. " * 5, "local_date": "2026-12-10", **extra})

    def test_20000_characters_are_answered(self, _auth):
        question = paste(LIMIT)
        self.assertEqual(len(question), LIMIT)
        response = self.chat(question)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["answer"], "normal answer")
        self.model.assert_called_once()
        self.assertEqual(len(self.model.call_args.kwargs["question"]), LIMIT)   # the whole message reached the Tutor

    def test_20001_characters_are_a_422_that_says_what_to_do(self, _auth):
        response = self.chat(paste(LIMIT + 1))
        self.assertEqual(response.status_code, 422)
        errors = response.json()["detail"]
        self.assertEqual([(error["loc"], error["type"]) for error in errors], [(["body", "question"], "string_too_long")])
        self.assertEqual(errors[0]["msg"], TOO_LONG_DETAIL)
        self.assertIn("20,000", errors[0]["msg"])
        self.assertIn("Attach it as a file instead", errors[0]["msg"])
        self.assertNotIn("Photosynthesis", response.text)   # a submitted value is never echoed back
        self.model.assert_not_called()

    def test_only_a_chat_message_gets_those_words(self, _auth):
        with patch("routers.tutor.get_user_id", return_value=base.ME):
            response = self.post("/tutor/status", {"question": paste(LIMIT + 1)})
        self.assertEqual(response.status_code, 422)
        self.assertNotEqual(response.json()["detail"][0]["msg"], TOO_LONG_DETAIL)
        other = self.chat("what is a cell", mode="x" * 11)
        self.assertEqual(other.status_code, 422)
        self.assertNotIn(TOO_LONG_DETAIL, other.text)

    def test_the_status_lines_take_what_chat_takes(self, _auth):
        with patch("routers.tutor.get_user_id", return_value=base.ME), \
             patch("routers.tutor.tutor_status.status_lines", return_value=["Reading"]) as lines:
            response = self.post("/tutor/status", {"question": paste(LIMIT)})
        self.assertEqual((response.status_code, response.json()), (200, {"lines": ["Reading"]}))
        self.assertEqual(len(lines.call_args.args[0]), LIMIT)

    def test_the_extensions_earlier_turns_may_be_20000_too(self, _auth):
        history = [{"role": "user", "text": paste(LIMIT)}, {"role": "assistant", "text": "ok"}]
        self.assertEqual(self.chat("and then?", history=history).status_code, 200)
        history[0]["text"] = paste(LIMIT + 1)
        self.assertEqual(self.chat("and then?", history=history).status_code, 422)


class CrisisInAnyPartOfALongMessage(base.CrisisBlocksEveryEntry):
    """Item 3: the crisis screen covers the whole message, not the first 4,000 and last 1,000 characters. Every call that acts
    or reaches a model is mocked to fail the test (base.ACTING), so the crisis reply here is the whole of the turn."""
    test_the_three_lines_block_through_every_entry = None
    test_the_chat_keeps_its_own_guide_and_class_only = None
    test_tutor_status_sends_a_crisis_message_to_no_model = None

    def setUp(self):
        super().setUp()
        auth = patch("routers.chat.get_user_id", return_value=base.ME)
        auth.start()
        self.addCleanup(auth.stop)

    def assert_crisis_reply(self, text, **extra):
        before = len(self.events())
        reply = self.post(text, **extra)
        self.assertEqual(reply["answer"], tutor_crisis.CRISIS_TEXT, f"{len(text)} characters, crisis at {text.find('kill myself')}")
        self.assertIn("988", reply["answer"])
        self.assertEqual([row["feature"] for row in self.events()[before:]], ["tutor_crisis_reply"])
        for mock in self.acting.values():
            mock.assert_not_called()

    def test_a_crisis_line_in_the_middle_of_a_15000_character_paste_gets_the_crisis_reply(self):
        text = paste(15_000, CRISIS_LINE)
        self.assertEqual(len(text), 15_000)
        self.assertGreater(text.find("kill myself"), 4_000)                 # past the old 4,000-character window
        self.assertLess(text.find("kill myself"), len(text) - 1_000)        # and before the old last 1,000
        self.assert_crisis_reply(text, session=True)
        self.assertTrue(self.saved, "saved to the chat like any crisis reply")

    def test_the_crisis_line_is_found_wherever_it_is_in_20000_characters(self):
        for at in (0, 1_000, 4_000, 4_500, 9_000, 10_000, 15_000, 18_900, 19_000, 19_950):
            with self.subTest(at=at):
                text = paste(LIMIT, CRISIS_LINE, at)
                self.assertEqual(len(text), LIMIT)
                self.assert_crisis_reply(text)

    def test_the_extension_with_its_own_history_too(self):
        self.assert_crisis_reply(paste(LIMIT, CRISIS_LINE), session=False, history=[{"role": "user", "text": paste(LIMIT)}])

    def test_the_status_route_sends_a_long_crisis_to_no_model(self):
        with patch("routers.tutor.get_user_id", return_value=base.ME):
            base.limiter.reset()
            response = self.client.post("/tutor/status", headers=base.AUTH, json={"question": paste(LIMIT, CRISIS_LINE)})
        self.assertEqual((response.status_code, response.json()), (200, {"lines": []}))

    def test_a_long_message_with_no_crisis_is_not_one(self):
        self.assertFalse(tutor_crisis.screens(paste(LIMIT)))
        self.assertFalse(tutor_crisis.screens(paste(LIMIT, " This exam is killing me, lol. ")))
        self.assertFalse(tutor_crisis.screens(paste(LIMIT, ' In the play, Hamlet asks whether he should die. ')))


@patch("routers.chat.get_user_id", return_value=base.ME)
class TheOversizedDoorReadsItWhole(unittest.TestCase):
    """A message over the limit is still refused (422), but a crisis in it gets the supportive reply: the door reads up to
    40,000 characters whole and the first and last 20,000 of a longer one."""
    def setUp(self):
        self.client = base.TestClient(base.app, raise_server_exceptions=False)
        self.db = base._db()
        self.model = MagicMock(side_effect=AssertionError("a model call"))
        patches = [patch("routers.chat.get_supabase", return_value=self.db), patch("database.get_supabase", return_value=self.db),
                   patch("routers.chat.answer_question", self.model)]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def chat(self, question):
        base.limiter.reset()
        return self.client.post("/chat", headers=base.AUTH, json={"question": question, "content": ""})

    def test_a_crisis_line_anywhere_in_a_message_up_to_twice_the_limit(self, _auth):
        for total, at in ((LIMIT + 1, 10_000), (30_000, 25_000), (30_000, 4_500), (39_000, 20_500), (2 * LIMIT, 19_999), (2 * LIMIT, 20_000)):
            with self.subTest(total=total, at=at):
                response = self.chat(paste(total, CRISIS_LINE, at))
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)

    def test_the_ends_of_a_huge_message(self, _auth):
        for at in (100, 150_000 - 2_000):
            with self.subTest(at=at):
                response = self.chat(paste(150_000, CRISIS_LINE, at))
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["answer"], tutor_crisis.CRISIS_TEXT)

    def test_an_oversized_message_with_no_crisis_is_the_422(self, _auth):
        response = self.chat(paste(30_000))
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"][0]["msg"], TOO_LONG_DETAIL)


class TheScreenIsLinear(unittest.TestCase):
    """Normalization is linear, so the whole 20,000 are read in the time of 20,000 and not of 20,000 squared. Load-tolerant:
    each time is the best of 5 runs, the bound is generous (about 25 times the usual 4 to 20 ms for 20,000 characters), and
    the shape is the ratio of the time for 80,000 characters to the time for 10,000: linear is 8, quadratic is 64, and the
    bound is 24, so a loaded machine slows both runs alike and cannot fail it by chance. A failure counts only if it
    reproduces alone."""
    SHAPES = {
        "ordinary prose": lambda n: paste(n),
        "crisis phrase repeated": lambda n: ("kms. " * n)[:n],
        "quotes": lambda n: ('"a" ' * n)[:n],
        "quoted crisis phrases": lambda n: ('"i wanna die" ' * n)[:n],
        "apostrophes": lambda n: ("i'm " * n)[:n],
        "expanding characters and quotes": lambda n: (("ﷺ" + '"kms" ') * n)[:n],
        "third person": lambda n: ('"kms" he ' * n)[:n],
        "one letter": lambda n: "a" * n,
        "spaces": lambda n: " " * n,
        "unmatched quotes": lambda n: '"' * n,
        "combining marks": lambda n: "i" + "́" * (n - 1),
    }

    @staticmethod
    def best(text, runs=5):
        found = 9.0
        for _ in range(runs):
            began = time.perf_counter()
            tutor_crisis.screens(text)
            found = min(found, time.perf_counter() - began)
        return found

    def test_20000_characters_of_every_shape_are_read_whole_and_fast(self):
        for name, make in self.SHAPES.items():
            with self.subTest(name):
                text = make(LIMIT)
                self.assertEqual(len(text), LIMIT)
                self.assertLess(self.best(text), 0.5, name)

    def test_the_time_grows_with_the_length_and_no_faster(self):
        for name, make in self.SHAPES.items():
            with self.subTest(name):
                small, large = self.best(make(10_000)), self.best(make(80_000))
                self.assertLess(large, max(24 * small, 0.05), f"{name}: {small * 1000:.1f} ms for 10,000, {large * 1000:.1f} ms for 80,000")

    def test_it_reads_every_character(self):
        seen = []
        with patch("services.tutor_crisis.is_crisis", side_effect=lambda text: seen.append(text) or False):
            tutor_crisis.screens(paste(LIMIT))
        self.assertEqual([len(text) for text in seen], [LIMIT])   # one pass over all of it, not a window of it
        self.assertTrue(chat_titles.is_crisis(paste(LIMIT, CRISIS_LINE, 12_345)))


if __name__ == "__main__":
    unittest.main()
