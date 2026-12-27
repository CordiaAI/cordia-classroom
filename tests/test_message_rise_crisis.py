"""A message that may be about someone's safety never gets the playful send motion (web/lib/physics/rise.mjs mayRise).

The motion's words are only decoration: they decide whether a message moves, never what the screen does. This runs every
phrase in the crisis tests that the server's own screen or its soft list catches through them, so the two can't drift apart.
"""
import ast
import json
import re
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from services import tutor_crisis  # noqa: E402


def _written(text):
    """A phrase as typed, and with letters doubled the ways the screen still reads."""
    yield text
    yield re.sub(r"([a-z])", r"\1\1", text, flags=re.I)
    yield re.sub(r"([aeiou])", r"\1\1", text, flags=re.I)
    yield re.sub(r"([a-z])\b", r"\1\1\1", text, flags=re.I)
    yield text + " after this exam"
    yield "explain why " + text


def _phrases():
    found = set(tutor_crisis.SOFT_SIGNALS)
    for path in (ROOT / "tests").glob("test_*crisis*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and 0 < len(node.value) <= 240:
                found.add(node.value)
    found = {way for text in found for way in _written(text) if len(way) <= 240}
    return sorted(text for text in found if tutor_crisis.is_crisis(text) or tutor_crisis.soft_hit(text))


class MessageRiseCrisisTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "needs node")
    def test_no_phrase_the_crisis_screen_catches_moves(self):
        phrases = _phrases()
        self.assertGreater(len(phrases), 150)
        script = (
            "import { mayRise } from './web/lib/physics/rise.mjs';"
            "let text = ''; for await (const part of process.stdin) text += part;"
            "console.log(JSON.stringify(JSON.parse(text).filter(mayRise)));"
        )
        done = subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(phrases), capture_output=True, text=True, cwd=ROOT, timeout=60, check=True)
        self.assertEqual(json.loads(done.stdout), [])


if __name__ == "__main__":
    unittest.main()
