"""Writes web/lib/crisisWords.gen.mjs: the crisis screen's words and phrases, for the screen a student's own device runs when
the server's can't be reached (web/lib/crisisWords.mjs).

The server is the one source: services/chat_titles.py (is_crisis) and services/tutor_crisis.py (SOFT_OWNER, the soft
phrases the server acts on when its light check can't run). After changing either,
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


# Python's \w, \s, \d and \b know every alphabet, and its $ also matches before a last new line; JavaScript's don't. The
# patterns are written out in JavaScript's terms here, so web/lib/crisisWords.mjs uses them as they are (with the u flag).
W_JS = r"\p{L}\p{N}_"
SPACE_JS = r"\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000"
LETTER_JS = r"[\p{L}\p{Nl}\p{No}]"  # Python's [^\W\d_]: a letter (str.isalnum but not a decimal digit or _)
OUTSIDE = {"w": f"[{W_JS}]", "W": f"[^{W_JS}]", "s": f"[{SPACE_JS}]", "S": f"[^{SPACE_JS}]", "d": r"\p{Nd}",
           "b": f"(?:(?<=[{W_JS}])(?![{W_JS}])|(?<![{W_JS}])(?=[{W_JS}]))"}
INSIDE = {"w": W_JS, "s": SPACE_JS, "d": r"\p{Nd}"}
ANY_I = "[i\u0131\u0130]"  # Python's ignore-case also reads the Turkish dotless and dotted i as an i


def to_js(source: str) -> str:
    """One Python pattern (re.IGNORECASE) as the same pattern for a JavaScript RegExp with the i and u flags."""
    source = source.replace(r"[^\W\d_]", "\0")
    out, i, klass = [], 0, None
    while i < len(source):
        ch = source[i]
        if ch == "\0":
            out.append(LETTER_JS)
            i += 1
            continue
        if ch == "\\":
            code = source[i + 1]
            size = {"u": 6, "x": 4}.get(code, 2)
            escape = source[i:i + size]
            table = INSIDE if klass is not None else OUTSIDE
            if code in table:
                escape = table[code]
            elif code in "WSBAZ" or code.isdigit():
                raise SystemExit(f"crisis_words: {source[i:i + 2]} has no JavaScript form here; update this script")
            (klass if klass is not None else out).append(escape)
            i += size
            continue
        if klass is not None:
            if ch == "]" and len(klass) > (2 if klass[:2] == ["[", "^"] else 1):
                body = "".join(klass)
                if "i" in body.lower():
                    body += "\u0131\u0130"
                out.append(body + "]")
                klass = None
            else:
                klass.append(ch)
        elif ch == "[":
            klass = ["["]
            if source[i + 1:i + 2] == "^":
                klass.append("^")
                i += 1
        elif ch in "iI":
            out.append(ANY_I)
        elif ch == "$":
            out.append(r"(?=\n?$)")
        else:
            out.append(ch)
        i += 1
    if klass is not None:
        raise SystemExit("crisis_words: a character class is not closed")
    return "".join(out)


def words() -> dict:
    from services import chat_titles as t
    from services import tutor_crisis as c

    return {
        "crisis": to_js(_inside(t._CRISIS.pattern, r"\b", r"\b")),
        # Jude's own soft phrases only (SOFT_OWNER). The device runs when the server's light check can't, and the server
        # then acts on these alone: a phrase from its wider tier only ever asks the check, so it changes nothing offline.
        "soft": to_js(_inside(c.SOFT_OWNER.pattern, r"(?<![\w'])(", r")(?![\w'])")),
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
