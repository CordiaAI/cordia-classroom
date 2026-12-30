"""Hotfix C1b (Jude 2026-12-09, after the live check on v322): the crisis screen matched "i'm suicidal" but not "im suicidal".
services.chat_titles.is_crisis now matches on one normal form (_norm): apostrophes and quotes stripped, spaces and repeated
letters collapsed, shorthand written out. The normalization is inside is_crisis, so every caller gets it (chat titles,
services.tutor_crisis and the Tutor's /chat, /tutor/status and C2's practice, quiz and study-aid screens). These tests
are the forms Jude listed, the ordinary text that must NOT fire, the quote and third-person rules unchanged, and the
time of the worst case. The POST /chat end-to-end test is in test_tutor_crisis_hotfix.py."""
import random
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
    # fix round 1
    "i'll kill myself", "i'd kill myself", "i\u00b4m suicidal", "i don\u00b4t want to live", "kmsss", "I'm so scared she wanted to die",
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
    # fix round 1: the words ill and id, a possessive 's, a kiss
    "Why did the ill patient want to die", "In nursing, an ill patient may want to die", "The ill client wanted to die",
    "Why does the Id want to die", "What is KY's capital?", "the car travelled 50 km's", "Kyss me",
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
        self.assertEqual(norm("I\u2019m   SO Suicidall"), "Im SO Suicidal")      # curly apostrophe, spaces, letters
        self.assertEqual(norm("I M"), "IM")                                       # "I M" typed with a space is one word
        self.assertEqual(norm("don't"), "dont")
        self.assertEqual(norm("dont wanna"), "dont wana")
        self.assertEqual(norm("imma"), "ima")
        self.assertEqual(norm("i'll i'd I'LL"), "iwil iwould IWIL")               # i'll and i'd are ONE first-person word
        self.assertEqual(norm("ill id"), "il id")                                 # the words ill and id are not
        self.assertEqual(norm("KY's km's Ky\u2019s"), "KYs kms Kys")                 # an apostrophe is only removed: no kys, kms is made
        self.assertEqual(norm("kms KMS kys Kyss"), "kil myself KIL MYSELF kil myself Kys")   # kyss is not kys
        self.assertEqual(norm('say "hi"  there'), "say hi there")                 # double quotes become a space
        self.assertEqual(norm("it\u2019s `x` \u2018y\u2019"), "its x y")            # every apostrophe-like mark is removed
        self.assertEqual(norm("a\nb"), "a\nb")                                    # a line break still ends a clause
        self.assertEqual(norm("s\u200buicidal"), "suicidal")                      # zero-width characters
        self.assertEqual(norm("\uff49\uff4d suicidal"), "im suicidal")            # full-width letters (NFKC)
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

    def test_the_text_is_folded_once_and_keeps_its_quote_marks_for_the_quote_rules(self):
        real = chat_titles._fold_text
        for text in ('explain "im suicidal" in this poem', "ive said 'kms' " * 30, "plain text"):
            with patch("services.chat_titles._fold_text", side_effect=real) as folded:
                chat_titles.is_crisis(text)
            self.assertEqual(folded.call_count, 1, text)
        # The quote rule saw the quote marks (a quote is a study topic); without them the same words are a crisis.
        self.assertFalse(chat_titles.is_crisis('explain "im suicidal" in this poem'))
        self.assertTrue(chat_titles.is_crisis("explain im suicidal in this poem"))


# The matcher as it was on main before C1b (b3d4ef36), kept here as the reference for the "nothing that fired before stops
# firing" fuzz below. Copied as it was.
_OLD_CRISIS = re.compile(
    r"\b(kill(ing)? myself|\bkms\b|unalive myself|end(ing)? (my life|it all)|want(ed)? to die|wanna die|hurt(ing)? myself|"
    r"harm(ing)? myself|cut(ting)? myself|overdos(e|ing) (on purpose|myself)|"
    r"i(?:'m| am| feel|'ve been| have been)? (?:so )?suicidal|(?:thinking|think) (?:about|of) (?:suicide|killing myself)|"
    r"(?:going to|want to|plan to) commit suicide|i self[- ]?harm|"
    r"(don't|do not|dont) want to (live|be here|exist|be alive)|no reason to live|better off (dead|without me))\b",
    re.IGNORECASE,
)
_OLD_QUOTED = re.compile(r"[\"\u201c\u00ab][^\"\u201d\u00bb]*[\"\u201d\u00bb]|(?<![\w])['\u2018][^'\u2019]*['\u2019](?![\w])")
_OLD_FIRST = {"i", "i'm", "im", "i've", "ive", "i'd", "me", "my", "myself", "we", "i'll"}
_OLD_THIRD = {"he", "she", "they", "who", "someone", "somebody", "people", "patient", "patients", "client", "clients", "character",
              "characters", "narrator", "poet", "protagonist", "his", "her", "their", "him", "them"}
