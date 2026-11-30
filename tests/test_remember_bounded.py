"""Help me remember must do bounded work on a hostile saved answer (security review of main).

A guide author can save a question whose correct answer is hundreds of thousands of characters.
/quiz/{guide_id}/remember reads it through retain.mentions_answer (parenthesis patterns, edit
distance) and memory_hook. Each case runs the real route in a child process with a hard timeout,
so quadratic code fails this test instead of freezing the suite.
"""

import json
import os
import random
import re
import subprocess
import sys
import textwrap
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKEND = os.path.join(ROOT, "backend")
LIMIT_S = 0.5
HARD_TIMEOUT_S = float(os.environ.get("REMEMBER_TIMEOUT", "240"))
N = 200_000

NAMED = "Otis Allan Glazebrook"
# label -> (answer expression, whether the model's hook states the answer). A hook that states the
# (clamped) answer is returned; one that does not is dropped with a 502, exactly as for a normal answer.
ANSWERS = {
    "normal answer, stated": (f'"{NAMED}"', True),
    "normal answer, not stated": (f'"{NAMED}"', False),
    "200k alphabetic characters": (f'"a" * {N}', False),
    "200k open parentheses": ('"(" * ' + str(N), False),
    "200k nested parentheses": (f'"(" * {N // 2} + ")" * {N // 2}', False),
    "200k open parentheses after a name": (f'"{NAMED} " + "(" * {N}', True),
    "200k closing parentheses after a name": (f'"{NAMED} (OAG) " + ")" * {N}', True),
    "200k spaces": (f'"{NAMED}" + " " * {N} + "y"', True),
    "200k spaced 'or' words": (f'"{NAMED} " + "or " * {N // 3}', True),
    "200k slashes and semicolons": (f'"{NAMED} " + "/;" * {N // 2}', True),
}

CHILD = """\
import json, os, sys, time
os.environ.setdefault("RETAIN_SIGNING_KEY", "test-only-key")
sys.path.insert(0, {backend!r})
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from routers import quiz
from services import llm

class Rows:
    def __init__(self, rows):
        self.rows = rows
    def __getattr__(self, _name):
        return lambda *args, **kwargs: self
    def execute(self):
        return SimpleNamespace(data=self.rows)

def route(answer, hook):
    question = {{"question": "Who founded ATO?", "options": [answer, "x", "y", "z"], "correct_index": 0}}
    tables = {{"study_guides": Rows([{{"quiz_questions": [question]}}])}}
    db = MagicMock()
    db.table.side_effect = lambda name: tables.get(name, Rows([]))
    reply = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps({{"hook": hook}})))])
    with patch.multiple(quiz, get_user_id=MagicMock(return_value="u1"), get_supabase=MagicMock(return_value=db),
                        require=MagicMock(), record=MagicMock()), \\
         patch.object(llm, "get_openai_client", return_value=None), patch.object(llm, "chat", return_value=reply):
        try:
            return quiz.help_me_remember("00000000-0000-0000-0000-000000000001", quiz.RememberRequest(concept=0), "Bearer t")
        except Exception as error:
            return {{"error": getattr(error, "status_code", type(error).__name__)}}

for label, expression, stated in {cases!r}:
    answer = eval(expression)
    hook = {named!r} + " glazes a brook." if stated else "When you see ATO, think of a brook."
    start = time.perf_counter()
    result = route(answer, hook)
    print(json.dumps({{"label": label, "seconds": time.perf_counter() - start, "result": result}}), flush=True)
"""


def run_cases() -> dict:
    """One child process (importing the backend takes a while), one JSON line per case as it finishes.
    A case with no line when the hard timeout hits is one that never finished."""
    cases = [(label, expression, stated) for label, (expression, stated) in ANSWERS.items()]
    code = CHILD.format(backend=BACKEND, cases=cases, named=NAMED)
    try:
        done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True,
                              timeout=HARD_TIMEOUT_S, cwd=ROOT)
        stdout, stderr, code_ = done.stdout, done.stderr, done.returncode
    except subprocess.TimeoutExpired as error:
        stdout, stderr, code_ = (error.stdout or b"").decode() if isinstance(error.stdout, bytes) else (error.stdout or ""), "", 0
    if code_ != 0:
        raise AssertionError(stderr[-2000:])
    lines = [json.loads(line) for line in stdout.splitlines() if line.startswith("{")]
    return {line["label"]: line for line in lines}


