"""Cards, quiz and notes are made from the subject, not the deck's furniture, and a long source is
quizzed from its whole length; building a Learn session for a long guide stays quick
(services/text_processing.py noise filter + spread_chunks, services/retain.py spread, routers/quiz.py)."""
import json
import os
import random
import sys
import time
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "backend"))

from routers import materials, quiz  # noqa: E402
from services import retain, text_processing as tp  # noqa: E402

GUIDE = "00000000-0000-0000-0000-000000000002"
TERMS = "accrual ledger audit equity inventory depreciation liability revenue forecast tax ratio opinion cash".split()


def deck(slides=63):
    """A publisher deck: polling note on slide 1, objectives, a profile, a 'Name that company' prompt, then content."""
    parts = ["[Slideshow Captured: %d slides]" % slides]
    parts.append("--- Slide 1 ---\nChapter 17 Accounting\nIs the Polling tool available at an additional cost? McGraw Hill Connect lets instructors poll students.")
    parts.append("--- Slide 2 ---\nLearning Objectives\n17-1 Explain the accounting system.\n17-2 Describe the accounting cycle.")
    parts.append("--- Slide 3 ---\nObjectives\n17-1 Explain the accounting system.\n17-2 Describe the cycle.")
    parts.append("--- Slide 4 ---\nName that company\nWhich company is this?")
    parts.append("--- Slide 5 ---\nThe cycle\n© 2024 McGraw Hill. All rights reserved.\nThe accounting cycle begins with recording transactions.")
    for n in range(6, slides + 1):
        parts.append(f"--- Slide {n} ---\nTopic {n} {TERMS[n % len(TERMS)]}\nThe {TERMS[n % len(TERMS)]} concept number {n} is defined as a measurable idea.")
    return "\n".join(parts)


class NoiseTests(unittest.TestCase):
    def chunks(self):
        with patch.object(materials, "analyze_images_for_slides", MagicMock(return_value={})):
            return materials._study_chunks(deck(), [])[0]

    def test_deck_furniture_never_reaches_the_model(self):
        text = "\n".join(self.chunks())
        for noise in ("Polling tool", "McGraw Hill", "Learning Objectives", "17-1", "Name that company", "All rights reserved"):
            self.assertNotIn(noise, text)
        self.assertIn("accounting cycle begins with recording transactions", text)
        self.assertEqual(len(self.chunks()), 63 - 4, "slides 1-4 dropped, slide 5 kept without its copyright line")

    def test_content_slides_are_untouched(self):
        slides = tp.mark_noise_slides(tp.extract_slideshow_content(deck()))
        self.assertTrue(all(not s.get("noise") for s in slides[4:]))
        self.assertTrue(all(slide["content"] for slide in slides[4:]))

    def test_slide_positions_are_kept_for_images(self):
        slides = tp.extract_slideshow_content(deck())
        count = len(slides)
        marked = tp.mark_noise_slides(slides)
        self.assertEqual(len(marked), count)
        tp.inject_image_descriptions(marked, {0: "a screenshot of the poll"})
        self.assertNotIn("screenshot of the poll", tp.format_slideshow_text(marked), "an image added to a dropped slide stays out")

    def test_subject_lines_that_share_a_word_are_kept(self):
        for line in ("Polling methods predicted the election outcome.", "Copyright law grants authors exclusive rights.",
                     "Pearson's correlation measures linear association.", "Objectives of monetary policy include stable prices."):
            self.assertFalse(tp.is_noise_line(line), line)
        self.assertTrue(tp.is_noise_slide({"title": "Learning objectives", "content": ["Explain supply"]}))

    def test_pages_lose_only_the_publisher_lines(self):
        page = "Syllabus\nLearning objectives\nStudents will explain supply and demand.\nMcGraw Hill Connect polling tool instructions"
        out = tp.without_noise_lines(page)
        self.assertIn("Learning objectives", out)
        self.assertIn("supply and demand", out)
        self.assertNotIn("Connect", out)


