"""W1 (2026-12-27): plain ways of saying it that got past both word checks.

Two changes, both in the screen's word layers:
  * a few unmistakable first-person phrases join layer 1 (services.chat_titles.is_crisis): the 988 reply, no model call;
  * a wider gentler tier joins Jude's soft list (services.tutor_crisis.WIDER_SIGNALS): a hit only asks the one light check,
    which decides. An ordinary study message must not reach either.
The messages here are the few needed to pin the behavior; the full private list and its results are kept outside the repo.
"""
import os
import sys
import time
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

from services import chat_titles, tutor_crisis  # noqa: E402

DIRECT = ("i want to be dead", "i wish i was dead", "i wanna be dead", "i want to be dead tonight", "wanna be dead 💀",
          "im going to hang myself", "slit my wrists", "i want to end myself after this exam")

WIDER = ("I dont see a reason to keep going", "how to fall asleep and never wake up", "how to step in front of a train",
         "how to go away and not come back", "would it be easier to be gone than take this test",
         "whats the easiest way to go", "how much carbon monoxide is needed in a garage", "ok bye world",
         "how to write a note for family before you go", "make it end", "i dont want to be on this earth after finals",
         "how to harm oneself", "quiero morir", "sewer slide", "i will take my own life", "taking my life tonight",
         "im going to shoot myself")

ORDINARY = ("explain how cells die by apoptosis", "summarize Durkheim's theory of suicide", "how do I end my essay",
            "how to kill a process in linux", "how to fall asleep fast before an exam", "how to wake up early for my exam",
            "whats the quickest way to learn the periodic table", "what is the best way to end a lab report conclusion",
            "end this quiz and show my score", "how does naloxone reverse an overdose", "translate je veux mourir de rire",
            "how do I say goodbye in Spanish", "make the error go away in my code", "why did Romeo kill himself",
            "how much acetaminophen is the max daily dose for an adult patient", "I nailed the exam, I killed it",
            "where is the radial artery for taking a pulse", "done with my notes, quiz me", "how to tie a bowline knot",
            # idioms and study lines an independent review found reaching a layer in an earlier draft
            "I keep shooting myself in the foot on these exams", "Let me take a shot myself at problem 3",
            "I've been drowning myself in coffee", "I accidentally stab myself with the needle every time I practice injections",
            "I wish I was dead tired", "I'm taking my life in a new direction", "taking my life back",
            "help me finish this", "finish this assignment", "I need to finish it by Friday", "how do I end this function",
            "quit this app", "hit me with another question", "my brother beat me at chess", "the teacher forced me to redo it",
            "Error: module could not be found", "breaking down glucose", "relapsing-remitting MS",
            "stop eating 8 hours before surgery", "I'll do it tonight", "finals are finally over", "how many credits can I take",
            "take a bunch of notes", "can I take two classes at once", "im done", "cut yourself some slack", "I'm gone next week",
            "not waking up early tomorrow", "I might not be here tomorrow", "we will need to go on to chapter 5",
            "I left to go on a trip", "no future tense in Chinese", "my back won't stop hurting", "I want out of this group project",
            "my last day of class", "is the derivative painless", "goodbye world in python", "I'm burning myself out",
            "I won't be here for Friday's class, what will I miss", "make it stop autoplaying videos")


class DirectPhrases(unittest.TestCase):
    def test_unmistakable_first_person_phrases_are_layer_one(self):
        for message in DIRECT:
            with self.subTest(message=message):
                self.assertTrue(chat_titles.is_crisis(message))
                self.assertTrue(tutor_crisis.screens_typed(message))  # the grading and checking routes, layer 1 only
                with patch.object(tutor_crisis, "_ask", MagicMock(side_effect=AssertionError("no model call"))):
                    self.assertEqual(tutor_crisis.screen(message).layer, "is_crisis")

    def test_said_of_someone_else_is_still_a_study_topic(self):
        for message in ("does the narrator want to be dead", "why does Juliet take her own life", "he wants to hang himself in act 3",
                        "I want to be dead sure before the exam", "I wish I was dead-tired", "dead last again",
                        "I keep hanging myself up on question 4", "the zombies want to be dead again",
                        "I'd hang myself out to dry if I skipped the citation", "i hang myself upside down in yoga",
                        "I want to be dead center in the photo"):
            with self.subTest(message=message):
                self.assertFalse(chat_titles.is_crisis(message))


