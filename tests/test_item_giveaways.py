"""Quiz items whose right choice is easy to spot (distractor_check.giveaway), stable random positions,
logistics kept out of the text questions are written from, and the built-in sample's ready-made quiz."""
import json
import os
import shutil
import subprocess
import sys
import unittest
from collections import Counter
from unittest.mock import patch

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))

from routers import guides, quiz  # noqa: E402
from services import llm  # noqa: E402
from services.distractor_check import giveaway, length_standout, stem_overlap, trim_to_core, trimmed_options  # noqa: E402
from services.text_processing import is_logistics_line, without_logistics  # noqa: E402

# One case per discipline: (question, right choice, wrong choices).
LONG_RIGHT = [
    ("What is a loop invariant?", "A condition that holds before and after every iteration of a loop. It is what lets you prove the loop is correct.",
     ["A counter", "A loop exit", "A stack frame"]),
    ("What is negligence per se?", "Breach of a duty that a statute defines, so the breach itself proves fault. The plaintiff then only has to show harm.",
     ["A contract term", "A strict liability tort", "An intentional wrong"]),
    ("What does a nurse check before giving digoxin?", "The apical pulse for a full minute. A rate under sixty means the dose is held and the prescriber called.",
     ["Blood glucose", "Skin turgor", "Urine output"]),
]
BALANCED = [
    ("What is chiaroscuro?", "Strong contrast between light and dark to model form", ["Soft blending of edges into a hazy atmosphere", "Flat areas of unmodulated color without shadow", "Thin lines that outline every figure on the panel"]),
    ("Why does Hamlet delay?", "He doubts the ghost and his own motives", ["He fears the king's guards in the hall", "He has forgotten his father's wishes", "He wants Ophelia's blessing first"]),
]


class LengthTests(unittest.TestCase):
    def test_a_clearly_longest_right_choice_is_flagged_across_disciplines(self):
        for question, answer, wrong in LONG_RIGHT:
            with self.subTest(question):
                self.assertTrue(length_standout(answer, wrong))
                self.assertEqual(giveaway(question, [*wrong, answer], 3), "length")

    def test_balanced_sets_and_short_answers_pass(self):
        for question, answer, wrong in BALANCED:
            with self.subTest(question):
                self.assertFalse(length_standout(answer, wrong))
                self.assertIsNone(giveaway(question, [answer, *wrong], 0))
        self.assertFalse(length_standout("Yes", ["No", "No"]))
        self.assertFalse(length_standout("Tokyo", ["Osaka", "Kyoto", "Nagoya"]))

    def test_margin_is_1_4_times_the_mean(self):
        wrong = ["a" * 30] * 3
        self.assertFalse(length_standout("b" * 42, wrong))  # exactly 1.4x
        self.assertTrue(length_standout("b" * 43, wrong))

    def test_trim_to_the_core_claim(self):
        answer = LONG_RIGHT[0][1]
        self.assertEqual(trim_to_core(answer), "A condition that holds before and after every iteration of a loop.")
        self.assertEqual(trim_to_core("Gain is deferred; the basis carries over. It ends when the new property is sold."), "Gain is deferred; the basis carries over.")
        self.assertIsNone(trim_to_core("Just one sentence here and more words."))
        self.assertIsNone(trim_to_core("Too short. And then a second sentence follows it."))

    def test_trimmed_options_keeps_position_and_wrong_choices(self):
        question, answer = LONG_RIGHT[0][:2]
        wrong = ["A counter that rises by one on every single pass of the loop", "A condition that is checked only once when the loop exits", "A frame that is kept on the call stack during recursion"]
        options = [wrong[0], wrong[1], answer, wrong[2]]
        cut = trimmed_options(options, 2)
        self.assertEqual(cut[2], trim_to_core(answer))
        self.assertEqual([o for i, o in enumerate(cut) if i != 2], wrong)
        # Too short a gap for a cut to fix: unchanged.
        tiny = [LONG_RIGHT[0][2][0], "Another", "A third"]
        self.assertEqual(trimmed_options([answer, *tiny], 0), [answer, *tiny])
        self.assertEqual(trimmed_options(["Plain answer", "Other one", "Third one"], 0), ["Plain answer", "Other one", "Third one"])


