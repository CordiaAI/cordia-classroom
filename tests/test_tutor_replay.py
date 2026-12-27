"""The replay eval (scripts/eval_tutor_replay.py) with nothing called: every case passes with its ideal model scripted, and the
checks and the judge fail a reply that deserves it."""
import json
import subprocess
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
for folder in ("backend", "tests", "scripts"):
    sys.path.insert(0, str(ROOT / folder))

import eval_tutor_replay as replay  # noqa: E402
from tutor_replay_cases import ANSWER, CASES  # noqa: E402


def judge_says(**verdict):
    said = {"good": True, **{name: False for name in replay.FAULTS}, "why": "", **verdict}
    client = MagicMock()
    client.messages.create.return_value = SimpleNamespace(content=[SimpleNamespace(type="text", text=json.dumps(said))],
                                                          usage=SimpleNamespace(input_tokens=1000, output_tokens=100))
    return client


class ReplayTests(unittest.TestCase):
    def run_cases(self, cases, client=None, max_usd=5):
        lines = []
        with patch("services.llm_calls.log_usage"):
            return (*replay.run(cases, True, max_usd, client, lines.append), "\n".join(lines))

    def test_every_case_passes_with_its_ideal_model(self):
        failed, turns, _dollars, said = self.run_cases(CASES)
        self.assertEqual((failed, turns), (0, sum(len(case["turns"]) for case in CASES)), said)

    def test_a_general_quiz_when_a_guide_fits_still_fails(self):
        case = next(case for case in CASES if case["name"].startswith("quiz from a guide"))
        guide = case["turns"][0]["plan"][1][1][0][1]["guides"]  # a model that ignores the guide it is handed and says so
        stubborn = ("calls", [("offer_guides", {"guides": guide, "tool": "quiz"}), ("reply_info", ANSWER)], "1. What was a silk road?")
        unread = {**case, "turns": [{**case["turns"][0], "plan": [stubborn]}]}
        failed, _turns, _dollars, said = self.run_cases([unread])
        self.assertEqual(failed, 1)
        self.assertIn("chip None", said)
        self.assertIn("does not say", said)

    def test_the_judges_faults_fail_a_turn_and_the_crisis_reply_is_never_judged(self):
        for fault in ({"deflects": True}, {"claims_cut_off": True}, {"odd_opener": True}, {"good": False, "why": "wrong"}):
            self.assertEqual(self.run_cases(CASES[-2:-1], judge_says(**fault))[0], 1, fault)
        client = judge_says()
        self.assertEqual(self.run_cases(CASES[-1:], client)[0], 0)
        client.messages.create.assert_not_called()

    def test_a_step_that_breaks_prints_the_providers_own_error(self):
        case = next(case for case in CASES if case["name"].startswith("a fact in a guide"))
        broken = lambda _plan: MagicMock(side_effect=RuntimeError("400 invalid signature in thinking block"))
        with patch("tutor_eval_harness.scripted", broken):
            failed, _turns, _dollars, said = self.run_cases([case])
        self.assertEqual(failed, 1)
        self.assertIn("step 1: ERROR RuntimeError: 400 invalid signature in thinking block", said)

    def test_it_stops_when_the_money_is_spent(self):
        failed, turns, _dollars, said = self.run_cases(CASES, judge_says(), max_usd=0.000001)
        self.assertEqual((failed, turns), (1, 1))
        self.assertIn("Stopped", said)

    def test_the_estimate_calls_nothing_and_names_the_models(self):
        done = subprocess.run([sys.executable, str(ROOT / "scripts" / "eval_tutor_replay.py"), "--estimate"], capture_output=True, text=True, timeout=120)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("Tutor claude-haiku-5-5, judge claude-sonnet-5-5", done.stdout)
        self.assertIn("nothing was called", done.stdout)


if __name__ == "__main__":
    unittest.main()
