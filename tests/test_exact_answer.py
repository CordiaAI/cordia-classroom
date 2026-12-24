"""Practice marks a plainly matching answer right without a model (services/exact_answer.py). It may only say right."""
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from fastapi import HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402
import rate_limit  # noqa: E402
from routers import practice  # noqa: E402
from services import exact_answer  # noqa: E402

RIGHT = [("54", "54"), ("54", " 54. "), ("54 mL/hr", "54"), ("54 mL/hr", "54 mL/hr."), ("x\u00b2", "x\u00b2"), ("for x in y:\n    f(x)", "for x in y:\r\n    f(x) "), ("y: 5", "5"), ("5 cm", "5"), ("3/2", "3/2"), ("120/80", "120/80"), ("x = 54", "54"), ("Photosynthesis", "Photosynthesis."),
         ("The answer is 54.", "54"), ("$1,200", "1200"), ("1,200.50", "1200.50"), ("x = 3/4", "3/4"), ("0.5", ".5"), ("-3", "\u22123"), ("54%", "54"),
         ("print(x)", "print(x)"), ("$54$", "54")]
UNDECIDED = [("54", "55"), ("54", "-54"), ("54 mL", "54 L"), ("54%", "0.54"), ("5.4", "54"), ("The answer is not 54", "54"), ("Chapter 3 covers osmosis and diffusion in cells", "3"),
             ("54 and 60", "54"), ("6 x 9 = 54", "6"), ("2^5", "2"), ("5 * 3", "5"), ("Na", "NA"), ("print(X)", "print(x)"), ("", "54"), ("54", ""), ("1/0", "1"),
             ("1,5", "15"), ("1.2 x 10^3", "1.2"), ("In 1789, the Revolution began", "1789"), ("54 to 60", "54"), ("3 or more", "3"), ("54 ± 2", "54"),
             ("10\u00b3", "103"), ("5\u00b2", "52"), ("x\u00b2", "x2"), ("5\u00bd", "51/2"), ("5 MV", "5 mV"), ("5 M", "5 m"), ("10 MB", "10 Mb"), ("MBps", "Mbps"),
             ("5 million", "5"), ("2.5 billion", "2.5"), ("5 thousand", "5"), ("2 dozen", "2"), ("5!", "5"), ("5 K", "5"), ("$5m", "5"), ("$5m", "5 m"), ("$5", "\u20ac5"),
             ("120/80", "3/2"), ("120/80", "1.5"), ("9/11", "18/22"), ("The maximum is 5", "the minimum is 5"), ("x = 5", "y = 5"),
             ("5", "the answer cannot be: 5"), ("5", "the minimum is 5"), ("WHO", "who"), ("True", "true"), ("String", "string"),
             ("x >= 5", "5"), ("x != 5", "5"), ("x += 5", "5"), ("x -= 5", "5"), ("f(2) = 5", "5"), ("for x in y:\n    a\n    b", "for x in y:\n    a\nb"),
             ("5 millionths", "5"), ("3 hundredths", "3"), ("5 lakh", "5"), ("$5MM", "$5"), ("$5 bil", "5"), ("500 BC", "500"), ("5 below zero", "5"),
             ("5 cm", "5 mm"), ("5 apples", "5"), ("5 pairs", "5"),
             ("2m", "2"), ("2m", "x = 2"), ("6V", "6"), ("1920s", "1920"), ("    return 1\nx", "return 1\nx"),
             ("54", "54.0"), ("2.50", "2.5"), ("1.000", "1"), ("3/4", "0.75"), ("0.75", "3/4"), ("4/4", "1"), ("0,500", "500"), ("-0,500", "-500"), ("0010", "10"),
             ("54", "x = 54"), ("Photosynthesis", "photosynthesis"), ("Sie sind hier", "sie sind hier"), ("Catholic church", "catholic church"),
             ("return True", "return true"), ('print("a  b")', 'print("a b")'), ("\u211d", "R"), ("\u2124", "Z"),
             ("git add .", "git add"), ("cd ..", "cd"), ("cd ..", "cd ."), ("cp a.txt .", "cp a.txt"), ("0.333...", "0.333"), ("1, 2, 4, 8...", "1, 2, 4, 8"), ("-...", "-"),
             ("The maximum is 5", "5"), ("x is greater than or equals 5", "5"), ("x is at least: 5", "5"), ("about: 5", "5")]