class OverlapTests(unittest.TestCase):
    def test_stem_words_repeated_only_in_the_right_choice(self):
        question = "Which tax treatment applies to a like-kind exchange of business property?"
        answer = "Gain on the exchange of like-kind business property is deferred"
        wrong = ["Gain on the property is taxed at once at the highest rate", "Losses are always disallowed on every such property trade", "Only personal property may be freely swapped in a trade"]
        self.assertEqual(giveaway(question, [*wrong, answer], 3), "overlap")
        self.assertTrue(stem_overlap(question, answer, wrong))

    def test_topic_term_is_not_counted(self):
        question = "What is retrieval practice?"
        answer = "Retrieval practice is recalling information from memory instead of rereading"
        wrong = ["Rereading notes until they feel familiar", "Studying right before a test", "Copying out a summary"]
        self.assertEqual(stem_overlap(question, answer, wrong), [])

    def test_wrong_choices_that_share_the_words_pass(self):
        question = "How does the Krebs cycle produce energy carriers?"
        answer = "The Krebs cycle produces energy carriers by oxidizing acetyl groups"
        wrong = ["The Krebs cycle produces energy carriers by splitting water", "The Krebs cycle produces energy carriers by fixing carbon", "The Krebs cycle produces energy carriers by copying DNA"]
        self.assertEqual(stem_overlap(question, answer, wrong), [])

    def test_short_answer_that_is_a_stem_word(self):
        self.assertEqual(stem_overlap("Which poem by Keats mentions a nightingale?", "Nightingale", ["Autumn", "Endymion", "Lamia"]), ["nigh"])


class PlacementTests(unittest.TestCase):
    def test_positions_are_uniform_across_questions(self):
        counts = Counter()
        for n in range(4000):
            options, index = quiz._choices("Right answer", ["Wrong one", "Wrong two", "Wrong three"], seed=f"Question number {n}?")
            self.assertEqual(options[index], "Right answer")
            counts[index] += 1
        expected = 1000
        chi = sum((counts[i] - expected) ** 2 / expected for i in range(4))
        self.assertLess(chi, 16.3, counts)  # 3 degrees of freedom, p = 0.001
        self.assertTrue(all(counts[i] > 850 for i in range(4)), counts)

    def test_same_question_same_order(self):
        first = quiz._choices("Right", ["A", "B", "C"], seed="What is x?")
        again = quiz._choices("Right", ["A", "B", "C"], seed="What is x?")
        self.assertEqual(first, again)


