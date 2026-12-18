"""The answer check and the memory-context search must do bounded work on hostile saved text
(second security review of main: POST /quiz/{id}/submit and POST /quiz/{id}/remember).

* retain._distance is the edit distance the answer check always used, now computed with one big-integer
  step per letter instead of a full table, so a 1,000-letter answer against a 1,001-letter response is
  checked in milliseconds. Every result must equal the old table's.
* memory_context._snippet and choice_shapes' month pattern no longer rescan a run of "<", "[IMG:" or
  month names once per character.
"""

import os
import random
import re
import sys
import time
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))
os.environ.setdefault("RETAIN_SIGNING_KEY", "test-only-key")

from routers import quiz
from services import choice_shapes, memory_context, retain

GUIDE_ID = "00000000-0000-0000-0000-000000000001"


def old_distance(a: str, b: str) -> int:
    """retain._distance before this change: the full table, kept here as the reference."""
    previous = list(range(len(b) + 1))
    for i, char_a in enumerate(a, 1):
        current = [i]
        for j, char_b in enumerate(b, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (char_a != char_b)))
        previous = current
    return previous[-1]


def term_pairs(count: int, seed: int) -> list:
    """Term-style pairs: a word or short phrase and a mistyped, shortened, extended or unrelated one."""
    rng = random.Random(seed)
    alphabet = "abcdefghijklmnopqrstuvwxyz  -"
    pairs = []
    for _ in range(count):
        base = "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 22)))
        other = list(base)
        for _ in range(rng.choice((0, 0, 1, 1, 2, 3, 5, 9))):
            where = rng.randint(0, len(other))
            kind = rng.choice(("insert", "delete", "change"))
            if kind == "insert" or not other:
                other.insert(where, rng.choice(alphabet))
            elif kind == "delete":
                del other[min(where, len(other) - 1)]
            else:
                other[min(where, len(other) - 1)] = rng.choice(alphabet)
        if rng.random() < 0.15:
            other = [rng.choice(alphabet) for _ in range(rng.randint(0, 22))]
        pairs.append((base, "".join(other)))
    return pairs


def fastest(run, tries=5) -> float:
    best = float("inf")
    for _ in range(tries):
        start = time.perf_counter()
        run()
        best = min(best, time.perf_counter() - start)
    return best


class DistanceMatchesTheOldTableTests(unittest.TestCase):
    def test_no_difference_on_100000_random_term_style_pairs(self):
        differences = [(a, b) for a, b in term_pairs(100_000, 20261130) if retain._distance(a, b) != old_distance(a, b)]
        self.assertEqual(differences[:5], [])

    def test_edges(self):
        for a, b in (("", ""), ("", "abc"), ("abc", ""), ("a", "a"), ("kitten", "sitting"), ("flaw", "lawn"),
                     ("a" * 70, "b" * 70), ("a" * 70, "a" * 69), ("ab" * 40, "ba" * 41)):
            self.assertEqual(retain._distance(a, b), old_distance(a, b), (a, b))

    def test_the_answer_checks_give_the_old_verdicts(self):
        """fill_matches and _same_word with the new distance against the same functions with the old one."""
        pairs = term_pairs(20_000, 7)
        new = [(retain.fill_matches(a, b), retain._same_word(a, b), retain.mentions_answer(a, b)) for a, b in pairs]
        with patch.object(retain, "_distance", old_distance):
            old = [(retain.fill_matches(a, b), retain._same_word(a, b), retain.mentions_answer(a, b)) for a, b in pairs]
        self.assertEqual(new, old)
        self.assertTrue(any(verdict[0] for verdict in new) and not all(verdict[0] for verdict in new))


class OneThousandLettersTests(unittest.TestCase):
    @staticmethod
    def letters(count, seed):
        rng = random.Random(seed)
        return "".join(rng.choice("abcdefghij") for _ in range(count))

    ANSWER = letters.__func__(1000, 3)
    # One letter longer, so the length check lets it through and every letter has to be compared.
    RESPONSE = letters.__func__(1001, 4)

    def test_one_check_takes_milliseconds(self):
        self.assertLess(fastest(lambda: retain.fill_matches(self.RESPONSE, self.ANSWER)), 0.020)
        self.assertLess(fastest(lambda: retain._same_word(self.RESPONSE, self.ANSWER)), 0.020)
        self.assertFalse(retain.fill_matches(self.RESPONSE, self.ANSWER))

    def test_the_close_miss_still_counts(self):
        typo = self.ANSWER[:500] + "z" + self.ANSWER[501:]
        self.assertTrue(retain.fill_matches(typo, self.ANSWER))

    def test_a_full_submit_of_100_such_attempts_takes_under_a_second(self):
        question = {"question": "Name it.", "options": [self.ANSWER, "x", "y", "z"], "correct_index": 0}
        tables = {"study_guides": MagicMock(), "quiz_attempts": MagicMock(), "study_sessions": MagicMock()}
        tables["study_guides"].select.return_value.eq.return_value.eq.return_value.execute.return_value = \
            SimpleNamespace(data=[{"quiz_questions": [question] * 100}])
        db = MagicMock()
        db.table.side_effect = lambda name: tables[name]
        attempts = [{"concept": n, "type": "fill", "response": self.RESPONSE} for n in range(100)]

        def submit():
            return quiz.submit_quiz(GUIDE_ID, quiz.QuizSubmission(attempts=attempts), "Bearer t")

        with patch.object(quiz, "get_user_id", return_value="u1"), patch.object(quiz, "get_supabase", return_value=db), \
             patch("routers.stats._update_streak"):
            seconds = fastest(submit, tries=3)
            result = submit()
        self.assertEqual((result["total"], result["correct"]), (100, 0))
        self.assertLess(seconds, 1.0, f"{seconds:.2f} s")


