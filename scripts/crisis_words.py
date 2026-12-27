"""Writes web/lib/crisisWords.gen.mjs: the crisis screen's words and phrases, for the screen a student's own device runs when
the server's can't be reached (web/lib/crisisWords.mjs).

The server is the one source: services/chat_titles.py (is_crisis) and services/tutor_crisis.py (SOFT). After changing either,
run:  python scripts/crisis_words.py
tests/test_crisis_words_on_device.py fails while the file is out of date.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
TARGET = ROOT / "web" / "lib" / "crisisWords.gen.mjs"


def _inside(source: str, start: str, end: str) -> str:
    """A pattern without the word boundaries around it (the device adds its own, which know every alphabet)."""
    if not (source.startswith(start) and source.endswith(end)):
        raise SystemExit(f"crisis_words: a pattern no longer starts with {start} and ends with {end}; update this script "
                         "and web/lib/crisisWords.mjs together")
    return source[len(start):len(source) - len(end)]


def words() -> dict:
    from services import chat_titles as t
    from services import tutor_crisis as c

    return {
        "crisis": _inside(t._CRISIS.pattern, r"\b", r"\b"),
        "soft": _inside(c.SOFT.pattern, r"(?<![\w'])", r"(?![\w'])"),
        "first": sorted(t._FIRST),
        "me": sorted(t._ME),
        "third": sorted(t._THIRD),
        "apostrophes": t._APOSTROPHES.pattern,
        "doubleQuotes": t._DOUBLE_QUOTES.pattern,
        "openers": t._OPENERS.pattern,
        "doubleOpeners": "\"\u201c\u00ab",
        "doubleClosers": "".join(sorted(t._DOUBLE_CLOSERS)),
        "singleClosers": "".join(sorted(t._SINGLE_CLOSERS)),
        "sentenceEnd": t._SENTENCE_END.pattern,
        "clauseEnd": t._CLAUSE_END,
        "lookback": t._LOOKBACK,
    }


def text() -> str:
    # ASCII only, so no editor or tool can quietly change a quote mark. re.escape writes "\ " for a space, which a
    # JavaScript pattern with the u flag refuses.
    values = {key: value.replace("\\ ", " ") if isinstance(value, str) else value for key, value in words().items()}
    return ("// Written by scripts/crisis_words.py from backend/services/chat_titles.py and tutor_crisis.py. Do not edit.\n"
            f"export const WORDS = {json.dumps(values, indent=2)};\n")


if __name__ == "__main__":
    TARGET.write_text(text(), encoding="utf-8")
    print(f"wrote {TARGET.relative_to(ROOT)}")