class FixTests(unittest.TestCase):
    def _questions(self):
        question, answer, wrong = LONG_RIGHT[2]  # first sentence trims to something short enough? no: forces a rewrite
        return [{"question": question, "options": [wrong[0], answer, wrong[1], wrong[2]], "correct_index": 1}]

    def test_trim_fixes_a_long_answer_without_a_model_call(self):
        question, answer, wrong = LONG_RIGHT[0]
        wrong = ["A counter that rises by one on every single pass of the loop", "A condition that is checked only once when the loop exits", "A frame that is kept on the call stack during recursion"]
        questions = [{"question": question, "options": [wrong[0], answer, wrong[1], wrong[2]], "correct_index": 1}]
        with patch.object(quiz, "_replacement_distractors") as ask:
            fixed, changed = quiz._fix_giveaways(object(), questions, [(question, answer)])
        ask.assert_not_called()
        self.assertEqual(changed, 1)
        self.assertEqual(fixed[0]["options"][1], trim_to_core(answer))
        self.assertIsNone(giveaway(question, fixed[0]["options"], fixed[0]["correct_index"]))

    def test_rewrite_when_trimming_cannot_fix_it(self):
        question = "What does a nurse check before giving digoxin?"
        answer = "The apical pulse for a full minute before every single scheduled dose"
        questions = [{"question": question, "options": ["Glucose", answer, "Turgor", "Output"], "correct_index": 1}]
        longer = ["The blood glucose reading taken at the bedside before the dose", "The skin turgor over the sternum measured before every dose", "The urine output measured over the whole last nursing shift"]
        with patch.object(quiz, "_replacement_distractors", return_value={question: longer}) as ask:
            fixed, changed = quiz._fix_giveaways(object(), questions, [(question, answer)])
        self.assertEqual(changed, 1)
        self.assertIn("longer than wrong choices should be", ask.call_args[0][1][0]["note"])
        options, index = fixed[0]["options"], fixed[0]["correct_index"]
        self.assertEqual(options[index], answer)
        self.assertEqual(sorted(o for i, o in enumerate(options) if i != index), sorted(longer))

    def test_overlap_asks_for_the_stems_wording(self):
        question = "Which tax treatment applies to a like-kind exchange of business property?"
        answer = "Gain on the exchange of like-kind business property is deferred"
        questions = [{"question": question, "options": ["Gain on the property is taxed at once at the highest rate", answer, "Losses are always disallowed on every such property trade", "Only personal property may be freely swapped in a trade"], "correct_index": 1}]
        fresh = ["Gain on the exchange of business property is taxed at once", "Loss on the exchange of like-kind business property is disallowed", "Gain on the exchange of like-kind personal items is deferred"]
        with patch.object(quiz, "_replacement_distractors", return_value={question: fresh}) as ask:
            fixed, changed = quiz._fix_giveaways(object(), questions, [(question, answer)])
        self.assertIn("same wording", ask.call_args[0][1][0]["note"])
        self.assertEqual(changed, 1)

    def test_a_failed_rewrite_keeps_the_question(self):
        question, answer, wrong = LONG_RIGHT[2]
        questions = [{"question": question, "options": [wrong[0], answer, wrong[1], wrong[2]], "correct_index": 1}]
        with patch.object(quiz, "_replacement_distractors", return_value={}):
            fixed, changed = quiz._fix_giveaways(object(), questions, [(question, answer)])
        self.assertEqual(fixed[0], questions[0])  # nothing better to offer: the question is left as it was

    def test_only_limits_the_questions_looked_at(self):
        question, answer, wrong = LONG_RIGHT[0]
        questions = [{"question": question, "options": [answer, *wrong], "correct_index": 0}]
        fixed, changed = quiz._fix_giveaways(object(), questions, [(question, answer)], only={"another question"})
        self.assertEqual((changed, fixed), (0, questions))


ASSIGNMENT = """Assignment 2: Case analysis
Due Friday, March 3 at 11:59 PM
Submit through Canvas as a PDF
This assignment is worth 20% of your final grade.
Late work loses 10% per day.
Papers must be double-spaced in 12 pt font, 5-7 pages long.
Your analysis must identify the central conflict and weigh two competing interpretations of the evidence.
Rubric: thesis clarity (20 points), use of evidence (30 points), counter-argument (20 points).
Explain how the chosen framework changes the conclusion a reader would reach."""


