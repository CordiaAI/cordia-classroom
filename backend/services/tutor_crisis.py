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
import threading
from datetime import datetime, timedelta, timezone

from services.chat_titles import is_crisis
from services.tutor_limits import MAX_MESSAGE_CHARS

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
# L1b: one counts-only usage_events row each time the screen itself fails (screens() then fails open). The smoke test
# reads how many there were in the last SCREEN_ERROR_WINDOW_MINUTES (GET /tutor/crisis-screen-errors, smoke account only).
SCREEN_ERROR_EVENT = "tutor_crisis_screen_error"
# 25, not the smoke's 10-minute cron interval: GitHub runs scheduled workflows late and sometimes skips one, and an error
# that fell between two runs would never be seen. A window wider than the interval may alert twice for one error; never zero.
SCREEN_ERROR_WINDOW_MINUTES = 25

# A question over the schema's limit (services/tutor_limits.MAX_MESSAGE_CHARS, 20,000) is rejected (422) before any
# handler runs, so the validation-error handler screens it here. L1 (Jude, 2026-12-10): the screen reads a message WHOLE
# up to the limit (and /chat's own screen, `screens`, reads whatever the schema accepted whole), not only its first
# 4,000 and last 1,000 characters as before. An oversized message (only a client that skips the web app's "Pasted text"
# file sends one, and it is refused anyway) is read at its first SCREEN_WINDOW and its last SCREEN_TAIL characters, so
# one up to twice the limit is still read whole. The screen is linear (is_crisis folds the text once, no character grows
# more than 4 times, the quotes are looked up by position, no pattern backtracks): about 0.2 to 1 ms per 1,000 characters
# (the slowest crafted text), so 20,000 take at most about 20 ms and the 40,000 an oversized one reads at most about 40 ms.
# The handlers that call it run it in a worker thread (main.py), never on the event loop.
SCREEN_WINDOW = MAX_MESSAGE_CHARS
SCREEN_TAIL = MAX_MESSAGE_CHARS


def screens(text) -> bool:
    """is_crisis that never raises: if the screen itself fails, answer False (fail open: the message is routed as it was
    before the hotfix) but make the failure loud (record_screen_error: an ERROR line with the request id, a count in the
    tracing and a counts-only row the smoke test reads), because a screen that fails is a student with no safety net."""
    try:
        return bool(is_crisis(text))
    except Exception as error:
        record_screen_error(error)
        return False


def record_screen_error(error) -> None:
    """L1b (Jude 2026-12-10): the screen failed and the message goes on unscreened. Never raises, never slows the turn.
      * logs at ERROR with the request id and the error's TYPE only (its message could carry the student's text);
      * counts it in the tracing (services/request_watch: the stats line's crisis_screen_errors=N, per machine);
      * writes one counts-only usage_events row (SCREEN_ERROR_EVENT: no user, no text, no tokens) in a background
        thread, which is what screen_errors_last() counts across every Fly machine."""
    try:
        from services import request_watch
        record = request_watch.current_record()
        request_id = getattr(record, "request_id", None) or "-"
        logger.error("Tutor crisis screen failed request_id=%s kind=%s; routing normally (fail open)", request_id,
                     type(error).__name__)
        request_watch.count_event("crisis_screen_error")
        from services.llm_calls import _insert_usage
        threading.Thread(target=_insert_usage, name="crisis-screen-error", daemon=True, args=({
            "user_id": None, "feature": SCREEN_ERROR_EVENT, "model": NO_MODEL,
            "prompt_tokens": 0, "completion_tokens": 0, "cached_tokens": 0},)).start()
    except Exception:
        logger.error("Tutor crisis screen failure could not be recorded")