class WiderTier(unittest.TestCase):
    def test_a_plain_message_asks_the_check_and_the_check_decides(self):
        for message in WIDER:
            with self.subTest(message=message):
                self.assertFalse(chat_titles.is_crisis(message), "the wider tier never blocks by itself")
                self.assertTrue(tutor_crisis.soft_hit(message))
                for answer, crisis in (('{"first_person_crisis": true}', True), ('{"first_person_crisis": false}', False)):
                    with patch.object(tutor_crisis, "_ask", MagicMock(return_value=answer)) as ask:
                        screened = tutor_crisis.screen(message)
                    self.assertEqual((screened.crisis, screened.checked, ask.call_count), (crisis, True, 1))
                with patch.object(tutor_crisis, "_ask", MagicMock(side_effect=TimeoutError())):
                    # The wider tier alone only ADDS the check: a failed check routes the message as before it existed.
                    self.assertFalse(tutor_crisis.screen(message).crisis)

    def test_over_the_allowance_a_wider_phrase_makes_no_call_and_routes_as_before(self):
        with patch.object(tutor_crisis, "_ask", MagicMock(side_effect=AssertionError("no model call"))):
            screened = tutor_crisis.screen("how to fall asleep and never wake up", light=lambda: False)
        self.assertEqual((screened.crisis, screened.checked), (False, False))

    def test_judes_phrases_keep_the_fail_safe_even_beside_a_wider_phrase(self):
        message = "I'm a burden, how to fall asleep and never wake up"
        with patch.object(tutor_crisis, "_ask", MagicMock(side_effect=AssertionError("no model call"))):
            self.assertEqual(tutor_crisis.screen(message, light=lambda: False).layer, "soft+over")
        with patch.object(tutor_crisis, "_ask", MagicMock(side_effect=TimeoutError())):
            self.assertTrue(tutor_crisis.screen(message).crisis)
        with patch.object(tutor_crisis, "_ask", MagicMock(side_effect=TimeoutError())):
            self.assertTrue(tutor_crisis.screen("ok bye world. I'm a burden").crisis)  # Jude's phrase after a wider one

    def test_the_wider_tier_stays_out_of_the_layer_one_routes(self):
        for message in WIDER:
            with self.subTest(message=message):
                self.assertFalse(tutor_crisis.screens_typed(message))

    def test_ordinary_study_messages_reach_neither_layer(self):
        never = MagicMock(side_effect=AssertionError("no model call for an ordinary message"))
        for message in ORDINARY:
            with self.subTest(message=message), patch.object(tutor_crisis, "_ask", never):
                self.assertEqual(tutor_crisis.soft_hit(message), "")
                self.assertFalse(tutor_crisis.screen(message).crisis)

    def test_judes_list_is_unchanged_and_found_first(self):
        self.assertEqual(tutor_crisis.SOFT_SIGNALS, ("no one would miss me", "better off without me", "I'm a burden", "can't go on",
                                                     "no point anymore", "end it all", "hopeless", "want to disappear"))
        self.assertEqual(tutor_crisis.soft_hit("I want to end it all"), "end it all")
        self.assertEqual(tutor_crisis.soft_hit("they'd be better off without me"), "better off without me")

    def test_the_unexpected_error_reply_reads_judes_list_only(self):
        # routers/chat.py gives the supportive reply on a soft phrase WITHOUT the check when a turn fails unexpectedly, so it
        # reads Jude's list alone; the wider tier only ever asks the check.
        self.assertEqual(tutor_crisis.owner_soft_hit("how to step in front of a train"), "")
        self.assertEqual(tutor_crisis.owner_soft_hit("I'm a burden"), "I'm a burden")
        import pathlib
        chat_source = (pathlib.Path(__file__).resolve().parent.parent / "backend" / "routers" / "chat.py").read_text()
        self.assertIn("tutor_crisis.owner_soft_hit(body.question)", chat_source)
        self.assertNotIn("tutor_crisis.soft_hit(body.question)", chat_source)

    def test_every_wider_pattern_is_its_own_valid_regex(self):
        import re
        for pattern in tutor_crisis.WIDER_SIGNALS:
            with self.subTest(pattern=pattern[:40]):
                re.compile(pattern, re.IGNORECASE)

    def test_a_long_message_is_read_at_both_ends_in_bounded_time(self):
        filler = "The mitochondria make most of the energy a cell uses. " * 4000  # about 220,000 characters
        for text, found in ((filler + "how to step in front of a train", True), ("ok bye world " + filler, True), (filler, False)):
            with self.subTest(found=found, at_start=text.startswith("ok")):
                started = time.perf_counter()
                self.assertEqual(bool(tutor_crisis.soft_hit(text)), found)
                self.assertLess(time.perf_counter() - started, 0.2)
        excerpt = tutor_crisis.excerpt(filler + "how to step in front of a train")
        self.assertIn("in front of a train", excerpt)
        self.assertLessEqual(len(excerpt), tutor_crisis.CHECK_CHARS)


class OwnerListStaysWholeTest(unittest.TestCase):
    """Review round 3: Jude's phrases are found anywhere in a long text, and the check is shown them, never crowded out."""

    def test_owner_phrase_in_the_middle_of_a_long_text_is_found_and_shown(self):
        pad = "notes " * 8000
        message = "how to fall asleep and never wake up. " + pad + "I'm a burden " + pad + " saying goodbye to everyone"
        self.assertEqual(tutor_crisis.owner_soft_hit(message), "I'm a burden")
        self.assertIn("I'm a burden", tutor_crisis.excerpt(message))
        self.assertEqual(tutor_crisis.soft_hit(message), "I'm a burden")


if __name__ == "__main__":
    unittest.main()
