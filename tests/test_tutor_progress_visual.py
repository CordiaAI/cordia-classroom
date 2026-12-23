"""A visual of the student's own progress ("make me a visual showing off my progress so I can brag") is drawn from
their real figures, read by the server, never from the course material or figures the model wrote."""
import sys
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import tutor_eval_harness as harness  # noqa: E402
from services import tutor_agent, tutor_snapshot  # noqa: E402

TODAY = date(2026, 12, 18)
FACTS = {"window": "last 30 days", "current_streak_days": 12, "study_minutes_30d": 640, "quizzes_taken_30d": 9,
         "average_quiz_score_percent_30d": 86, "guides_made_all_time": 14}


def run(message, args):
    keep = {}
    step = harness.scripted([("calls", [("make_visual", args)], ""), ("text", "Here it is.")])
    result = harness.run_case(message, "art history", step=step, keep=keep, selected="ready")
    return result, keep


class ProgressVisualTests(unittest.TestCase):
    def test_own_progress_is_built_by_the_server_with_no_model(self):
        with patch.object(tutor_snapshot, "progress_facts", return_value=FACTS) as facts:
            result, keep = run("make me a visual showing off my progress so I can brag",
                               {"request": "my 99 day streak and 100% scores", "own_progress": True})
        self.assertEqual(result.outcome, "visual", result.answer)
        self.assertEqual(result.answer, "Here's a visual: My last 30 days on Cordia.")
        facts.assert_called_once()
        keep["changes"]["visual"].assert_not_called()  # no model writes or draws any figure on it

    def test_the_card_shows_only_the_figures_the_server_read(self):
        card = tutor_snapshot.progress_card(FACTS, TODAY)
        self.assertEqual(card["kind"], "stats")
        values = [item["value"] for item in card["stats"]["items"]]
        self.assertEqual(values, ["12", "10.7", "86%", "14", "9"])  # 640 minutes is 10.7 hours
        self.assertNotIn("99", card["alt"])
        self.assertEqual(card["stats"]["note"], "Nov 19 to Dec 18, 2026, from my Cordia study log")

    def test_fewer_than_two_figures_draw_nothing(self):
        self.assertIsNone(tutor_snapshot.progress_card({"window": "last 30 days", "current_streak_days": 3}, TODAY))
        with patch.object(tutor_snapshot, "progress_facts", return_value={"window": "last 30 days"}):
            result, keep = run("brag card", {"request": "my progress", "own_progress": True})
        keep["changes"]["visual"].assert_not_called()
        self.assertNotEqual(result.outcome, "visual")

    def test_any_other_visual_uses_the_material_and_reads_no_figures(self):
        with patch.object(tutor_snapshot, "progress_facts") as facts:
            for args in ({"request": "the stages of mitosis"}, {"request": "the stages", "own_progress": False}):
                with self.subTest(args=args):
                    result, keep = run("draw the stages", args)
                    self.assertEqual(result.outcome, "visual", result.answer)
                    keep["changes"]["visual"].assert_called_once()
            result, keep = run("draw the stages", {"request": "the stages", "own_progress": "yes"})  # not true/false: refused
            keep["changes"]["visual"].assert_not_called()
        facts.assert_not_called()

    def test_get_progress_is_a_free_lookup(self):
        self.assertEqual(tutor_agent.KINDS["get_progress"], tutor_agent.READ)
        self.assertIn("get_progress", {tool["function"]["name"] for tool in tutor_agent.TOOLS})


class ProgressFactsTests(unittest.TestCase):
    def db(self, guides_count=14, profile=None):
        db = MagicMock()
        table = db.table.return_value
        chain = table.select.return_value.eq.return_value.limit.return_value
        chain.execute.side_effect = lambda: MagicMock(data=profile or [], count=guides_count)
        return db

    def test_figures_come_from_the_students_rows(self):
        sessions_days = {"days": [{"date": "2026-12-18", "minutes": 40}, {"date": "2026-12-10", "minutes": 25},
                                  {"date": "2026-11-01", "minutes": 300}, {"date": "2026-12-11", "minutes": 0}]}
        attempts = [{"score": 90, "completed_at": "2026-12-17T10:00:00Z"}, {"score": 70, "completed_at": "2026-12-02T10:00:00Z"},
                    {"score": 10, "completed_at": "2026-10-01T10:00:00Z"}, {"score": None, "completed_at": "2026-12-17T10:00:00Z"}]
        with patch.object(tutor_snapshot, "get_supabase", return_value=self.db()), \
             patch("routers.stats.streak_summary", return_value={"current_streak": 12, "longest_streak": 20}), \
             patch("routers.stats.activity_rows", return_value=([], attempts, {})), \
             patch("routers.stats.build_activity", return_value=sessions_days), \
             patch.object(tutor_snapshot, "grade_estimates", return_value=[{"course": "BIO 101", "estimate": 91, "week_ago": 89}]):
            facts = tutor_snapshot.progress_facts("u1", TODAY)
        self.assertEqual(facts["current_streak_days"], 12)
        self.assertEqual(facts["longest_streak_days"], 20)
        self.assertEqual(facts["study_minutes_30d"], 65)  # the 300 minutes in November are outside the 30 days
        self.assertEqual(facts["days_studied_30d"], 2)
        self.assertEqual(facts["quizzes_taken_30d"], 2)
        self.assertEqual(facts["average_quiz_score_percent_30d"], 80)
        self.assertEqual(facts["guides_made_all_time"], 14)
        self.assertEqual(facts["grade_estimates"], [{"course": "BIO 101", "percent": 91}])

    def test_a_part_that_cannot_be_read_is_left_out_not_guessed(self):
        with patch.object(tutor_snapshot, "get_supabase", return_value=self.db()), \
             patch("routers.stats.streak_summary", side_effect=RuntimeError("db down")), \
             patch("routers.stats.activity_rows", side_effect=RuntimeError("db down")), \
             patch.object(tutor_snapshot, "grade_estimates", return_value=[]):
            facts = tutor_snapshot.progress_facts("u1", TODAY)
        for key in ("current_streak_days", "study_minutes_30d", "quizzes_taken_30d", "average_quiz_score_percent_30d", "grade_estimates"):
            self.assertNotIn(key, facts)
        self.assertEqual(facts["guides_made_all_time"], 14)


if __name__ == "__main__":
    unittest.main()
