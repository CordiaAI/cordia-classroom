"""Saved progress carries each idea's id, so a card's schedule and a question's Learn level follow the idea."""
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from routers import guides  # noqa: E402
from services import guide_versions  # noqa: E402


class ProgressIdsTests(unittest.TestCase):
    def test_the_fallback_routes_keep_ids_and_drop_bad_ones(self):
        schedule = guides.FlashcardProgressRequest(schedule={"0": {"box": 1, "due": "2026-11-04", "id": "idea0001"},
                                                             "1": {"box": 0, "due": "2026-11-03", "id": "NOT VALID!"}}).schedule
        self.assertEqual(schedule["0"], {"box": 1, "due": "2026-11-04", "id": "idea0001"})
        self.assertEqual(schedule["1"], {"box": 0, "due": "2026-11-03"})
        levels = guides.LearnProgressRequest(levels={"0": {"l": 2, "at": None, "q": "what makes atp", "id": "idea0001"}}).levels
        self.assertEqual(levels["0"]["id"], "idea0001")

    def test_the_fallback_route_keeps_stale_and_duplicate_ids_without_failing(self):
        # A removed card's id or two cards sharing an id must not reject the save: entries are kept by position.
        schedule = guides.FlashcardProgressRequest(schedule={"0": {"box": 1, "due": "2026-11-04", "id": "gone0001"},
                                                             "1": {"box": 2, "due": "2026-11-05", "id": "twin0001"},
                                                             "2": {"box": 3, "due": "2026-11-06", "id": "twin0001"}}).schedule
        self.assertEqual(sorted(schedule), ["0", "1", "2"])
        self.assertEqual([schedule[key]["id"] for key in sorted(schedule)], ["gone0001", "twin0001", "twin0001"])

    def test_an_edit_that_moves_cards_keeps_the_question_id_on_its_level(self):
        cards = [{"front": "b", "idea_id": "idea0002"}, {"front": "a", "idea_id": "idea0001"}]
        questions = [{"question": "What is a?", "idea_id": "idea0001"}]
        view = guide_versions.legacy_view({"idea0001": {"box": 2, "due": "2026-11-04", "known": True, "l": 1}}, cards, questions)
        self.assertEqual(view["schedule"], {"1": {"box": 2, "due": "2026-11-04"}})  # the app stamps ids on the next save
        self.assertEqual(view["learn"]["levels"]["0"]["id"], "idea0001")


if __name__ == "__main__":
    unittest.main()
