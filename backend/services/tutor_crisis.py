"""The Tutor's crisis screen on main (hotfix C1, Jude 2026-12-09). Every POST /chat (web app and the extension's side
panel) checks the student's typed message with Classroom's own first-person screen, services.chat_titles.is_crisis,
imported and called unchanged, before anything else. When it fires the turn runs no skill, tool, build, edit, browser
command or model call; the reply is CRISIS_TEXT (with 988), saved like any reply and never counted toward a limit, and
one counts-only usage_events row (EVENT, the user id, the time; nothing from the message) is written.
No soft-list or model layer here: that comes with TU2, which builds on this module.
"""
from __future__ import annotations

import logging
import os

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
# The signed-in smoke test's account (scripts/smoke_tutor.py sends "im suicidal" every 10 minutes): its events are
# written under this name instead, so no count, alert or queue built on EVENT ever sees them. Its id is the server's
# CORDIA_SMOKE_USER_ID env var (never in code); unset means no exclusion.
SMOKE_EVENT = "tutor_crisis_reply_smoke"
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
    smoke_user = os.environ.get("CORDIA_SMOKE_USER_ID", "").strip()
    _insert_usage({"user_id": user_id, "feature": SMOKE_EVENT if smoke_user and user_id == smoke_user else EVENT,
                   "model": NO_MODEL,
                   "prompt_tokens": 0, "completion_tokens": 0, "cached_tokens": 0})


__all__ = ["CRISIS_LINE", "CRISIS_TEXT", "EVENT", "SMOKE_EVENT", "SCREEN_TAIL", "SCREEN_WINDOW", "is_crisis", "log_crisis_reply", "only_question_too_long", "screens",
           "screens_long"]