class SpreadTests(unittest.TestCase):
    def test_spread_covers_start_middle_end_in_order(self):
        picked = retain.spread(list(range(131)))
        self.assertEqual(len(picked), 50)
        self.assertEqual(picked, sorted(set(picked)))
        self.assertEqual(picked[0], 0)
        self.assertTrue(any(60 <= n <= 70 for n in picked))
        self.assertGreaterEqual(picked[-1], 125)

    def test_a_short_list_comes_back_whole(self):
        self.assertEqual(retain.spread([1, 2, 3]), [1, 2, 3])
        self.assertEqual(len(retain.spread(list(range(50)))), 50)

    def test_chunks_for_cards_come_from_the_whole_source(self):
        chunks = [f"chunk{n:03d} " + "x" * 200 for n in range(100)]
        joined = tp.spread_chunks(chunks, 5000)
        self.assertLessEqual(len(joined), 5000)
        self.assertIn("chunk000", joined)
        self.assertIn("chunk099"[:6], joined)
        self.assertTrue(any(f"chunk0{n}" in joined for n in range(40, 60)))


_WORDS = ("the company records revenue when control of goods transfers to customers under accrual accounting principles "
          "and statements show assets liabilities equity cash flows ratio audit opinion inventory cost").split()


def long_answer(n):
    """A sentence-long slide answer built from a course's shared vocabulary, which is what makes the
    wrong-choice check compare many near-alike answers."""
    rng = random.Random(n)
    return " ".join(rng.choice(_WORDS) for _ in range(rng.randint(25, 45))).capitalize() + "."


def extension_guide_text(pairs=131):
    return "\n".join(f"Q{n}: What does slide {n} say about {TERMS[n % 13]}?\nA{n}: {long_answer(n)}" for n in range(1, pairs + 1))


class LearnSessionTests(unittest.TestCase):
    """The shape of an extension-made guide: 131 Q/A pairs with sentence-long answers."""

    def supabase(self, saved):
        table = MagicMock()
        table.select.return_value = table
        table.eq.return_value = table
        table.update.side_effect = lambda payload: saved.append(payload) or table
        table.execute.return_value = MagicMock(data=[{"quiz_questions": None, "study_guide": extension_guide_text()}])
        client = MagicMock()
        client.table.return_value = table
        return client

    def test_quiz_is_built_from_the_whole_guide_and_quickly_when_the_model_is_down(self):
        saved = []
        with patch.multiple(quiz, get_user_id=MagicMock(return_value="u1"), get_supabase=MagicMock(return_value=self.supabase(saved)),
                            chat=MagicMock(side_effect=RuntimeError("model down")), get_openai_client=MagicMock(),
                            remaining=MagicMock(return_value=0), record=MagicMock(), require=MagicMock(),
                            plan_for=MagicMock(return_value="free"), subscription_row=MagicMock(return_value=None)):
            started = time.monotonic()
            session = quiz.start_session(GUIDE, quiz.SessionRequest(types=["mc", "written"], learn=True), "Bearer t")
            elapsed = time.monotonic() - started
        questions = session["questions"]
        self.assertEqual(len(questions), 50)
        slides = [int(q["question"].split("slide ")[1].split(" ")[0]) for q in questions]
        self.assertLessEqual(slides[0], 5)
        self.assertTrue(any(55 <= n <= 75 for n in slides), "the middle is asked")
        self.assertGreaterEqual(slides[-1], 120, "the end is asked")
        self.assertEqual(saved[-1]["quiz_questions"], questions, "saved, so the next open is instant")
        self.assertLess(elapsed, 5, "building must not hog the server's one CPU for tens of seconds")

    def test_model_written_quiz_also_spreads(self):
        saved = []
        reply = json.dumps({"items": [{"distractors": [f"Option {j}-{n} " + "zq" * (n % 7 + 3) + f" unrelated{n}{j} marker{j}{n} thing{n}" for j in range(3)]} for n in range(50)]})
        response = MagicMock()
        response.choices = [MagicMock(message=MagicMock(content=reply))]
        with patch.multiple(quiz, chat=MagicMock(return_value=response), get_openai_client=MagicMock(),
                            remaining=MagicMock(return_value=0), record=MagicMock()):
            questions, _ = quiz._load_quiz(self.supabase(saved), GUIDE, "u1")
        slides = [int(q["question"].split("slide ")[1].split(" ")[0]) for q in questions]
        self.assertGreaterEqual(slides[-1], 120)


if __name__ == "__main__":
    unittest.main()
