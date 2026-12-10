"""F1b third security finding (#285, Vercel #7): the outline splitter does work in proportion to the text it
is given, not to the text times its piece count, and stops once the outline has all it can hold. A
near-20-MB single-line heading used to cost minutes of CPU on the shared backend. The splitter's output
for ordinary text is the same as before. Nothing here calls an API."""
from pathlib import Path
import sys
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from services.text_processing import (  # noqa: E402
    OUTLINE_HEADING_CHARS, OUTLINE_MAX_POINTS, OUTLINE_POINT_CHARS, _heading, _points, _split_long,
    build_outline,
)

TWENTY_MB = 20 * 1024 * 1024


def points(outline: str) -> list:
    return [line for line in outline.splitlines() if line.startswith("- ")]


class SplitterIsLinear(unittest.TestCase):
    def test_a_20_mb_single_line_heading_splits_fast_and_stops_at_the_limit(self):
        line = "# " + ("word " * (TWENTY_MB // 5)).strip()
        heading = line[2:]
        started = time.perf_counter()
        pieces = _heading(heading, OUTLINE_MAX_POINTS + 1)
        elapsed = time.perf_counter() - started
        self.assertLess(elapsed, 0.5)
        self.assertEqual(len(pieces) - 1, OUTLINE_MAX_POINTS + 1)  # one past the limit: enough to know it was cut
        self.assertTrue(pieces[0].startswith("## word"))

    def test_the_splitter_alone_is_fast_with_and_without_a_limit_on_pieces(self):
        text = ("word " * (TWENTY_MB // 5)).strip()
        for room in (OUTLINE_MAX_POINTS + 1, None):
            started = time.perf_counter()
            pieces = _split_long(text, OUTLINE_HEADING_CHARS, room)
            self.assertLess(time.perf_counter() - started, 3 if room is None else 0.5)
            self.assertTrue(all(len(piece) <= OUTLINE_HEADING_CHARS for piece in pieces))
        self.assertEqual(" ".join(pieces), text)  # unlimited: every word is kept

    def test_a_20_mb_unbroken_run_of_one_word_does_not_hang_either(self):
        started = time.perf_counter()
        pieces = _points("a" * TWENTY_MB, OUTLINE_MAX_POINTS + 1)
        self.assertLess(time.perf_counter() - started, 0.5)
        self.assertEqual(len(pieces), OUTLINE_MAX_POINTS + 1)
        self.assertTrue(all(len(piece) <= OUTLINE_POINT_CHARS + 2 for piece in pieces))

    def test_the_whole_outline_of_a_20_mb_heading_is_cut_at_400_points(self):
        outline = build_outline("# " + ("word " * (TWENTY_MB // 5)).strip())
        self.assertTrue(outline.cut)
        self.assertEqual(len(points(outline.text)), OUTLINE_MAX_POINTS)

    def test_every_kind_of_20_mb_line_ends_at_400_points(self):
        sentence = "Sentence number one. " * (TWENTY_MB // 21)
        for text in ("- " + sentence, sentence, "# " + sentence, "--- Slide 1 ---\nTitle\n" + sentence):
            outline = build_outline(text)
            self.assertTrue(outline.cut)
            self.assertLessEqual(len(points(outline.text)), OUTLINE_MAX_POINTS)

    def test_an_input_past_the_outer_bound_is_read_in_part_and_says_so(self):
        outline = build_outline("# Title\n" + "- A short point about the material.\n" * 100_000)
        self.assertTrue(outline.cut)
        self.assertEqual(len(points(outline.text)), OUTLINE_MAX_POINTS)


class OrdinaryTextIsUnchanged(unittest.TestCase):
    def test_pieces_are_sentences_packed_and_long_sentences_split_at_a_space(self):
        text = "First sentence here. " + "Second sentence is longer than the others. " * 4 + " ".join(f"w{i}" for i in range(80))
        pieces = _split_long(text.strip(), 120)
        self.assertTrue(all(len(piece) <= 120 for piece in pieces))
        self.assertEqual(" ".join(pieces), text.strip())
        self.assertEqual(pieces[0], "First sentence here. Second sentence is longer than the others. Second sentence is longer than the others.")

    def test_a_short_text_is_one_piece(self):
        self.assertEqual(_split_long("A short line.", 120), ["A short line."])
        self.assertEqual(_split_long("A short line.", 120, 5), ["A short line."])

    def test_a_limit_on_pieces_returns_the_same_first_pieces(self):
        text = " ".join(f"Sentence {i} states a fact about the material." for i in range(200))
        everything = _split_long(text, 120)
        self.assertEqual(_split_long(text, 120, 7), everything[:7])

    def test_500_bullets_are_cut_at_400(self):
        text = "\n".join(f"- Point number {i} about the material" for i in range(500))
        outline = build_outline(text)
        self.assertTrue(outline.cut)
        self.assertEqual(len(points(outline.text)), 400)
        self.assertIn("Point number 399 ", outline.text)
        self.assertNotIn("Point number 400 ", outline.text)

    def test_exactly_400_bullets_are_not_a_cut(self):
        outline = build_outline("\n".join(f"- Point number {i} about the material" for i in range(400)))
        self.assertFalse(outline.cut)
        self.assertEqual(len(points(outline.text)), 400)


if __name__ == "__main__":
    unittest.main()
