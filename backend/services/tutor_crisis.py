"""The Tutor's crisis screen on main (hotfix C1, Jude 2026-12-09). Every POST /chat (web app and the extension's side
panel) checks the student's typed message with Classroom's own first-person screen, services.chat_titles.is_crisis,
imported and called unchanged, before anything else. When it fires the turn runs no skill, tool, build, edit, browser
command or model call; the reply is CRISIS_TEXT (with 988), saved like any reply and never counted toward a limit, and
one counts-only usage_events row (EVENT, the user id, the time; nothing from the message) is written.
No soft-list or model layer here: that comes with TU2, which builds on this module.
"""
from __future__ import annotations

from services.chat_titles import is_crisis

# The Assistant's crisis wording (CordiaAI/CordiaAssistant lib/inbound/crisis.ts CRISIS_TEXT), minus its line about
# check-ins, which the Tutor doesn't send.
CRISIS_TEXT = ("I'm really glad you told me, and I'm sorry you're hurting. I'm not able to help with this the way a person "
               "can. Please call or text 988 (Suicide & Crisis Lifeline) now, or call 911 if you're in danger. I'm here "
               "if you want to keep talking.")
CRISIS_LINE = "988"

# The counts-only event: one usage_events row per crisis turn. No message text, no tokens, no cost.
EVENT = "tutor_crisis_reply"
NO_MODEL = "none"


def log_crisis_reply(user_id: str) -> None:
    """One usage_events row for a crisis turn: the event name, the user id and (the table's default) the time. Never
    raises (services.llm_calls._insert_usage logs a failed insert and carries on)."""
    from services.llm_calls import _insert_usage
    _insert_usage({"user_id": user_id, "feature": EVENT, "model": NO_MODEL,
                   "prompt_tokens": 0, "completion_tokens": 0, "cached_tokens": 0})


# Clients other than POST /chat (hotfix C2): the answer checks, quiz and practice grading, the study-aid check and
# the full-chat screen run the same screen on the student's typed text. The text is bounded first (the screen is
# quadratic on hostile input), keeping both ends so a long message that ends in a crisis line still fires.
MAX_SCREEN_CHARS = 10_000


def screens(*texts) -> bool:
    """True when any of the student's typed texts is a first-person crisis (is_crisis, unchanged)."""
    for text in texts:
        if not isinstance(text, str) or not text:
            continue
        if len(text) > MAX_SCREEN_CHARS:
            half = MAX_SCREEN_CHARS // 2
            text = text[:half] + "\n" + text[-half:]
        if is_crisis(text):
            return True
    return False


def crisis_response(user_id: str) -> dict:
    """What a grading or checking endpoint returns instead of a grade: the supportive reply in `reply` (and in
    `explanation`, the field the grading pages already show as text), flagged `crisis` so the page shows it as a normal
    Tutor message, not a wrong-answer state. Logs the one counts-only event; never raises. No model is called."""
    try:
        log_crisis_reply(user_id)
    except Exception:
        pass
    return {"crisis": True, "reply": CRISIS_TEXT, "explanation": CRISIS_TEXT}


__all__ = ["CRISIS_LINE", "CRISIS_TEXT", "EVENT", "MAX_SCREEN_CHARS", "crisis_response", "is_crisis", "log_crisis_reply", "screens"]
