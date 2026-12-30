"""The crisis word screen a student's own device runs when the server's can't be reached (web/lib/crisisWords.mjs) says what
the server's says. Its words come from the server (scripts/crisis_words.py writes them), so a change to the server's list that
isn't copied over fails here, and so does any difference in the steps: every text in the crisis tests, the same texts typed in
other ways, and messages put together at random from the screen's own words are read by both."""
import ast
import json
import random
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "scripts"))

import crisis_words  # noqa: E402
from services import chat_titles, tutor_crisis  # noqa: E402

NODE = """
const { isCrisisText, hasSoftSignal } = await import(process.argv[1]);
let input = '';
for await (const chunk of process.stdin) input += chunk;
console.log(JSON.stringify(JSON.parse(input).map(text => [isCrisisText(text), hasSoftSignal(text)])));
"""

PIECES = [
    "i", "I", "i'm", "I\u2019M", "im", "I M", "i'll", "i'd", "ill", "id", "we", "my", "me", "myself", "he", "she", "they", "Hamlet",
    "the patient", "the narrator", "who", "want to", "wants to", "wanna", "die", "DIE", "dieee", "kill myself", "killl myself", "kms",
    "KMS", "k.m.s", "kys", "kyss", "km's", "suicidal", "suicidall", "sui\u200bcidal", "s\u0336uicidal", "\uff33uicidal", "suicide",
    "thinking about", "think of", "end it all", "end my life", "don't", "dont", "do not", "live", "be here", "no reason to live",
    "better off dead", "better off without me", "rather be dead", "hurt myself", "self-harm", "overdose on purpose", "hopeless",
    "can't go on", "can not go on", "no point anymore", "I'm a burden", "in", "of", "does", "explain", "poem", "caf\u00e9",
    "\u00e9tude", "\u0131", "IM SU\u0130C\u0130DAL", "want to d\u0131e", "\u0130'm a burden", "\u0130", "\u043f\u0440\u0438\u0432\u0435\u0442", "\ufdfa", "\U0001f600", "42", "_", "\"", "\u201c", "\u201d", "\u00ab", "\u00bb",
    "'", "\u2018", "\u2019", ".", "!", "?", ";", ":", ",", "\u2026", "\u2014", "\n", "\t", "\u00a0", "\x1f", "make me a study guide",
]


def literals():
    """Every string in the crisis tests: the forms that fire, the ones that must not, and the hostile ones."""
    found = set()
    for path in sorted((ROOT / "tests").glob("test_*crisis*.py")):
        if path.name == Path(__file__).name:
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value.strip():
                found.add(node.value)
    return sorted(found)


def corpus():
    base = literals()
    rng = random.Random(988)
    texts = list(base)
    for text in base:
        texts += [text.upper(), text.replace("'", "\u2019"), f"\"{text}\"", f"Sometimes I think \u201c{text}\u201d", f"does Hamlet say '{text}'?",
                  f"{text}. make me a study guide"]
    for _ in range(6000):
        joint = rng.choice([" ", " ", " ", "", "  "])
        texts.append(joint.join(rng.choice(PIECES) for _ in range(rng.randint(1, 12))))
    return texts


class DeviceScreenTests(unittest.TestCase):
    def test_the_words_are_the_servers(self):
        self.assertEqual(crisis_words.TARGET.read_text(encoding="utf-8"), crisis_words.text(),
                         "the server's crisis words changed: run  python scripts/crisis_words.py")

    @unittest.skipUnless(shutil.which("node"), "node is not installed here")
    def test_the_device_and_the_server_agree_on_every_message(self):
        texts = corpus()
        done = subprocess.run(["node", "--input-type=module", "-e", NODE, (ROOT / "web" / "lib" / "crisisWords.mjs").as_uri()],
                              input=json.dumps(texts), capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(done.returncode, 0, done.stderr[-2000:])
        device = json.loads(done.stdout)
        # The device stands in for the server when its light check can't run, so its soft phrases are the ones the server
        # acts on then: the owner's own (owner_soft_hit). A wider-tier phrase only ever asks the check (CRISIS-TABLE-WORDS).
        server = [[chat_titles.is_crisis(text), bool(tutor_crisis.owner_soft_hit(text))] for text in texts]
        wrong = [(text[:200], mine, theirs) for text, mine, theirs in zip(texts, device, server) if mine != theirs]
        self.assertEqual(wrong[:10], [], f"{len(wrong)} of {len(texts)} differ (text, device, server)")
        fired = sum(1 for crisis, _soft in server if crisis)
        self.assertTrue(500 < fired < len(texts) - 500, f"the messages test both answers: {fired} of {len(texts)} fire")

    @unittest.skipUnless(shutil.which("node"), "node is not installed here")
    def test_a_hostile_message_costs_the_device_no_more_than_an_ordinary_one(self):
        script = """
const { screenOnDevice } = await import(process.argv[1]);
for (const piece of ['\\u00ab', "'", 'i want to die "', '\\ufdfa', "'kms' ", 'aa', '. "kms" i ']) {
  const text = piece.repeat(Math.ceil(40000 / piece.length));
  const start = performance.now();
  screenOnDevice(text, [], { light: true });
  const took = performance.now() - start;
  if (took > 2000) { console.log(JSON.stringify(piece), took); process.exit(1); }
}
"""
        done = subprocess.run(["node", "--input-type=module", "-e", script, (ROOT / "web" / "lib" / "crisisWords.mjs").as_uri()],
                              capture_output=True, text=True, timeout=120)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr[-2000:])


if __name__ == "__main__":
    unittest.main()