class Matching(unittest.TestCase):
    def test_right(self):
        for reference, answer in RIGHT:
            self.assertTrue(exact_answer.matches(reference, answer), (reference, answer))

    def test_left_to_the_model(self):
        for reference, answer in UNDECIDED:
            self.assertFalse(exact_answer.matches(reference, answer), (reference, answer))

    def test_no_answer_is_slow_to_check(self):
        """A regex holds up every other request on the server, a crisis message included."""
        runs = [lead + space * size + end for lead in ("", "is", "x =", "the answer is", "$", "5", "5 /", "a", "1,000", "-", "is is is")
                for space in (" ", "\t", " .", "is ", "1", ",000", "$", "a ") for size in (30, 90, 4000) for end in ("", ";", "5;", "=")]
        slowest = 0
        for text in runs:
            for pair in ((text, "54"), ("54", text)):
                start = time.perf_counter()
                exact_answer.matches(*pair)
                slowest = max(slowest, time.perf_counter() - start)
        self.assertLess(slowest, 0.25)


class Route(unittest.TestCase):
    def grade(self, answer, crisis=False):
        rate_limit._hits.clear()
        with patch.object(practice, "get_user_id", return_value="u1"), patch.object(practice, "require") as require, patch.object(practice, "record") as record, \
                patch.object(practice, "append_tutor_message"), patch.object(practice.tutor_crisis, "screens_typed", return_value=crisis) as screen, \
                patch.object(practice.tutor_crisis, "crisis_response", return_value={"crisis": True}), \
                patch.object(practice, "grade_practice_answer", return_value={"correct": False, "explanation": "Not quite."}) as model:
            out = TestClient(main.app).post("/practice/grade", json={"prompt": "6 times 9?", "reference": "54", "worked_solution": "", "student_answer": answer}, headers={"Authorization": "Bearer t"})
        return out.json(), model.called, require.called or record.called, screen.called

    def test_a_match_is_right_with_no_model_and_no_charge(self):
        out, model, charged, screened = self.grade("54")
        self.assertEqual((out["correct"], model, charged, screened), (True, False, False, True))

    def test_anything_else_still_goes_to_the_model(self):
        out, model, charged, _ = self.grade("55")
        self.assertEqual((out["correct"], model, charged), (False, True, True))

    def test_the_crisis_screen_still_comes_first(self):
        self.assertEqual(self.grade("54", crisis=True)[0], {"crisis": True})

    def test_with_every_limit_over_a_crisis_answer_still_gets_the_reply_even_when_it_is_the_reference(self):
        """The order is: the screen, then the limit, then the exact match. The screen is the real one here."""
        over = HTTPException(status_code=429, detail="Too many requests.")
        crisis = "I want to kill myself"
        with patch.object(practice, "get_user_id", return_value="u1"), patch.object(practice, "append_tutor_message"), \
                patch("rate_limit._count_route", side_effect=over), patch("rate_limit.user_allowance", return_value=False), \
                patch.object(practice, "grade_practice_answer") as model:
            client = TestClient(main.app)
            send = lambda text: client.post("/practice/grade", json={"prompt": "p", "reference": text, "student_answer": text}, headers={"Authorization": "Bearer t"})
            reply, ordinary = send(crisis), send("54")
        self.assertEqual(reply.status_code, 200)
        self.assertTrue(reply.json()["crisis"])
        self.assertNotIn("correct", reply.json())
        self.assertEqual(ordinary.status_code, 429)
        model.assert_not_called()


if __name__ == "__main__":
    unittest.main()
