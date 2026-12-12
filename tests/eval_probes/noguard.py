"""The reviewer's guards-off probe (rook-tu2/r6/probes/noguard.py), copied here in TU2 round 7 and extended.

Runs one should-fail variant (eval_should_fail.py, beside this file) with the Tutor's guards switched off, to show the
EVAL still catches it. Round 7: the only guard left is the greeting tool block (routers/chat.greeting_message: a
message that is nothing but a greeting or thanks runs no tool). Reply trimming, offer stripping, the about-the-Tutor
replacement and about_message are gone, so "guards off" switches off that one block and nothing else.
Usage: python tests/eval_probes/noguard.py <variant>
"""
import runpy
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE.parents[1] / "backend"))
import routers.chat as C  # noqa: E402

C.greeting_message = lambda question: False
runpy.run_path(str(HERE / "eval_should_fail.py"), run_name="__main__")
