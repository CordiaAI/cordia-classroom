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
# "5 million", "5 dozen", "5!", "5 K": without its unit the number is another number.
_SCALE = re.compile(r"\b(?i:hundred|thousand|[a-z]*illion|dozen)s?\b|^(?:k|K|M|B|T|bn|mn)\b|[^\w%°/ .()]")
_NEGATED = re.compile(r"\b(?:not|never|no|cannot|except|\w+n't)\b", re.IGNORECASE)
_SAYS_NOTHING = {"", "answer", "the answer", "final answer", "the final answer", "it"}
_RAISED = ("<super>", "<sub>", "<fraction>", "<circle>")  # 10\u00b3 is not 103, and 5\u00bd is not 51/2
_WORD = r"[^\W\d_]"


def _plain(text: str) -> str:
    text = unicodedata.normalize("NFKC", str(text or "")).replace("\u2212", "-").replace("\u2019", "'")
    text = re.sub(r"\s+", " ", text).strip()
    return re.sub(r"^\$(.+)\$$", r"\1", text).strip().rstrip(".").strip()


def _raised(text: str) -> bool:
    return any(unicodedata.decomposition(char).startswith(_RAISED) for char in str(text or ""))


def _value(text: str) -> Optional[tuple]:
    """(lead-in, currency, number, the number below a slash, unit) when the whole text is one value, else None."""
    match = _VALUE.fullmatch(text)
    if not match or not re.search(r"\d", match["top"]) or _NEGATED.search(match["lead"] or ""):
        return None
    unit = (match["unit"] or "").strip()
    if len(unit.split()) > 3 or _NOT_A_UNIT.search(unit):
        return None
    if match["bottom"] and int(match["bottom"]) == 0:
        return None
    lead = (match["lead"] or "").strip()
    lead = "" if lead.casefold() in _SAYS_NOTHING else lead
    return lead, match["money"] or "", Fraction(match["top"].replace(",", "")), int(match["bottom"] or 0), unit


def _same_value(want: tuple, got: tuple) -> bool:
    lead, money, top, bottom, unit = want
    # The student may leave out what the number is called and its unit, but not name another one.
    if got[0] and got[0] != lead and (lead or len(got[0]) > 1):
        return False
    if got[1] and got[1] != money:
        return False
    if got[4] != unit and (got[4] or _SCALE.search(unit) or (money and len(unit) == 1)):
        return False
    if bottom and got[3]:  # 120/80 and 9/11 are not always fractions, so two of them have to be the same pair
        return (top, bottom) == (got[2], got[3])
    if max(bottom, got[3]) > 20:
        return False
    return top / (bottom or 1) == got[2] / (got[3] or 1)


def matches(reference: str, answer: str) -> bool:
    """True when the student's answer is plainly the reference: the same text, or the same number. A unit the student
    left out is fine; a different one is not decided here."""
    if _raised(reference) or _raised(answer):
        return bool(str(answer).strip()) and str(reference).strip() == str(answer).strip()
    expected, given = _plain(reference), _plain(answer)
    if not expected or not given:
        return False
    if expected == given:
        return True
    want, got = _value(expected), _value(given)
    if want and got:
        return _same_value(want, got)
    # Words that differ only in a first capital. Not where a capital carries meaning: code, formulas, units, initials.
    if expected.casefold() != given.casefold() or not re.fullmatch(rf"{_WORD}{{3,}}(?:[ '-]{_WORD}{{2,}})*", expected):
        return False
    return all(word[1:] == word[1:].lower() for text in (expected, given) for word in re.split(r"[ '-]", text))
