"""Answers that need no model to mark: the reference typed back, or the same number.

Only ever says "right". Anything else (another unit, a longer answer, a different number) is left to the model."""
import re
import unicodedata
from fractions import Fraction
from typing import Optional

_NUMBER = r"[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?"
# "54", "$1,200", "x = 54 mL/hr", "The answer is 3/4 cup.": at most a lead-in that ends in = : or "is", one number,
# and a short unit. A sentence that only mentions a number doesn't fit.
_VALUE = re.compile(
    rf"(?:(?P<lead>[^=:\d]{{0,60}}?)(?:=|:|\b(?:is|are|equals)\b))?\s*(?P<money>[$€£¥])?\s*(?P<top>{_NUMBER})(?:\s*/\s*(?P<bottom>\d+))?"
    r"\s*(?P<unit>[^\d\s,;=][^\d,;=]{0,24})?", re.IGNORECASE)
# "3 or more", "54 ± 2", "2^x": the number is not the whole answer.
_NOT_A_UNIT = re.compile(r"[*^×÷+±≤≥<>-]|\b(?:or|and|to|more|less|than|at|if|not|but|because)\b", re.IGNORECASE)
_NEGATED = re.compile(r"\b(?:not|never|isn't|aren't)\b", re.IGNORECASE)


def _plain(text: str) -> str:
    text = unicodedata.normalize("NFKC", str(text or "")).replace("\u2212", "-").replace("\u2019", "'")
    text = re.sub(r"\s+", " ", text).strip()
    return re.sub(r"^\$(.+)\$$", r"\1", text).strip().rstrip(".").strip()


def _value(text: str) -> Optional[tuple]:
    """(number, unit) when the whole text is one value, else None."""
    match = _VALUE.fullmatch(text)
    if not match or not re.search(r"\d", match["top"]) or _NEGATED.search(match["lead"] or ""):
        return None
    unit = (match["unit"] or "").strip().casefold()
    if len(unit.split()) > 3 or _NOT_A_UNIT.search(unit):
        return None
    if match["bottom"] and int(match["bottom"]) == 0:
        return None
    return Fraction(match["top"].replace(",", "")) / int(match["bottom"] or 1), f"{match['money'] or ''}{unit}"


def matches(reference: str, answer: str) -> bool:
    """True when the student's answer is plainly the reference: the same text, or the same number. A unit the student
    left out is fine; a different one is not decided here."""
    expected, given = _plain(reference), _plain(answer)
    if not expected or not given:
        return False
    if expected == given:
        return True
    want, got = _value(expected), _value(given)
    if want and got:
        return want[0] == got[0] and (not got[1] or got[1] == want[1])
    # Words that differ only in capitals. Not where a capital carries meaning: code, formulas, single letters.
    return expected.casefold() == given.casefold() and bool(re.fullmatch(r"[^\W\d_]{3,}(?:[ '-][^\W\d_]{2,})*", expected))
