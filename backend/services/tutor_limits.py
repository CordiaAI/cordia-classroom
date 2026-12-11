"""How long a Tutor message may be (L1, Jude 2026-12-10): one number for every layer on the server side.

MAX_MESSAGE_CHARS is the longest message POST /chat takes (schemas.ChatRequest.question, and the earlier turns a
client sends back in `history`), the longest POST /tutor/status takes, and what the crisis screen reads whole
(services.tutor_crisis). The web app's twin is web/lib/tutorLimits.mjs MAX_MESSAGE_CHARS: tests/test_tutor_limits.py
fails if the two differ, so change both together. The extension's own box (extension/popup.html) stays at 2,000.

Where a longer text goes is the web composer's job: a paste over the limit becomes an attached "Pasted text" file that
travels the upload path (POST /extract-file-text), not a message.

Nothing else caps a message. The saved chat keeps it in a jsonb column and in `current_goal` (text, no limit), a chat's
title is cut to 80 characters (tutor_sessions._chat_title), and usage_events never stores any text.
"""
from __future__ import annotations

MAX_MESSAGE_CHARS = 20_000

# The student's own pasted text that came along as "Pasted text" chips (L1b, Jude 2026-12-10; ChatRequest.pasted_text):
# at most this many chips (the web app's MAX_ATTACHMENTS), together at most this many characters (the material limit,
# ChatRequest.content and routers/chat.MAX_CONTENT_LENGTH; a chip alone may be all of it). The crisis screen reads every chip whole.
MAX_PASTED_CHIPS = 5
MAX_PASTED_CHARS = 500_000

# What a student is told when a message is over the limit (the 422's `msg`; the web app shows its own words,
# web/lib/tutorLimits.mjs tooLongMessage).
TOO_LONG_DETAIL = (f"That message is too long: the limit is {MAX_MESSAGE_CHARS:,} characters. "
                   "Attach it as a file instead.")


def friendly_errors(path: str, errors: list) -> list:
    """The 422's error list with a message a person can act on where POST /chat's `question` is over the limit.
    Every other error, and every other route, is returned as it was. Never echoes the submitted value."""
    if path != "/chat":
        return errors
    return [{**error, "msg": TOO_LONG_DETAIL} if error.get("type") == "string_too_long" and error.get("loc") == ["body", "question"]
            else error for error in errors]
