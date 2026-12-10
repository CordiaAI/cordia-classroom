"""The Tutor's crisis screen on main (hotfix C1, Jude 2026-12-09). Every POST /chat (web app and the extension's side
panel) checks the student's typed message with Classroom's own first-person screen, services.chat_titles.is_crisis,
imported and called unchanged, before anything else. When it fires the turn runs no skill, tool, build, edit, browser
command or model call; the reply is CRISIS_TEXT (with 988), saved like any reply and never counted toward a limit, and
one counts-only usage_events row (EVENT, the user id, the time; nothing from the message) is written.
No soft-list or model layer here: that comes with TU2, which builds on this module.
"""
from __future__ import annotations

import logging

from services.chat_titles import is_crisis

logger = logging.getLogger(__name__)

# The Assistant's crisis wording (CordiaAI/CordiaAssistant lib/inbound/crisis.ts CRISIS_TEXT), minus its line about
# check-ins, which the Tutor doesn't send.
CRISIS_TEXT = ("I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person "
               "can. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here "
               "if you want to keep talking.")
CRISIS_LINE = "988"

# The counts-only event: one usage_events row per crisis turn. No message text, no tokens, no cost.
EVENT = "tutor_crisis_reply"
NO_MODEL = "none"

# A question over the schema's 2,000 characters is rejected (422) before any handler runs, so the validation-error
# handler screens it here. Only the first SCREEN_WINDOW (4,000) and the last SCREEN_TAIL (1,000) characters are screened
# (Jude, C1b fix round): a 5,000-character message is read whole, a longer one at its start and its end, which is where a
# long message names what is wrong. The screen takes a few milliseconds on either (is_crisis folds the text once, no
# character grows more than 4 times, the quotes are looked up by position, no pattern backtracks), and the handlers
# that call it run it in a worker thread (main.py), never on the event loop, so one slow message can't hold up the others.
SCREEN_WINDOW = 4_000
SCREEN_TAIL = 1_000


def screens(text) -> bool:
    """is_crisis that never raises: if the screen itself fails, log the error's type only (never its message, which
    could carry the student's text) and answer False, so the message is routed as it was before the hotfix."""
    try:
        return bool(is_crisis(text))
    except Exception as error:
        logger.warning("Tutor crisis screen failed (%s); routing normally", type(error).__name__)
        return False


def screens_long(text) -> bool:
    """screens() for a message over the schema's length: its first SCREEN_WINDOW and last SCREEN_TAIL characters."""
    if not isinstance(text, str):
        return False
    return screens(text[:SCREEN_WINDOW]) or (len(text) > SCREEN_WINDOW and screens(text[-SCREEN_TAIL:]))


def only_question_too_long(exc) -> bool:
    """True when a RequestValidationError's ONLY problem is the length of the body's `question` (a string); every
    other validation error is left to the usual 422."""
    errors = exc.errors()
    body = getattr(exc, "body", None)
    return bool(errors) and isinstance(body, dict) and isinstance(body.get("question"), str) and all(
        tuple(e.get("loc", ())) == ("body", "question") and e.get("type") == "string_too_long" for e in errors)


def log_crisis_reply(user_id: str) -> None:
    """One usage_events row for a crisis turn: the event name, the user id and (the table's default) the time. Never
    raises (services.llm_calls._insert_usage logs a failed insert and carries on)."""
    from services.llm_calls import _insert_usage
    _insert_usage({"user_id": user_id, "feature": EVENT, "model": NO_MODEL,
                   "prompt_tokens": 0, "completion_tokens": 0, "cached_tokens": 0})


# Clients other than POST /chat (hotfix C2): the answer checks, quiz and practice grading, the study-aid check and
# the full-chat screen run the same screen on the student's typed text, bounded to its first and last SCREEN_WINDOW
# characters (a wider tail than screens_long's SCREEN_TAIL, so it reads at least as much), and never raising.
def _first_person_screen(text) -> bool:
    """Classroom's is_crisis (the regex screen) on the first and last SCREEN_WINDOW characters; never raises. It
    calls is_crisis directly, never screens() or screens_long(), so it can never pick up a second, model-backed
    layer added to those (these surfaces call no model, ever)."""
    if not isinstance(text, str):
        return False
    windows = [text[:SCREEN_WINDOW]] + ([text[-SCREEN_WINDOW:]] if len(text) > SCREEN_WINDOW else [])
    try:
        return any(bool(is_crisis(window)) for window in windows)
    except Exception as error:
        logger.warning("Tutor crisis screen failed (%s); routing normally", type(error).__name__)
        return False


def screens_typed(*texts) -> bool:
    """True when any of the student's typed texts is a first-person crisis, by the regex screen alone: no model call,
    no soft-phrase layer (an ordinary 'this is hopeless' about a derivative is never a crisis here)."""
    return any(_first_person_screen(text) for text in texts if text)


def crisis_response(user_id: str) -> dict:
    """What a grading or checking endpoint returns instead of a grade: the supportive reply in `reply` (and in
    `explanation`, the field the grading pages already show as text), flagged `crisis` so the page shows it as a normal
    Tutor message, not a wrong-answer state. Logs the one counts-only event; never raises. No model is called."""
    try:
        log_crisis_reply(user_id)
    except Exception:
        pass
    return {"crisis": True, "reply": CRISIS_TEXT, "explanation": CRISIS_TEXT}


__all__ = ["CRISIS_LINE", "CRISIS_TEXT", "EVENT", "SCREEN_TAIL", "SCREEN_WINDOW", "crisis_response", "is_crisis", "log_crisis_reply",
           "only_question_too_long", "screens", "screens_long", "screens_typed"]
