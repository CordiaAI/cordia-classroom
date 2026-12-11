"""V8d: the title a chat shows while the model has not named it (and when it never does): a cleaned-up version of the
student's first message, never the raw text.

Computed on the server so the web app and the extension agree (services/tutor_sessions._chat_title is the one entry:
the sidebar, the header, the saved row, the extension's list). Deterministic and free: no model call.

What it does to the first message, in this order:
  * a first-person crisis message is never shown: the title is "Check-in" (as the model path gives it);
  * only words on SHORTHAND (chat shorthand and common slips) are changed, whole words only, case-insensitive: whats,
    whars -> what's; dont -> don't; im -> I'm; u -> you; pls -> please ... A word that is not on the list is never "fixed".
    (A word that is also a real word, like ill, id, were, well, lets, r, is not on the list.)
  * ALL CAPS becomes lower case first (then the first letter is capitalised);
  * trimmed to MAX_WORDS (8) words, the first letter capitalised, a lone "i" is "I";
  * a question (it has a "?" or starts with a question word) ends in a single "?", else the end is not punctuated;
  * it must pass the title clean rules that apply to a display value (no contact detail, link or long number, no markup or
    quote characters, no emoji, at most 60 characters: words are dropped from the end until it fits) or the title is
    "New chat". The model-answer rules (refusal, greeting-only, placeholder) do not apply: "How are you?" is the point.
"""

from __future__ import annotations

import re

from services import chat_titles

NEW_CHAT = "New chat"
NO_MESSAGES = "Tutor chat"   # a chat with no message at all (as before)
MAX_WORDS = chat_titles.MAX_WORDS
MAX_CHARS = chat_titles.MAX_CHARS

# Chat shorthand and common slips, and what each stands for. Whole words only. Apostrophes are restored here, nowhere else.
SHORTHAND = {
    # contractions typed without the apostrophe
    "whats": "what's", "whars": "what's", "wats": "what's", "hows": "how's", "thats": "that's", "theres": "there's",
    "heres": "here's", "wheres": "where's", "whos": "who's", "youre": "you're", "youve": "you've", "theyre": "they're",
    "dont": "don't", "doesnt": "doesn't", "didnt": "didn't", "cant": "can't", "wont": "won't", "isnt": "isn't",
    "arent": "aren't", "wasnt": "wasn't", "werent": "weren't", "shouldnt": "shouldn't", "couldnt": "couldn't",
    "wouldnt": "wouldn't", "havent": "haven't", "hasnt": "hasn't", "hadnt": "hadn't",
    "im": "I'm", "ive": "I've",
    # shorthand
    "u": "you", "ur": "your", "pls": "please", "plz": "please", "thx": "thanks", "abt": "about", "bc": "because",
    "cuz": "because", "idk": "I don't know", "wat": "what", "wut": "what",
    # common slips
    "teh": "the", "hte": "the", "taht": "that", "waht": "what", "wht": "what", "hwo": "how", "adn": "and",
    "thier": "their", "becuase": "because", "definately": "definitely", "wierd": "weird", "seperate": "separate",
}
QUESTION_WORDS = {"what", "what's", "why", "how", "how's", "when", "where", "where's", "who", "who's", "whom", "whose", "which",
                  "is", "are", "can", "could", "will", "would", "should", "do", "does", "did"}

_WORD = re.compile(r"^([^\w']*)([\w'’‘]+)(.*)$", re.DOTALL)
_APOSTROPHE = re.compile("[‘’‛′`´]")


def _first_text(messages) -> str:
    """The first student message, white space collapsed ('' when there is none)."""
    if isinstance(messages, str):
        return " ".join(messages.split())
    first = next((m.get("text") for m in messages or [] if isinstance(m, dict) and m.get("role") == "user" and m.get("text")), "")
    return " ".join(str(first).split())


def _fix(word: str) -> str:
    match = _WORD.match(word)
    if not match:
        return word
    lead, core, tail = match.groups()
    key = _APOSTROPHE.sub("'", core).lower()
    if key == "i":
        return lead + "I" + tail
    fixed = SHORTHAND.get(key)
    return lead + fixed + tail if fixed else word


def _is_question(text: str, words: list) -> bool:
    if "?" in text:
        return True
    first = re.sub(r"[^\w']", "", _APOSTROPHE.sub("'", words[0]).lower()) if words else ""
    return first in QUESTION_WORDS


_NUMBER_CHAIN = re.compile(r"\d+(?:[\s().\-]+\d+)+")


def _identifying(text: str) -> bool:
    """Phone and ID shapes in the WHOLE message, before it is trimmed: 7 or more digits in all, or digit groups chained by
    spaces, dots, dashes or brackets that hold 6 or more digits (123-45-6789). "chapter 12 question 3" is neither."""
    return sum(c.isdigit() for c in text) >= 7 or any(sum(c.isdigit() for c in m.group()) >= 6 for m in _NUMBER_CHAIN.finditer(text))


def fallback_title(messages) -> str:
    """The display title of a chat the model has not named, from its messages (a list) or its first message (a string).
    Never the raw text, never a crisis message's text. See the module docstring."""
    text = _first_text(messages)
    if not text:
        return NO_MESSAGES
    if chat_titles.is_crisis(text) or (not isinstance(messages, str) and chat_titles.has_crisis(messages)):
        return chat_titles.NEUTRAL_TITLE  # a crisis on any message: the chat is Check-in (never a message's text)
    if _identifying(text):
        return NEW_CHAT
    if len(text) > 4 and text.isupper():
        text = text.lower()  # ALL CAPS is sentence case, as the model's titles are
    words = [_fix(w) for w in text.split()]
    question = _is_question(text, words)
    cut = len(words) > MAX_WORDS
    words = words[:MAX_WORDS]
    while cut and words and re.fullmatch(r"[\d\W]*\d[\d\W]*", words[-1]):
        words = words[:-1]  # the cut must not leave the start of a longer number ("...number is 555")
    while words:
        shown = " ".join(words).strip().rstrip("?!.,;:… ")
        # the end of the cut is not punctuated; the "?" is added once, last
        title = shown[:1].upper() + shown[1:]
        if question:
            title += "?"
        if len(title) <= MAX_CHARS:
            break
        words = words[:-1]
    else:
        return NEW_CHAT
    for rule in (chat_titles._BAD_CHARS, chat_titles._EMOJI, chat_titles._CONTACT):
        if rule.search(title):
            return NEW_CHAT
    if not re.search(r"[^\W\d_]", title):
        return NEW_CHAT
    return title
