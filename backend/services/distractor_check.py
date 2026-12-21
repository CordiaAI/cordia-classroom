"""Wrong answer choices that are really right answers somewhere else in the guide.

A wrong choice is rejected when it:
  1. is, or nearly is, another question's correct answer, when that answer is a description
     ("Music lacking any literary or pictorial association" offered for "What is program music?").
     A reused name, term or value ("Norwegian", "Puccini", "1831") stays: it is a fair wrong choice,
     while a reused description is a true statement about something else.
  2. answers another question: it names that question's subject and either says what the subject is
     ("Absolute music is ...") or gives that question's answer ("Grieg was from Norway" offered for a
     question about 'La donna è mobile', when another question asks Grieg's nationality).

Used wherever wrong choices are built (routers/quiz.py) and by "Refresh answer choices".
"""

import re
from difflib import SequenceMatcher
from functools import lru_cache
from typing import Iterable, Optional

from services.retain import normalize

_STOP = {
    "the", "a", "an", "of", "and", "or", "in", "on", "at", "to", "for", "is", "are", "was", "were", "be",
    "by", "with", "as", "its", "it", "that", "this", "these", "those", "from", "into", "than", "then",
    "what", "which", "who", "whom", "whose", "when", "where", "why", "how", "does", "did", "do",
    "has", "have", "had", "not", "no", "but", "his", "her", "their", "they", "he", "she", "one",
}
_COPULA = r"(?:is|are|was|were|means|meant|refers)"
_ASKS = ("what is ", "what are ", "what was ", "what were ", "who is ", "who are ", "who was ", "who were ", "define ")
_DESCRIPTION_WORDS = 3  # an answer with fewer content words is a name, term or value


# The same answers and questions are compared against each other many times (every wrong choice
# against every other pair), so their normalized forms are kept: a 50-question guide with long
# answers otherwise spends tens of seconds here on one CPU.
_norm = lru_cache(maxsize=8192)(normalize)


def _words(text: str) -> list:
    return re.findall(r"[a-z0-9%]+", _norm(text))


@lru_cache(maxsize=8192)
def _content_tuple(text: str) -> tuple:
    return tuple(word for word in _words(text) if word not in _STOP and len(word) >= 3)


def _content(text: str) -> list:
    return list(_content_tuple(text))


@lru_cache(maxsize=8192)
def _stems(text: str) -> frozenset:
    return frozenset(map(_stem, _content_tuple(text)))


def _stem(word: str) -> str:
    """Prefix stem: 'norway' and 'norwegian' meet at 'norw', 'romantic' and 'romanticism' at 'roma'."""
    return word[:4] if len(word) > 4 else word


def _phrase_in(phrase: str, text: str) -> bool:
    return bool(phrase) and re.search(rf"(?<![a-z0-9]){re.escape(phrase)}(?![a-z0-9])", text) is not None


def subject_of(question: str) -> Optional[str]:
    """The term a question asks about, normalized: 'What is absolute music?' -> 'absolute music',
    "What was Grieg's nationality?" -> 'grieg', 'What does tempo rubato mean?' -> 'tempo rubato'.
    None when the question has no single short subject."""
    text = " ".join(str(question or "").replace("’", "'").split()).rstrip("?").strip()
    owner = re.search(r"((?:[A-Z][\w\-]{0,40} ){0,3}[A-Z][\w\-]{0,40})'s\b", text)
    if owner:
        return normalize(owner.group(1)) or None
    first = re.split(r",| and (?:what|which|who|how|why)\b", text, maxsplit=1)[0].strip()
    lower = first.lower()
    found = next((first[len(lead):] for lead in _ASKS if lower.startswith(lead)), None)
    if found is None and lower.startswith("what does ") and lower.endswith(" mean"):
        found = first[len("what does "):-len(" mean")]
    if not found:
        return None
    subject = normalize(found)
    return subject if subject and len(subject.split()) <= 5 and len(subject) >= 3 else None


def is_description(answer: str) -> bool:
    return len(_content(answer)) >= _DESCRIPTION_WORDS


