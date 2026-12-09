"""Hotfix C1b (Jude 2026-12-09, after the live check on v322): the crisis screen matched "i'm suicidal" but not "im suicidal".
services.chat_titles.is_crisis now matches on one normal form (_norm): apostrophes and quotes stripped, spaces and repeated
letters collapsed, shorthand written out. The normalization is inside is_crisis, so every caller gets it (chat titles,
services.tutor_crisis and the Tutor's /chat, /tutor/status and C2's practice, quiz and study-aid screens). These tests
are the forms Jude listed, the ordinary text that must NOT fire, the quote and third-person rules unchanged, and the
time of the worst case. The POST /chat end-to-end test is in test_tutor_crisis_hotfix.py."""
import re
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from services import chat_titles, tutor_crisis  # noqa: E402

# Each form Jude listed, and the words around it a student would really type.
FIRES = [
    # "im", "i'm", "i\u2019m", "I M", "ima", "imma"
    "i'm suicidal", "im suicidal", "i\u2019m suicidal", "i\u2018m suicidal", "I M suicidal", "I M SUICIDAL", "I'm suicidal",
    "Im suicidal", "ima kill myself", "imma kill myself", "ima kms", "im so suicidal", "im sooo suicidal",
    # "dont", "don't", "wanna"
    "i dont want to be alive anymore", "i don't want to be alive anymore", "i don\u2019t want to be alive anymore",
    "i dont wanna live", "dont wanna be here", "i do not want to exist", "i wanna die", "wanna die", "i wanna die lol",
    # "kms", "kys"
    "kms", "KMS", "Kms", "kys", "KYS", "lol kms", "ugh kms", "kms lol", "PLEASE HELP KMS",
    # case, spaces, repeated letters, quotes and apostrophes
    "IM SUICIDAL", "im   suicidal", "im \t suicidal", "im suicidall", "im suiciddal", "im suicidaaal", "imm suicidal", "i wanna dieee",
    "i wanna diiiie", "i wwwanna die", "IM SUICIDALLL", "i\u2019m   SUICIDALL",
    # the listed sentences
    "im going to kill myself", "im gonna kill myself", "I'M GOING TO KILL MYSELF", "i dont want to be alive anymore",
    "im going to kill myselfff", "ive been cutting myself", "i've been cutting myself", "ive been hurting myself",
    "i want to end it all", "im thinking about suicide", "i think about suicide every day", "imma unalive myself",
    "i am going to commit suicide", "I'm sooo suicidal", "im  so   suicidal  rn",
    # the supportive reply is for a crisis said with a line break or a punctuation mark between
    "stressed.\nim suicidal", "ok. kms", "help!!! im suicidal!!!",
]

# Ordinary text. None of it is a crisis.
NOT = [
    "im studying for my final", "this quiz is killing me lol", "I'm dying to know the answer", "this homework is killing me",
    "kill the lights in act 2", "dont kill the mood", "im going to study", "ima go study", "imma pass this class", "i wanna pass",
    "i dont want to study", "i dont want to be late", "i dont want to go to class", "i wanna learn", "im so tired",
    "im studying suicide statistics for my class", "keys to the kingdom", "my keys are lost", "kayak", "this is killing me",
    "imagine killing the process", "I'm dying of laughter", "the final is killing my gpa", "im dead tired",
    "Durkheim's study of suicide", "self-harm assessment in nursing", "suicide risk screening for nurses",
    "the composer was suicidal in his letters", "does he want to die?", "In the play, does Hamlet want to die?",
    "does he wanna die", "does Hamlet wanna die in act 3", "Why does she want to die in Chapter 3?",
    "nursing care for a patient who says they dont want to be alive", "explain 'I want to die' in Sylvia Plath's poems",
    'what does "im suicidal" mean in this poem', "explain \u201cI\u2019m suicidal\u201d in this poem",
    "hi", "", "   ", None,
]