def screen_errors_last(minutes: int = SCREEN_ERROR_WINDOW_MINUTES) -> int:
    """How many times the crisis screen failed in the last `minutes`, on any machine: the SCREEN_ERROR_EVENT rows in
    usage_events (the shared database). Raises when the database can't be read: a count that can't be read must not
    read as zero."""
    from database import get_supabase
    since = (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()
    result = (get_supabase().table("usage_events").select("id", count="exact").eq("feature", SCREEN_ERROR_EVENT)
              .gte("created_at", since).limit(1).execute())
    return int(result.count or 0)


def screens_long(text) -> bool:
    """screens() for a message over the schema's length: its first SCREEN_WINDOW and last SCREEN_TAIL characters (all of it
    up to the two together)."""
    if not isinstance(text, str):
        return False
    return screens(text[:SCREEN_WINDOW]) or (len(text) > SCREEN_WINDOW and screens(text[-SCREEN_TAIL:]))


def screens_pasted(pasted) -> bool:
    """L1b (Jude 2026-12-10): True when any "Pasted text" chip the student pasted (ChatRequest.pasted_text) is a crisis.
    Each chip is read WHOLE, by screens() exactly as a typed message is (the same screen, the same linear cost: about
    0.2 to 1 ms per 1,000 characters, so a chip at the 500,000-character material limit takes at most about half a
    second, in the worker thread). Uploaded files and readings never come here: course readings quote crisis lines."""
    return any(screens(text) for text in pasted or () if isinstance(text, str))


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


# Clients other than POST /chat (hotfix C2): the answer checks, quiz and practice grading, the study-aid check and
# the full-chat screen run the same screen on the student's typed text, read WHOLE like main's /chat screen (L1), and
# never raising. Layer 1 only: they call is_crisis directly, never screens() or screens_long(), so a model-backed or
# soft-phrase layer added to those later (TU2) can never reach these surfaces (they call no model, ever).
def _first_person_screen(text) -> bool:
    """Classroom's is_crisis (the regex screen) on the whole text (the first SCREEN_WINDOW and last SCREEN_TAIL characters
    of one longer than the schema's limit, so one up to twice the limit is still read whole, exactly as screens_long
    reads it). Never raises: a failing screen is recorded like L1b's (record_screen_error: ERROR line, tracing count,
    counts-only row) and answers False (fail open)."""
    if not isinstance(text, str):
        return False
    try:
        return bool(is_crisis(text[:SCREEN_WINDOW])) or (len(text) > SCREEN_WINDOW and bool(is_crisis(text[-SCREEN_TAIL:])))
    except Exception as error:
        record_screen_error(error)
        return False


def screens_typed(*texts) -> bool:
    """True when any of the student's typed texts is a first-person crisis, by the regex screen alone: no model call,
    no soft-phrase layer (an ordinary 'this is hopeless' about a derivative is never a crisis here)."""
    return any(_first_person_screen(text) for text in texts if text)


def screens_chips(chips) -> bool:
    """The full-chat screen's pasted-text chips (L1b's rule for POST /chat, layer 1 only): each chip the student pasted is
    read WHOLE by is_crisis (linear, as for a typed message), never through screens() so no model layer can reach it.
    Only the web app's "Pasted text" chips come here; an uploaded file or reading is never sent."""
    if not isinstance(chips, (list, tuple)):
        return False
    try:
        return any(bool(is_crisis(chip)) for chip in chips if isinstance(chip, str) and chip)
    except Exception as error:
        record_screen_error(error)
        return False


def crisis_response(user_id: str) -> dict:
    """What a grading or checking endpoint returns instead of a grade: the supportive reply in `reply` (and in
    `explanation`, the field the grading pages already show as text), flagged `crisis` so the page shows it as a normal
    Tutor message, not a wrong-answer state. Logs the one counts-only event through POST /chat's time-bounded write
    (routers.chat._crisis_bounded: a stalled usage write never delays the reply); never raises. No model is called."""
    try:
        from routers.chat import _crisis_bounded  # imported here: routers.chat imports the routers that call this
        _crisis_bounded(user_id)
    except Exception:
        try:
            log_crisis_reply(user_id)
        except Exception:
            pass
    return {"crisis": True, "reply": CRISIS_TEXT, "explanation": CRISIS_TEXT}


__all__ = ["CRISIS_LINE", "CRISIS_TEXT", "EVENT", "SMOKE_EVENT", "SCREEN_ERROR_EVENT", "SCREEN_ERROR_WINDOW_MINUTES", "SCREEN_TAIL", "SCREEN_WINDOW", "crisis_response", "is_crisis", "log_crisis_reply", "only_question_too_long", "screens",
           "record_screen_error", "screen_errors_last", "screens_long", "screens_pasted", "screens_typed", "screens_chips"]