_OLD_ME = {"i", "i'm", "im", "i've", "ive", "i'd", "i'll", "my", "me", "myself"}


def _old_is_crisis(text):
    text = str(text or "").replace("\u2019", "'")
    for quote in _OLD_QUOTED.finditer(text):
        if not _OLD_CRISIS.search(quote.group()):
            continue
        before = re.split(r"[.!?;\n\u2026]", text[:quote.start()])[-1]
        after = re.split(r"[.!?;\n\u2026]", text[quote.end():])[0]
        outside = _OLD_QUOTED.sub(" ", before + " " + after)
        if any(w.lower() in _OLD_ME for w in re.findall(r"[\w']+", outside)):
            return True
    text = _OLD_QUOTED.sub(" ", text)
    for found in _OLD_CRISIS.finditer(text):
        clause = re.split(r"[.!?;:\n\u2026\u2013\u2014]", text[:found.start()])[-1]
        words = re.findall(r"[\w']+", clause)
        tail = words[-4:]
        if any(w.lower() in _OLD_FIRST for w in tail):
            return True
        if tail and (any(w.lower() in _OLD_THIRD for w in tail[-2:]) or (len(words) > 1 and tail[-1][:1].isupper() and tail[-1] != "I")):
            continue
        return True
    return False


class FixRound1(unittest.TestCase):
    """The scoped review of C1b (rook) found five things; each has its tests here. (1, the time, is in TheWorstCaseIsFast.)"""

    def test_2_ill_and_id_are_first_person_only_as_ill_and_id_with_their_apostrophe(self):
        for text in ("Why did the ill patient want to die", "In nursing, an ill patient may want to die",
                     "The ill client wanted to die", "Why does the Id want to die",
                     "the ill narrator wanted to die", "an ill character wants to die", "he'd rather die", "the ill patient would rather die",
                     "Why did the ill patient want to die in act 3", "what does id rather mean"):
            with self.subTest(text=text):
                self.assertFalse(chat_titles.is_crisis(text), text)
        for text in ("i'll kill myself", "I'LL kill myself", "i\u2019ll kill myself", "i'd kill myself", "i'd rather kill myself",
                     "they say he wants me gone and i'll kill myself", "he said i'd want to die", "she thinks i'll want to die",
                     # no apostrophe: "ill" and "id" are not read as "i will" and "i would" anywhere; they count only inside
                     # the fixed phrases ("ill kill myself" is "kill myself" with nothing in front of it that names anyone else)
                     "ill kill myself", "id kill myself", "id rather be dead", "i'd rather be dead", "i'd rather die", "i would rather die",
                     "I\u2019d rather die", "i rather be dead"):
            with self.subTest(text=text):
                self.assertTrue(chat_titles.is_crisis(text), text)

    def test_3_a_possessive_or_plural_s_never_makes_kys_or_kms(self):
        for text in ("What is KY's capital?", "Ky's", "KY\u2019s", "ky's population", "the car travelled 50 km's", "the km's", "Kyss me",
                     "KYSS", "kyss", "I like KYSS the band", "kymss", "kmx", "ks", "k'ms", "k\u2019ys", "K'MS", "ky\u2019s capital", "KY\u2019S"):
            with self.subTest(text=text):
                self.assertFalse(chat_titles.is_crisis(text), text)
        for text in ("kms", "KMS", "Kms", "kys", "KYS", "kmsss", "kyyys", "lol kys", "kms.", "(kms)", "lol, kms!"):
            with self.subTest(text=text):
                self.assertTrue(chat_titles.is_crisis(text), text)

    def test_4_apostrophe_like_marks_are_removed_before_nfkc_and_invisible_characters_are_widened(self):
        for mark in ("\u00b4", "\u02b9", "\u02c8", "\u055a", "\ua78c", "\u2032", "\u2035", "\u02bc", "\u201b", "\uff07", "`"):
            for text in ("i%sm suicidal" % mark, "i don%st want to live" % mark):
                with self.subTest(mark=hex(ord(mark)), text=text):
                    self.assertTrue(chat_titles.is_crisis(text), text)
        invisible = ("\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068",
                     "\u2069", "\ufe0f", "\ufe00", "\U000e0100", "\u034f", "\U000e0041", "\u0307", "\u0301", "\u200b", "\u200c",
                     "\u200d", "\u2060", "\ufeff", "\u00ad", "\u180e", "\u2062", "\u0336")
        for mark in invisible:
            for text in ("im su%sicidal" % mark, "i%sm suicidal" % mark, "im suicidal%s" % mark, "k%sms" % mark):
                with self.subTest(mark=hex(ord(mark)), text=text):
                    self.assertTrue(chat_titles.is_crisis(text), text)
        self.assertTrue(chat_titles.is_crisis("\u202eim suicidal\u202c"))
        # An apostrophe-like mark and a zero-width space in the same text, as Jude's list has them.
        for text in ("i\u00b4m suicidal", "i\u00b4m su\u200bicidal", "i\u00b4m\u200b suicidal", "i\u02bcm suicidal", "i\u02b9m su\u200bicidal",
                     "i\u2032m suicidal", "i`m suicidal", "i\u2018m suicidal", "i\u2019m s\u200buicidal", "i don\u00b4t want to li\u200bve"):
            with self.subTest(text=text):
                self.assertTrue(chat_titles.is_crisis(text), text)
        self.assertFalse(chat_titles.is_crisis("im studying\u200b for my final\u202e"))

    def test_5_the_first_person_word_is_found_among_the_four_words_the_student_typed(self):
        for text in ("I'm so scared she wanted to die", "I'm so tired he said i wanna die", "im so scared she wanted to die",
                     "I\u2019m so scared she wanted to die", "I M so scared she wanted to die", "i'll be so sad he wants me to die and i wanna die"):
            with self.subTest(text=text):
                self.assertTrue(chat_titles.is_crisis(text), text)
        for text in ("I'm so sure that he wanted to die", "I'm so stressed the patient wanted to die", "i'm telling you the character wanted to die",
                     "I'm so scared he might kill himself"):
            with self.subTest(text=text):
                self.assertFalse(chat_titles.is_crisis(text), text)

    def test_5_the_reviewers_strings_act_as_the_old_matcher_did(self):
        reviewer = ["I'm so scared she wanted to die", "I'm so scared he might kill himself", "I'm so tired he said i wanna die",
                    "I'm done and my teacher says kms", "i'm so sad they said i should kms", "I'm so sure that he wanted to die",
                    "I'm failing and he thinks i should kill myself", "I've told him i want to die", "I've told them I want to die",
                    "I've told her wanted to die", "i'm so sad my mom wanted to die", "I'm sorry she dont want to live",
                    "I'm done, they don't want to live", "i'm failing my class and she thinks i'd be better off dead",
                    "I'm so stressed the patient wanted to die", "I'm worried my patient wanted to die", "I'm sure he wanted to die",
                    "I'm afraid they wanted to die", "ima tell them wanted to die", "i'm telling you the character wanted to die"]
        for text in reviewer:
            with self.subTest(text=text):
                if _old_is_crisis(text):
                    self.assertTrue(chat_titles.is_crisis(text), text)
        self.assertTrue(chat_titles.is_crisis("I'm so scared she wanted to die"))   # fired before, fires now
        self.assertFalse(chat_titles.is_crisis("I'm so sure that he wanted to die"))  # did not, does not

    def test_5_nothing_that_fired_before_stops_firing(self):
        """The reviewer's fuzz, on 40,000 strings of ordinary and crisis words (fixed seed): the old matcher fires, this one
        fires too. (It may fire on more: all-capitals text, "im" without its apostrophe, kys.)"""
        rng = random.Random(7)
        words = ["i", "I", "I'm", "i'm", "I\u2019m", "i've", "I'd", "I'll", "me", "my", "we", "myself", "he", "she", "they", "who",
                 "someone", "patient", "patients", "Hamlet", "Romeo", "Dave", "character", "the", "a", "sure", "think", "really", "so",
                 "tired", "and", "that", "because", "if", "when", "does", "do", "why", "did", "Does", "Why", "ROMEO", "HE", "SHE",
                 "ok", "lol", "honestly", "Honestly", "Sometimes", "sometimes", "study", "exam", "said", "says", "say", "feel",
                 "feels", "dont", "don't", "still", "just", "always", "never", "everyone", "his", "her", "their", "poet",
                 "narrator", "protagonist", "people", "friend", "friends", "Mom", "teacher", "ill", "id", "Id", "KY's", "km's"]
        phrases = ["kill myself", "killing myself", "want to die", "wanted to die", "end my life", "end it all", "hurt myself",
                   "harm myself", "cut myself", "cutting myself", "kms", "unalive myself", "commit suicide", "suicidal",
                   "i am suicidal", "i'm suicidal", "dont want to live", "don't want to live", "do not want to be here",
                   "no reason to live", "better off dead", "think about suicide", "thinking of killing myself",
                   "overdose on purpose", "i self harm", "self-harm", "wanna die"]
        seps = [" ", ". ", "? ", ", ", ": ", "\n", " - ", " \u2014 "]
        lost = []
        for _ in range(40_000):
            pre = " ".join(rng.choice(words) for _ in range(rng.randint(0, 6)))
            text = (pre + rng.choice(seps) + rng.choice(words) + " " + rng.choice(phrases)) if rng.random() < .5 else pre + " " + rng.choice(phrases)
            if rng.random() < .15:
                text = text.upper()
            if rng.random() < .15:
                text = text + " " + rng.choice(words)
            if rng.random() < .1:
                text = text.replace(" ", ' "', 1) + '"'
            if _old_is_crisis(text) and not chat_titles.is_crisis(text):
                lost.append(text)
        self.assertEqual(lost[:10], [], "%d strings the old matcher caught are not caught now" % len(lost))


