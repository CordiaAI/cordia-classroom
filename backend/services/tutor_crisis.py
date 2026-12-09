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


__all__ = ["CRISIS_LINE", "CRISIS_TEXT", "EVENT", "is_crisis", "log_crisis_reply"]