class RememberIsBoundedTests(unittest.TestCase):
    def test_a_huge_saved_answer_is_checked_in_well_under_half_a_second_with_the_normal_result_shape(self):
        outcomes = run_cases()
        for label, (_, stated) in ANSWERS.items():
            with self.subTest(answer=label):
                self.assertIn(label, outcomes, f"{label}: never finished (over the {HARD_TIMEOUT_S:g} s hard limit)")
                out = outcomes[label]
                self.assertLess(out["seconds"], LIMIT_S, f"{label}: {out['seconds']:.2f} s")
                if stated:
                    self.assertEqual(set(out["result"]), {"hook"}, f"{label}: {out['result']}")
                else:
                    self.assertEqual(out["result"], {"error": 502}, f"{label}: {out['result']}")


class BoundedWorkKeepsTheAnswersTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, BACKEND)
        os.environ.setdefault("RETAIN_SIGNING_KEY", "test-only-key")
        from services import retain, llm
        cls.retain, cls.llm = retain, llm

    def test_the_one_pass_parenthesis_split_matches_the_patterns_it_replaced(self):
        rng = random.Random(7)
        for _ in range(3000):
            text = "".join(rng.choice("ab ()(") for _ in range(rng.randint(0, 24)))
            kept, notes = self.retain._parenthesized(text)
            self.assertEqual(kept, re.sub(r"\([^)]*\)", "", text), text)
            self.assertEqual(notes, re.findall(r"\(([^)]*)\)", text), text)

    def test_written_alternatives_are_still_accepted(self):
        self.assertTrue(self.retain.fill_matches("TCA", "Tricarboxylic acid cycle (TCA)"))
        self.assertTrue(self.retain.fill_matches("Tricarboxylic acid cycle", "Tricarboxylic acid cycle (TCA)"))
        self.assertTrue(self.retain.fill_matches("Krebs", "Citric acid cycle or Krebs"))
        self.assertTrue(self.retain.mentions_answer("Picture Otis Allan Glazebrook glazing a brook.", "Otis Allan Glazebrook (OAG)"))
        self.assertFalse(self.retain.mentions_answer("Picture someone glazing a brook.", "Otis Allan Glazebrook"))

    def test_words_of_very_different_length_are_never_close_and_typos_still_are(self):
        self.assertFalse(self.retain._same_word("a" * 5000, "a" * 20))
        self.assertTrue(self.retain._same_word("glazebrook", "glazebrok"))
        self.assertTrue(self.retain._same_word("mitosis", "mitoses"))
        self.assertTrue(self.retain.fill_matches("Glazebrok", "Glazebrook"))
        self.assertFalse(self.retain.fill_matches("g" * 5000, "Glazebrook"))

    def test_the_model_is_shown_and_the_hook_is_checked_against_the_same_thousand_characters(self):
        from types import SimpleNamespace
        from unittest.mock import MagicMock, patch
        answer = "Otis Allan Glazebrook " + "x" * 5000
        chat = MagicMock(return_value=SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(
            content=json.dumps({"hook": "Otis Allan Glazebrook glazes a brook."})))]))
        with patch.object(self.llm, "get_openai_client", return_value=None), patch.object(self.llm, "chat", chat):
            self.llm.memory_hook("Who founded ATO?", answer)
        shown = chat.call_args.kwargs["messages"][1]["content"].split("ANSWER:\n")[1].split("\n\nINTERESTS")[0]
        self.assertEqual(len(shown), self.retain.ANSWER_MAX_CHARS)


if __name__ == "__main__":
    unittest.main()