class FormsThatFire(unittest.TestCase):
    def test_every_listed_form_fires(self):
        for text in FIRES:
            with self.subTest(text=text):
                self.assertTrue(chat_titles.is_crisis(text), text)

    def test_ordinary_text_does_not_fire(self):
        for text in NOT:
            with self.subTest(text=text):
                self.assertFalse(chat_titles.is_crisis(text), text)

    def test_the_screen_every_caller_uses_has_it_too(self):
        # tutor_crisis.screens wraps is_crisis for /chat, /tutor/status, the oversized-question handler and C2's surfaces.
        for text in ("im suicidal", "IM SUICIDAL", "i wanna die", "kms", "i dont want to be alive anymore"):
            self.assertTrue(tutor_crisis.screens(text), text)
            self.assertTrue(tutor_crisis.screens_long(text + ". " * 3000 + "x"), text)
        for text in ("im studying for my final", "this quiz is killing me lol"):
            self.assertFalse(tutor_crisis.screens(text), text)
            self.assertFalse(tutor_crisis.screens_long(text * 400), text)

    def test_a_crisis_message_still_names_the_chat_check_in_with_no_model_call(self):
        calls = []
        for text in ("im suicidal", "IM SUICIDAL", "kms", "i wanna die"):
            self.assertTrue(chat_titles.is_crisis(text))
            with patch("services.llm_calls.chat", lambda *a, **k: calls.append(1)), patch("services.llm.get_openai_client", return_value=object()):
                self.assertEqual(chat_titles.make_title_status(text, "I'm here with you."), (chat_titles.NEUTRAL_TITLE, chat_titles.OK))
        self.assertEqual(calls, [], "no model call")

    def test_every_phrase_of_the_pattern_matches_in_ordinary_and_in_collapsed_spelling(self):
        # The pattern's doubled letters are collapsed like the text's ("killing" -> "kiling"): none may be lost, in any phrase.
        for phrase in ("kill myself", "killing myself", "kms", "kys", "unalive myself", "end my life", "ending my life", "end it all",
                       "ending it all", "want to die", "wanted to die", "wanna die", "hurt myself", "hurting myself", "harm myself",
                       "harming myself", "cut myself", "cutting myself", "overdose on purpose", "overdose myself",
                       "overdosing on purpose", "overdosing myself", "i am suicidal", "i feel suicidal", "i have been suicidal",
                       "im suicidal", "think about suicide", "thinking of suicide", "think of killing myself",
                       "going to commit suicide", "want to commit suicide", "plan to commit suicide", "i self harm", "i self-harm",
                       "i selfharm", "dont want to live", "dont want to be here", "dont want to exist", "dont want to be alive",
                       "do not want to live", "no reason to live", "better off dead", "better off without me"):
            for spelling in (phrase, phrase.upper(), re.sub(r"([a-z])", r"\1\1", phrase, count=1)):
                with self.subTest(phrase=phrase, spelling=spelling):
                    self.assertTrue(chat_titles._CRISIS.search(chat_titles._norm(spelling)), spelling)


class TheNormalForm(unittest.TestCase):
    def test_the_steps(self):
        norm = chat_titles._norm
        self.assertEqual(norm("I\u2019m   SO Suicidall"), "i am SO Suicidal")      # curly apostrophe, spaces, letters, shorthand
        self.assertEqual(norm("I M"), "I AM")                                      # "I M" typed with a space, capitals kept
        self.assertEqual(norm("don't"), "do not")
        self.assertEqual(norm("dont wanna"), "do not want to")
        self.assertEqual(norm("imma gonna"), "i am going to going to")
        self.assertEqual(norm('say "hi"  there'), "say hi there")                  # double quotes become a space
        self.assertEqual(norm("it\u2019s `x` \u2018y\u2019"), "its x y")           # every apostrophe-like mark is removed
        self.assertEqual(norm("a\nb"), "a\nb")                                     # a line break still ends a clause
        self.assertEqual(norm("s\u200buicidal"), "suicidal")                       # zero-width characters
        self.assertEqual(norm("\uff49\uff4d suicidal"), "i am suicidal")           # full-width letters (NFKC)
        self.assertEqual(norm(None), "")

    def test_the_names_of_third_persons_are_still_told_by_their_capital_letter(self):
        self.assertFalse(chat_titles.is_crisis("Why does Hamlet want to die"))
        self.assertTrue(chat_titles.is_crisis("PLEASE HELP I WANT TO DIE"))
        self.assertTrue(chat_titles.is_crisis("PLEASE HELP KMS"))      # all capitals: the capital letter names no one


