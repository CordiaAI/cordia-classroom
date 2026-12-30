"""A crisis that is only in a "Pasted text" chip still gets the 988 reply when the server itself fails: a server that can't
start another thread, and anything the turn did not expect. The web app screens a message that got no saved answer once more,
but not one that waited in the queue, so the server's own answer has to be the reply."""
import sys
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import test_tutor_crisis_hotfix as base  # noqa: E402
from routers import chat, voice_quiz  # noqa: E402
from services import crisis_events, tutor_crisis  # noqa: E402
from test_tutor_paste_screen import CRISIS_LINE, chip, text_of  # noqa: E402

REAL_START = threading.Thread.start


def no_new_thread(*names):
    """Starting a crisis write's thread fails as it does on a server out of threads; every other thread starts."""
    def start(thread):
        if thread.name in names:
            raise RuntimeError("can't start new thread")
        return REAL_START(thread)
    return patch.object(threading.Thread, "start", start)


class AChipCrisisSurvivesAServerFailure(base.CrisisBlocksEveryEntry):
    test_the_three_lines_block_through_every_entry = None
    test_the_chat_keeps_its_own_guide_and_class_only = None
    test_tutor_status_sends_a_crisis_message_to_no_model = None

    def setUp(self):
        super().setUp()
        auth = patch("routers.chat.get_user_id", return_value=base.ME)
        auth.start()
        self.addCleanup(auth.stop)

    def ask(self, body, **extra):
        reply = self.post("Summarise this for me", **chip(body), **extra)
        for mock in self.acting.values():
            mock.assert_not_called()
        return reply

    def assert_988(self, reply):
        self.assertEqual((reply["answer"], reply["crisis"]), (tutor_crisis.CRISIS_TEXT, True))

    def test_no_thread_for_the_event_or_the_save(self):
        for names in (("crisis-log",), ("crisis-save",), ("crisis-log", "crisis-save")):
            for session in (True, False):
                with self.subTest(names=names, session=session), no_new_thread(*names):
                    self.assert_988(self.ask(text_of(30_000, CRISIS_LINE), session=session))

    def test_the_write_that_could_start_still_runs(self):
        with no_new_thread("crisis-save"):
            self.ask(text_of(30_000, CRISIS_LINE))
        self.assertEqual([row["feature"] for row in self.events()], ["tutor_crisis_reply"])
        self.assertEqual(self.saved, [])
        with no_new_thread("crisis-log"):
            self.ask(text_of(30_000, CRISIS_LINE))
        self.assertEqual(self.saved, [{"answer": tutor_crisis.CRISIS_TEXT}])

    def test_any_failure_of_the_turn_reads_the_chip_again(self):
        for where in ("_crisis_turn", "chip_allowance"):
            with self.subTest(where), patch.object(chat, where, side_effect=RuntimeError("boom")):
                self.assert_988(self.ask(text_of(100_000, CRISIS_LINE)))  # in the middle: the chip is read whole
        with patch.object(chat, "chip_allowance", side_effect=RuntimeError("boom")):
            self.assert_988(self.ask(text_of(30_000, " i want to be dead. ")))  # a direct phrase the word-check change added

    def test_a_clean_chip_and_a_soft_phrase_in_one_still_get_the_snag_line(self):
        # Layer 1 alone on a chip, as before: a pasted article with a soft phrase is no crisis.
        for body in (text_of(30_000), text_of(30_000, " The poem calls the war hopeless. "), text_of(30_000, " make it end ")):
            with patch.object(chat, "chip_allowance", side_effect=RuntimeError("boom")):
                reply = self.ask(body)
            self.assertEqual((reply["answer"], reply["crisis"]), (chat.UNEXPECTED_TURN_REPLY, False))


class ACrisisWriteNeverRaises(unittest.TestCase):
    def test_bounded_comes_back_when_no_thread_starts(self):
        ran = []
        with no_new_thread("crisis-log", "crisis-save"):
            self.assertIsNone(crisis_events.bounded(ran.append, base.ME, lambda: "saved"))
        self.assertEqual(ran, [])

    def test_quiz_out_loud_still_answers(self):
        with no_new_thread("crisis-log", "crisis-save"):
            reply = voice_quiz._crisis_reply(base.ME, "x")
        self.assertEqual((reply["crisis"], reply["say"], reply["saved"]), (True, tutor_crisis.CRISIS_TEXT, False))


if __name__ == "__main__":
    unittest.main()