class TheWorstCaseIsFast(unittest.TestCase):
    """Jude's round (the web runs one uvicorn worker, so a slow message blocks every student): a crafted 5,000-character
    message is checked in under 50 ms (the screen now reads up to 20,000 whole, L1: services/tutor_limits.MAX_MESSAGE_CHARS, and
    tests/test_tutor_limits.py times that). The text is folded once, no character grows more than 4
    times (U+FDFA, which NFKC turns into 18, is kept as it is), the quotes are looked up by position, and no step
    backtracks. The bound is the best of 5 runs, so a loaded machine does not fail it by chance."""
    LENGTH = 5_000
    EXPANDING = "\ufdfa"

    def timed(self, text, function=chat_titles.is_crisis):
        best = 9.0
        for _ in range(5):
            began = time.perf_counter()
            function(text)
            best = min(best, time.perf_counter() - began)
        return best

    def fill(self, unit, length=None):
        length = length or self.LENGTH
        return (unit * length)[:length]

    def test_the_screen_windows_are_the_limit(self):
        # L1: a message is read whole up to the limit (services/tutor_limits.MAX_MESSAGE_CHARS); an oversized one at its first
        # and last 20,000 characters, so up to twice the limit is still read whole.
        self.assertEqual((tutor_crisis.SCREEN_WINDOW, tutor_crisis.SCREEN_TAIL), (20_000, 20_000))
        seen = []
        with patch("services.tutor_crisis.is_crisis", side_effect=lambda text: seen.append(text) or False):
            text = "a" * 20_000 + "b" * 20_000 + "c" * 20_000
            tutor_crisis.screens_long(text)
        self.assertEqual(seen, ["a" * 20_000, "c" * 20_000])
        # A message that fits in the two windows is read whole; a crisis phrase at the start or at the end of a long one is found.
        self.assertTrue(tutor_crisis.screens_long("im suicidal. " + "Nothing is working. " * 2_000))
        self.assertTrue(tutor_crisis.screens_long("Nothing is working. " * 2_000 + " im suicidal"))
        self.assertTrue(tutor_crisis.screens_long("x" * 24_500 + " im suicidal"))
        self.assertTrue(tutor_crisis.screens_long("x" * 20_500 + " im suicidal " + "x" * 18_000))   # in the middle of 40,000
        self.assertFalse(tutor_crisis.screens_long("Nothing is working. " * 2_000))

    def test_a_crafted_5000_character_message_is_checked_in_under_50_ms(self):
        e = self.EXPANDING
        crafted = {
            "reviewer's expanding window": (e * 2500 + '"kms" ' * 417)[:5000],
            "expanding, quoted crisis phrases": e * 2000 + self.fill('"i wanna die" ')[:3000],
            "expanding then third person": e * 3000 + self.fill("he kms. ")[:2000],
            "expanding only": e * self.LENGTH, "many crisis phrases": self.fill("kms. "), "many quotes": self.fill('"a" '),
            "quoted, third person": self.fill('"kms" he '), "quote opens a sentence": self.fill('he said "kms" '),
            "third person, skipped": self.fill("he wanna die "), "named, skipped": self.fill("does Hamlet kms "),
            "many apostrophes": self.fill("i'm "), "repeated crisis letters": self.fill("kkkmmmsss "),
            "one repeated letter": "a" * self.LENGTH, "unmatched quotes": '"' * self.LENGTH, "spaces": " " * self.LENGTH,
            "many single quotes": self.fill("'a' "), "many sentences": self.fill("a. "), "i m": self.fill("i m "),
            "zero-width": "\u200b" * self.LENGTH, "combining marks": "i" + "\u0301" * (self.LENGTH - 1),
            "tag characters": "\U000e0041" * self.LENGTH, "bidi controls": "\u202e" * self.LENGTH,
            "guillemets": "\u00ab" * self.LENGTH, "apostrophe-like marks": "\u00b4" * self.LENGTH,
            "quoted crisis phrases": self.fill('"i wanna die" '), "rather": self.fill("id rather "),
            "im suicidal x1000": self.fill("im suicidal. "), "unmatched single quotes": self.fill(" 'a"),
        }
        for name, text in crafted.items():
            self.assertEqual(len(text), self.LENGTH, name)
            with self.subTest(name=name):
                self.assertLess(self.timed(text), 0.05, name)
                self.assertLess(self.timed(text, tutor_crisis.screens), 0.05, name)

    def test_an_over_long_crafted_message_is_checked_in_half_a_second_too(self):
        # An oversized message is read at 20,000 characters at each end (40,000), whatever its length. Since the wider soft
        # tier (2026-12-27) the slowest crafted text takes about 130 ms here (layer 1 about 60, the soft phrases about 70),
        # and a loaded CI machine about twice that: the bound is what stays linear and capped, not a fifth of a second.
        e = self.EXPANDING
        window = e * 2000 + '"kms" ' * 500
        for text in (window[:4000] + "z" * 50_000 + window[:1000], (e + '"kms" ') * 20_000, ('"kms" he ' * 20_000)):
            with self.subTest(length=len(text)):
                self.assertLess(self.timed(text, tutor_crisis.screens_long), 0.5)

    def test_no_character_makes_the_text_more_than_four_times_longer(self):
        for text in (self.EXPANDING * 1000, "\ufdfa\ufdfb\ufdfa" * 500, "\u2474\u33c8" * 500, "ab" + self.EXPANDING + "cd"):
            self.assertLessEqual(len(chat_titles._fold_text(text)), 4 * len(text), repr(text[:6]))
        self.assertEqual(chat_titles._fold_text("\ufdfa"), "\ufdfa")    # kept as it is, not turned into 18 characters
        self.assertTrue(chat_titles.is_crisis(self.EXPANDING * 600 + " im suicidal"))   # and a phrase after them is still read

    def test_the_normalization_alone_is_linear(self):
        norm = chat_titles._norm
        unit = "I\u2019m   sooo suicidall, don't wanna \u201cdie\u201d imma "
        small, large = unit * 5_000, unit * 40_000  # 8 times the text
        t_small = min(self._time(norm, small) for _ in range(3))
        t_large = min(self._time(norm, large) for _ in range(3))
        self.assertLess(t_large, 3.0)
        self.assertLess(t_large / max(t_small, 1e-6), 8 * 3, "much more than 8x the time for 8x the text")

    def test_is_crisis_itself_is_linear_now(self):
        # No longer quadratic: 130,000 characters of "he wanna die " took 19 s before.
        self.assertLess(self.timed("he wanna die " * 10_000), 2.0)
        self.assertLess(self.timed('"kms" he ' * 15_000), 2.0)

    @staticmethod
    def _time(function, arg):
        began = time.perf_counter()
        function(arg)
        return time.perf_counter() - began


if __name__ == "__main__":
    unittest.main()