class MarkupIsLinearTests(unittest.TestCase):
    def test_a_long_run_of_open_brackets_or_image_markers_is_read_in_milliseconds(self):
        for label, text in (("<", "<" * 200_000), ("[IMG:", "[IMG:" * 200_000), ("[", "[" * 200_000)):
            with self.subTest(run=label):
                seconds = fastest(lambda: memory_context._snippet(text, ["abc"]), tries=5)
                self.assertLess(seconds, 0.050, f"{seconds:.3f} s")

    def test_the_same_run_after_a_normal_note_and_before_a_match(self):
        note = "Intro text. " + "<" * 200_000 + " The Cumberland Road was finished in 1837. " + "[IMG:" * 200_000
        self.assertEqual(memory_context._snippet(note, ["cumberland"])[0], 0)  # the sentence is past what is read
        note = "The Cumberland Road was finished in 1837. " + "<" * 200_000
        self.assertEqual(memory_context._snippet(note, ["cumberland"]), (1, "The Cumberland Road was finished in 1837."))

    def test_normal_notes_give_the_snippet_they_gave_before(self):
        def before(text, terms):  # the function as it was, for text without a "<" or "[" inside a tag
            best, best_hits = "", 0
            for sentence in re.split(r"(?<=[.!?])\s+|\n+", re.sub(r"<[^>]+>|\[IMG:[^\]]*\]", " ", text or "")[:20000]):
                hits = sum(1 for term in terms if term in sentence.lower())
                if hits > best_hits:
                    best, best_hits = sentence.strip(), hits
            return best_hits, best[:240]

        rng = random.Random(11)
        pieces = ["Mitosis splits one cell in two.", "The Cumberland Road was finished in 1837!", "<p>", "</p>", "<b>bold</b>",
                  "[IMG: figure-3.png]", "[IMG:a b]", "\n", "\n\n", "  ", "Is osmosis passive?", "a < b and c > d", "x[1] = y[2]",
                  "Ribosomes make protein.", "<br/>", "5 > 3."]
        terms = ["mitosis", "cumberland", "osmosis", "ribosomes", "protein"]
        for _ in range(3000):
            text = " ".join(rng.choice(pieces) for _ in range(rng.randint(0, 40)))
            self.assertEqual(memory_context._snippet(text, terms), before(text, terms), text)

    def test_tags_and_markers_do_not_use_up_the_read_window(self):
        text = ("<p></p>" * 2500) + ("Filler words. " * 900) + "The Cumberland Road was finished in 1837."
        self.assertGreater(len(text), 20_000)
        self.assertEqual(memory_context._snippet(text, ["cumberland"])[0], 1)


class MonthNamesAreLinearTests(unittest.TestCase):
    def test_a_run_of_month_names_inside_a_short_phrase_is_checked_in_milliseconds(self):
        for month in ("jan", "mar", "may", "dec"):
            with self.subTest(month=month):
                text = "x " + month * 66_000
                self.assertLess(fastest(lambda: choice_shapes.shape(text), tries=2), 2.0)
                self.assertLess(fastest(lambda: choice_shapes.shape(text + " x"), tries=2), 2.0)

    def test_dates_and_phrases_with_a_date_are_read_as_before(self):
        for text, kind in (("July 4, 1776", "date"), ("4 Jul 1776", "date"), ("Sept. 1939", "date"), ("In July 1776", "templated"),
                           ("Signed on March 3, 1887", "templated"), ("Early in September 1939", "templated"),
                           ("1863", "year"), ("about 45%", "number"), ("mitosis", "short"),
                           ("Januaryx 4, 1776", "date")):
            self.assertEqual(choice_shapes.shape(text).kind, kind, text)


class SubmitIsLimitedPerStudentTests(unittest.TestCase):
    def test_the_31st_submit_in_a_minute_is_refused_and_another_student_is_not(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        app = FastAPI()
        app.include_router(quiz.router)
        client = TestClient(app)
        url = f"/quiz/{GUIDE_ID}/submit"
        with patch.object(quiz, "get_user_id", return_value="u-limit"), patch.object(quiz, "get_supabase", return_value=MagicMock()), \
                patch("auth_utils.verified_user_id", side_effect=lambda token: token):  # rate_limit keys on verified ids (SEC1)
            ana = {"Authorization": "Bearer ana-limit-test"}
            self.assertEqual([client.post(url, json={}, headers=ana).status_code for _ in range(30)], [400] * 30)  # "No answers submitted": past the limit
            self.assertEqual(client.post(url, json={}, headers=ana).status_code, 429)
            self.assertEqual(client.post(url, json={}, headers={"Authorization": "Bearer bo-limit-test"}).status_code, 400)


if __name__ == "__main__":
    unittest.main()
