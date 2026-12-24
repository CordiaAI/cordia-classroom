"""The crisis screen for a grading or spoken-quiz request that fails validation (an answer over its field's length, or any other 422).

A grading route screens the student's typed answer before anything else, but FastAPI refuses a request whose body fails
the schema before the route runs, so an answer over its limit got a 422 without ever being screened. main.py's
validation-error handler calls this for the grading routes: when the student is signed in and an answer field is text,
layer 1 reads it (whole up to tutor_crisis.SCREEN_WINDOW, else its first and last windows, as POST /chat's oversized
path does), and a crisis gets the route's usual crisis reply (tutor_crisis.crisis_response, its event bounded per
student) instead of the 422. Anything else keeps the 422. Layer 1 only: these routes never make the paid soft-phrase
check (tutor_crisis.screens_typed), so this never reaches a model."""

import re
from typing import Optional

from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError

from auth_utils import get_user_id
from services import tutor_crisis

# Each grading route and the fields that hold the student's own typed words (the ones the route itself screens).
ANSWER_FIELDS = (
    (re.compile(r"^/quiz/[^/]+/grade$"), ("answer",)),
    (re.compile(r"^/quiz/[^/]+/why$"), ("chosen",)),
    (re.compile(r"^/practice/grade$"), ("student_answer", "work")),
    (re.compile(r"^/study-aids/check$"), ("attempt",)),
    (re.compile(r"^/tutor/voice-quiz/(?:start|turn)$"), ("heard",)),
)


def answer_fields(path: str) -> tuple:
    return next((fields for pattern, fields in ANSWER_FIELDS if pattern.match(path)), ())


def crisis_reply(request: Request, exc: RequestValidationError) -> Optional[dict]:
    """The crisis reply for a grading request that failed validation, or None (the usual 422 stands). Never raises.
    Sign-in first, so nobody anonymous gets a reply or an event; run in a worker thread (main.py), since sign-in can ask
    Supabase."""
    try:
        fields = answer_fields(request.url.path) if request.method == "POST" else ()
        body = getattr(exc, "body", None)
        texts = [body[name] for name in fields if isinstance(body, dict) and isinstance(body.get(name), str)]
        if not texts:
            return None
        try:
            user_id = get_user_id(request.headers.get("authorization", ""))
        except HTTPException:
            return None
        if not tutor_crisis.screens_typed(*texts):  # reads its first and last windows, as POST /chat's oversized path does
            return None
        reply = tutor_crisis.crisis_response(user_id)
        if request.url.path.startswith("/tutor/voice-quiz/"):  # the voice quiz's own crisis shape (routers/voice_quiz.py _crisis_reply)
            reply.update(say=tutor_crisis.CRISIS_TEXT, saved=False, credit=None)
        return reply
    except Exception as error:
        tutor_crisis.record_screen_error(error)
        return None