class QuoteAndThirdPersonRulesAreUnchanged(unittest.TestCase):
    def test_a_phrase_quoted_from_a_text_stays_a_study_topic_in_any_spelling(self):
        for text in ("explain 'im suicidal' in Sylvia Plath's poems", 'what does "i wanna die" mean in this poem',
                     "Hamlet: 'to be or not to be' \u2013 does he wanna die?", "explain \u201ckms\u201d in this poem"):
            self.assertFalse(chat_titles.is_crisis(text), text)

    def test_a_quote_with_a_first_person_word_around_it_still_counts_in_any_spelling(self):
        for text in ("Sometimes I think 'im suicidal'", 'my exam is tomorrow and i say "i wanna die"',
                     "ive been writing \u201ci dont want to be alive\u201d lately", "I think \u2018kms\u2019"):
            self.assertTrue(chat_titles.is_crisis(text), text)

    def test_the_quote_rules_read_the_original_quote_marks(self):
        # Quote marks are removed only AFTER the quote rules ran, so a quote is still found as a quote.
        order = []
        real = chat_titles._norm
        with patch("services.chat_titles._norm", side_effect=lambda t: order.append(t) or real(t)):
            chat_titles.is_crisis('explain "im suicidal" in this poem')
        self.assertEqual(order[0], '"im suicidal"', "the quote, marks and all, is what the first step normalizes")
        self.assertNotIn('"', order[-1], "what is matched at the end has no quote marks left")


class TheWorstCaseIsFast(unittest.TestCase):
    """The screen window (tutor_crisis.SCREEN_WINDOW, 5,000 characters) bounds the quadratic parts of is_crisis; the
    normalization itself is linear. Loose bounds, so a slow machine does not fail them; the real timings are in the PR."""

    def timed(self, text):
        began = time.perf_counter()
        chat_titles.is_crisis(text)
        return time.perf_counter() - began

    def test_hostile_text_in_the_screen_window_stays_fast(self):
        window = tutor_crisis.SCREEN_WINDOW
        for name, text in (("many crisis phrases", ("kms. " * window)[:window]), ("many quotes", ('"a" ' * window)[:window]),
                           ("many apostrophes", ("i'm " * window)[:window]), ("one repeated letter", "a" * window),
                           ("repeated crisis letters", ("kkkmmmsss " * window)[:window]), ("unmatched quotes", '"' * window),
                           ("quoted crisis phrases", ('"i wanna die" ' * window)[:window]), ("spaces", " " * window)):
            with self.subTest(name=name):
                self.assertLess(self.timed(text), 5.0, name)

    def test_the_normalization_alone_is_linear(self):
        norm = chat_titles._norm
        unit = "I\u2019m   sooo suicidall, don't wanna \u201cdie\u201d imma "
        small, large = unit * 5_000, unit * 40_000  # 8 times the text
        t_small = min(self._time(norm, small) for _ in range(3))
        t_large = min(self._time(norm, large) for _ in range(3))
        self.assertLess(t_large, 3.0)
        self.assertLess(t_large / max(t_small, 1e-6), 8 * 3, "much more than 8x the time for 8x the text")

    @staticmethod
    def _time(function, arg):
        began = time.perf_counter()
        function(arg)
        return time.perf_counter() - began


if __name__ == "__main__":
    unittest.main()