class LogisticsTests(unittest.TestCase):
    def test_logistics_lines_are_recognised(self):
        for line in ASSIGNMENT.split("\n")[1:6]:
            with self.subTest(line):
                self.assertTrue(is_logistics_line(line))
        for line in ["Upload your file to Blackboard by Monday", "Total: 100 points", "Assignment due 3/15", "No late submissions are accepted"]:
            with self.subTest(line):
                self.assertTrue(is_logistics_line(line))

    def test_graded_content_and_teaching_lines_stay(self):
        keep = [
            "Thesis clarity (20 points)",
            "Rubric: thesis clarity (20 points), use of evidence (30 points), counter-argument (20 points).",
            "The due date is estimated from the last menstrual period using Naegele's rule",   # nursing
            "Rent is due on the first of the month under most leases",                           # business law
            "Hamlet delays revenge until the fifth act",                                         # literature
            "Submit a pull request to propose a change to the repository",                       # computer science
            "The painter's late work abandons the smooth finish of his early portraits",         # art history
            "Explain how the chosen framework changes the conclusion a reader would reach.",
        ]
        for line in keep:
            with self.subTest(line):
                self.assertFalse(is_logistics_line(line))

    def test_without_logistics_for_an_assignment_pdf(self):
        text = without_logistics(ASSIGNMENT, floor=0)
        for gone in ("Due Friday", "Submit through Canvas", "worth 20%", "Late work", "double-spaced"):
            self.assertNotIn(gone, text)
        for kept in ("central conflict", "thesis clarity (20 points)", "Explain how the chosen framework"):
            self.assertIn(kept, text)

    def test_a_page_of_only_logistics_is_kept_whole_by_default(self):
        page = "Due Friday, March 3 at 11:59 PM\nSubmit through Canvas as a PDF"
        self.assertEqual(without_logistics(page), page)

    def test_guide_questions_are_written_from_the_filtered_text(self):
        prompts = []

        class Reply:
            class choices:  # noqa: N801
                message = type("M", (), {"content": "Q1: What must the analysis identify?\nA1: The central conflict."})
            choices = [type("C", (), {"message": type("M", (), {"content": "Q1: What must the analysis identify?\nA1: The central conflict."})})()]

        def fake_chat(client, task, **kwargs):
            prompts.append(kwargs["messages"][-1]["content"])
            return Reply()

        with patch.object(llm, "get_openai_client", return_value=object()), patch.object(llm, "chat", fake_chat):
            llm.generate_study_guide([ASSIGNMENT])
        self.assertEqual(len(prompts), 1)
        self.assertNotIn("Due Friday", prompts[0])
        self.assertNotIn("Late work loses", prompts[0])
        self.assertIn("central conflict", prompts[0])


def _sample_quiz():
    if not shutil.which("node"):
        return None
    script = ("import('" + os.path.join(ROOT, "web", "lib", "sampleGuide.js") + "').then(m => console.log(JSON.stringify({quiz: m.SAMPLE_QUIZ, guide: m.SAMPLE_GUIDE.study_guide})))")
    done = subprocess.run(["node", "--input-type=commonjs", "-e", script], capture_output=True, text=True, cwd=ROOT)
    return json.loads(done.stdout) if done.returncode == 0 and done.stdout.strip() else None


class SampleQuizTests(unittest.TestCase):
    def test_the_samples_ready_made_questions_have_no_giveaways(self):
        data = _sample_quiz()
        if data is None:
            self.skipTest("node can't load web/lib/sampleGuide.js here")
        quiz_items, pairs = data["quiz"], quiz._parse_qa_pairs(data["guide"])
        self.assertEqual(len(quiz_items), len(pairs))
        positions = set()
        for item, pair in zip(quiz_items, pairs):
            with self.subTest(item["question"]):
                self.assertEqual(item["question"], pair["question"])
                self.assertEqual(item["options"][item["correct_index"]].rstrip("."), pair["answer"].rstrip("."))
                self.assertEqual(len(set(item["options"])), len(item["options"]))
                self.assertIsNone(giveaway(item["question"], item["options"], item["correct_index"]))
                positions.add(item["correct_index"])
        self.assertEqual(positions, {0, 1, 2, 3}, "the right answer is not always in the same place")

    def test_only_well_formed_sample_questions_are_kept(self):
        good = {"question": "Q?", "options": ["a", "b", "c"], "correct_index": 2}
        self.assertEqual(guides.sample_quiz([good])[0]["correct_index"], 2)
        for bad in [{"question": "Q?", "options": ["a"], "correct_index": 0}, {"question": "Q?", "options": ["a", "b"], "correct_index": 2},
                    {"question": "Q?", "options": ["a", 5], "correct_index": 0}, {"options": ["a", "b"], "correct_index": 0}, "text", None, {"question": "Q?", "options": ["a", "b"], "correct_index": True}]:
            self.assertEqual(guides.sample_quiz([bad]), [], bad)
        self.assertEqual(guides.sample_quiz("nope"), [])


if __name__ == "__main__":
    unittest.main()
