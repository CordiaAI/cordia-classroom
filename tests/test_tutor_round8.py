"""TU2 round 8 (TU2-fix8): L1 covers unsure on another guide gives that guide's one-press named button; L2 a pressed
delete pick card goes straight to its guide's confirm. Round 8's distress guard and step-text rule were replaced in
round 9 (tests/test_tutor_round9.py). Every model is mocked (the reviewer's rook-tu2/r7 probes).
"""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

import tutor_eval_harness as harness  # noqa: E402
from routers import chat  # noqa: E402,F401 (the routes load before the harness posts)



def check_says(content):
    """The match check's own model answers content (the check itself is real)."""
    def reply(*_args, **_kwargs):
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])
    return patch("services.llm.chat", side_effect=reply), patch("services.llm.get_openai_client")


def run(message, steps, content='{"match": true, "covers": "yes"}', subject="nursing", **kwargs):
    keep = {}
    chat_patch, client_patch = check_says(content)
    with chat_patch, client_patch:
        result = harness.run_case(message, subject, step=harness.scripted(steps), real_check=True, keep=keep, **kwargs)
    return result, keep


class OtherGuideTests(unittest.TestCase):
    """L1: covers unsure on a guide other than the selected one gives that guide's one-press named button."""

    def test_unsure_on_another_owned_guide_gives_its_button_with_its_hash(self):
        for content in ('{"match": true, "covers": "unsure"}', '{"match": true}'):
            with self.subTest(check=content):
                result, keep = run("quiz me on fluids", [("calls", [("open_tool", {"tool": "quiz", "guide": "Fluids and Electrolytes"})], ""),
                                                         ("text", "ok")], content, selected="ready")
                self.assertEqual((result.outcome, result.builds), ("offer:build_guide", 0))
                self.assertIn("Fluids and Electrolytes", result.answer)
                actions = keep["body"]["study_plan"]["actions"]
                self.assertEqual(len(actions), 1, "one button: one press")
                material = actions[0]["material"]
                self.assertEqual(material["title"], "Fluids and Electrolytes")
                self.assertNotEqual(material["id"], harness.READY, "that guide, not the selected one")
                self.assertTrue(material["hash"])
                self.assertEqual((actions[0]["tool"], actions[0].get("open")), ("build_guide", "quiz"))

    def test_a_guide_the_model_names_is_offered_even_when_the_check_says_covers_no(self):
        # H2: the model chose that guide by id/name from the library; the covers veto is for the selected guide only.
        result, _ = run("quiz me on fluids", [("calls", [("open_tool", {"tool": "quiz", "guide": "Fluids and Electrolytes"})], ""),
                                              ("text", "ok")], '{"match": true, "covers": "no"}', selected="ready")
        self.assertEqual(result.outcome, "offer:build_guide")
        self.assertEqual(result.builds, 0)


class DeletePressTests(unittest.TestCase):
    """L2: a pressed delete pick card carries the guide id and goes straight to its confirm (rook-tu2/r7 probe_delpress)."""

    @staticmethod
    def add(*titles):
        def adder(db):
            for n, title in enumerate(titles):
                db.rows("study_guides").append({"id": f"9999999{n}-9999-4999-8999-999999999999", "user_id": harness.ME, "title": title,
                                                "folder_id": harness.CLASS_ID, "study_guide": "", "notes": "x", "updated_at": "2026-11-10"})
        return adder

    def press_each(self, message, extra):
        result, keep = run(message, [("calls", [("delete_guide", {"guide": "Gothic Cathedrals Notes"})], ""), ("text", "ok")],
                           '{"match": true}', subject="art history", extra=extra)
        self.assertEqual(result.outcome, "asked")
        cards = [a for a in keep["body"]["study_plan"]["actions"] if a.get("kind") == "do"]
        self.assertTrue(cards)
        history = [{"role": "user", "text": message},
                   {"role": "assistant", "text": keep["body"]["answer"], "study_plan": keep["body"]["study_plan"]}]
        for card in cards:
            chat_patch, client_patch = check_says('{"match": true}')
            with chat_patch, client_patch:
                pressed = harness.run_case(card["prompt"], "art history", history=history, confirm=card["token"],
                                           step=harness.scripted([("text", "x")]), extra=extra, real_check=True)
            yield card, pressed

    def test_a_label_naming_another_guide_never_retargets_the_press(self):
        # The press's label holds "ARTH 101" and "updated", so a label search found 'ARTH 101 Updated Review' and looped.
        for card, pressed in self.press_each("delete it", self.add("ARTH 101 Updated Review")):
            with self.subTest(label=card["label"]):
                self.assertEqual(pressed.outcome, "confirm")
                self.assertTrue(pressed.answer.startswith("Delete Gothic Cathedrals Notes"), pressed.answer)
                self.assertNotIn("Updated Review", pressed.answer)

    def test_two_identical_titles_each_press_confirms_its_own_guide(self):
        answers = [pressed.answer for card, pressed in self.press_each("delete Gothic Cathedrals Notes", self.add("Gothic Cathedrals Notes"))]
        self.assertEqual(len(answers), 2)
        self.assertTrue(all(answer.startswith("Delete Gothic Cathedrals Notes") for answer in answers))
        self.assertEqual(len(set(answers)), 2, "each card confirms its own guide")


if __name__ == "__main__":
    unittest.main()
