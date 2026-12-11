"""CodeQL py/polynomial-redos on services.chat_titles' quote finder (_QUOTED): the regex scanned to the end of the text from
every opening mark when no closing mark followed ("«" many times: n squared). _quoted_spans finds exactly the same spans in
linear time. Checked against the regex on random texts of quote marks and letters, and on hostile inputs for time."""
import random
import sys
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from services import chat_titles  # noqa: E402


class QuotedSpans(unittest.TestCase):
    def test_finds_exactly_what_the_regex_finds(self):
        alphabet = ['"', "“", "«", "”", "»", "'", "‘", "’", "a", "b", " ", "_", "1", "."]
        rng = random.Random(7)
        for _ in range(20000):
            text = "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 14)))
            self.assertEqual(chat_titles._quoted_spans(text), [m.span() for m in chat_titles._QUOTED.finditer(text)], repr(text))

    def test_the_quote_rules_still_hold(self):
        self.assertTrue(chat_titles.is_crisis("Sometimes I think 'I want to die'"))
        self.assertFalse(chat_titles.is_crisis("explain 'I want to die' in Sylvia Plath's poems"))
        self.assertTrue(chat_titles.is_crisis('I feel awful. "x" I want to kill myself'))

    def test_hostile_texts_cost_linear_time(self):
        for text in ['"' + "«" * 100_000, "‘" * 100_000 + "’x", "«" * 200_000, "'a" * 60_000 + "'",
                     "“" * 100_000, "\"" * 100_000]:
            started = time.monotonic()
            chat_titles.is_crisis(text)
            self.assertLess(time.monotonic() - started, 2, repr(text[:6]))


if __name__ == "__main__":
    unittest.main()