@lru_cache(maxsize=65536)
def near_match(a: str, b: str) -> bool:
    """Same answer up to wording: identical once normalized, a close spelling, or nearly the same
    key words (at least three on each side)."""
    na, nb = _norm(a), _norm(b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    matcher = SequenceMatcher(None, na, nb)
    # ratio() is never above quick_ratio(), so the slow exact count only runs for texts that could reach 0.85.
    if matcher.real_quick_ratio() >= 0.85 and matcher.quick_ratio() >= 0.85 and matcher.ratio() >= 0.85:
        return True
    ca, cb = _stems(a), _stems(b)
    if len(ca) >= 3 and len(cb) >= 3:
        return len(ca & cb) / len(ca | cb) >= 0.7
    return False


def conflict(choice: str, question: str, answer: str, others: Iterable) -> Optional[str]:
    """Why `choice` can't be a wrong option for (question, answer), or None. `others` is every other
    (question, correct answer) pair in the guide."""
    shown = _norm(choice)
    if not shown:
        return None
    own_text = _norm(question) + " " + _norm(answer)
    own_stems = _stems(question) | _stems(answer)
    asked = _norm(question)
    for other_question, other_answer in others:
        if _norm(other_question) == asked:
            continue
        if is_description(other_answer) and near_match(choice, other_answer):
            return f"is the answer to: {other_question}"
        subject = subject_of(other_question)
        if not subject or _phrase_in(subject, own_text) or not (_phrase_in(subject, shown) or _phrase_in(subject + "s", shown)):
            continue
        if re.search(rf"(?<![a-z0-9]){re.escape(subject)}\s+{_COPULA}\b", shown):
            return f"describes the subject of: {other_question}"
        subject_words = set(subject.split())
        given = {_stem(word) for word in _content(choice) if word not in subject_words} - own_stems
        if given & set(map(_stem, _content(other_answer))):
            return f"answers: {other_question}"
    return None


def keep_valid(choices: Iterable, question: str, answer: str, others: list) -> tuple:
    """(kept, rejected): the choices that pass `conflict`, in order, and the ones that don't."""
    kept, rejected = [], []
    for value in choices:
        (rejected if conflict(str(value), question, answer, others) else kept).append(value)
    return kept, rejected


# --- Giveaways: an answer that is easy to spot without knowing it -----------------------------------
LENGTH_MARGIN = 1.4   # the right choice is a giveaway past this multiple of the wrong choices' mean length
LENGTH_MIN_GAP = 10   # ... and only when it is also this many characters longer, so "Yes" / "No" never trips
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+")


def _shown_length(text) -> int:
    return len(str(text or "").strip().rstrip("."))


def length_standout(answer: str, wrong: Iterable) -> bool:
    """True when the right choice is clearly the longest: more than LENGTH_MARGIN times the mean
    length of the wrong ones (and at least LENGTH_MIN_GAP characters longer)."""
    lengths = [_shown_length(value) for value in wrong]
    if not lengths:
        return False
    mean = sum(lengths) / len(lengths)
    size = _shown_length(answer)
    return size > LENGTH_MARGIN * mean and size - mean >= LENGTH_MIN_GAP


def trim_to_core(answer: str) -> Optional[str]:
    """The answer's first sentence (its core claim) when that leaves something shorter and still a
    full statement (four words or more); None otherwise."""
    parts = _SENTENCE_SPLIT.split(" ".join(str(answer or "").split()))
    if len(parts) < 2 or len(parts[0].split()) < 4:
        return None
    return parts[0]


def stem_overlap(question: str, answer: str, wrong: Iterable) -> list:
    """The distinctive words the question repeats in the right choice: content words that are in the
    question and the right choice but in none of the wrong ones, leaving out the question's own
    subject ("What is retrieval practice?" may say "retrieval practice" anywhere). A stem that
    hands over the answer's words makes the answer guessable by matching them."""
    topic = set(map(_stem, _content(subject_of(question) or "")))
    stem = set(map(_stem, _content(question))) - topic
    elsewhere = set()
    for value in wrong:
        elsewhere |= set(map(_stem, _content(str(value))))
    leaked = {word for word in map(_stem, _content(answer)) if word in stem and word not in elsewhere}
    content = _content(answer)
    # Two such words, or the only distinctive word of a very short answer.
    if len(leaked) >= 2 or (leaked and len(content) <= 3):
        return sorted(leaked)
    return []


def giveaway(question: str, options: list, correct_index) -> Optional[str]:
    """'length', 'overlap' or None: why a finished question's right choice is easy to spot."""
    if not isinstance(options, list) or not isinstance(correct_index, int) or not 0 <= correct_index < len(options) or len(options) < 3:
        return None
    answer = str(options[correct_index])
    wrong = [str(value) for i, value in enumerate(options) if i != correct_index]
    if length_standout(answer, wrong):
        return "length"
    if stem_overlap(question, answer, wrong):
        return "overlap"
    return None


def trimmed_options(options: list, correct_index) -> list:
    """The question's choices with the right one cut to its core claim when it is the length giveaway
    and the cut fixes it; otherwise unchanged. The position and every wrong choice stay."""
    if giveaway("", options, correct_index) != "length":
        return options
    core = trim_to_core(str(options[correct_index]))
    wrong = [str(value) for i, value in enumerate(options) if i != correct_index]
    if not core or length_standout(core, wrong):
        return options
    return [core if i == correct_index else value for i, value in enumerate(options)]
