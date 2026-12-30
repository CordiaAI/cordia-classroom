"""Shared Tutor session endpoints used by Classroom and the Chrome side panel."""

import logging
import os
import re
from datetime import date, datetime, timezone
from typing import Optional
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator, model_validator

import access
from access import Ctx
from auth_utils import get_user_id
from database import get_supabase
from ids import require_uuid
from rate_limit import ai_rate_limit, limiter
from services.saved_chats import start_chat
from schemas import TutorStatusRequest
from services import ai_budget, tutor_crisis, tutor_speech, tutor_status, tutor_stream
from services.entitlements import record, require
from services.llm import check_unsupported_claims
from services.study_helper import checkin_reply, learn_href
from services.tutor_sessions import (
    append_tutor_message,
    delete_tutor_chat,
    general_answer_to_check,
    get_or_create_tutor_session,
    list_tutor_chats,
    public_tutor_session,
    save_unchecked,
    update_browser_context,
    tutor_browser_content,
)


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/tutor", tags=["tutor"])


class BrowserObservation(BaseModel):
    url: str = Field(default="", max_length=2_048)
    title: str = Field(default="", max_length=500)
    source_type: str = Field(default="webpage", max_length=40)
    content_refs: list[str] = Field(default_factory=list, max_length=50)

    @field_validator("url")
    @classmethod
    def validate_url(cls, value):
        if value and urlparse(value).scheme not in {"http", "https"}:
            raise ValueError("Browser URL must use http or https")
        return value


class BrowserActionResult(BaseModel):
    command_id: str = Field(..., max_length=36)
    status: str = Field(..., pattern=r"^(completed|failed)$")
    action: str = Field(..., max_length=40)
    error: str = Field(default="", max_length=500)
    section_count: Optional[int] = Field(default=None, ge=0, le=100)
    evidence: list[BrowserObservation] = Field(default_factory=list, max_length=20)


class BrowserContextUpdate(BaseModel):
    session_id: str = Field(..., max_length=36)
    browser_available: bool = True
    browser_observation: Optional[BrowserObservation] = None
    browser_content: Optional[str] = Field(default=None, max_length=100_000)
    permission_scope: list[str] = Field(default_factory=lambda: ["read_page"], max_length=10)
    last_action_result: Optional[BrowserActionResult] = None

    @field_validator("permission_scope")
    @classmethod
    def validate_permissions(cls, value):
        allowed = {"read_page", "navigate", "download", "calendar_write"}
        if any(item not in allowed for item in value):
            raise ValueError("Unsupported browser permission")
        return sorted(set(value))

    @field_validator("browser_content")
    @classmethod
    def redact_secrets(cls, value):
        if value is None:
            return value
        return re.sub(
            r"(?i)\b(password|access[ _-]?token|api[ _-]?key|client[ _-]?secret)\b\s*[:=]\s*\S+",
            r"\1: [redacted]",
            value,
        ).strip()


class NewTutorChat(BaseModel):
    session_id: str = Field(..., max_length=36)
    guide_id: Optional[str] = Field(default=None, max_length=36)
    resume_id: Optional[str] = Field(default=None, max_length=36)


@router.get("/session")
def current_tutor_session(since_version: Optional[str] = Query(default=None, max_length=64), authorization: str = Header(default="")):
    """The student's own live Tutor session. The open chat polls this every 3 to 20 s, so it sends back the
    session's poll_version as since_version: when nothing the screen shows has changed the answer is only
    {"unchanged": true, "poll_version"} (no messages), and the full session comes when it has."""
    user_id = get_user_id(authorization)
    session = public_tutor_session(get_or_create_tutor_session(user_id))
    if since_version and since_version == session["poll_version"]:
        return {"id": session["id"], "unchanged": True, "poll_version": session["poll_version"]}
    return session


@router.get("/session/browser-content")
def current_browser_content(authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    return tutor_browser_content(user_id)


@router.patch("/session/browser")
def browser_context(body: BrowserContextUpdate, authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    row = update_browser_context(user_id, body.session_id, body.model_dump())
    return public_tutor_session(row)


@router.get("/chats")
def saved_tutor_chats(authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    return {"chats": list_tutor_chats(user_id)}


@router.delete("/chats/{chat_id}")
def delete_saved_tutor_chat(chat_id: str, ctx: Ctx = Depends(access.own())):
    """Delete one saved chat, the student's own only: anyone else's reads as already gone."""
    require_uuid(chat_id, "chat ID")
    if not delete_tutor_chat(ctx.user_id, chat_id):
        raise HTTPException(status_code=404, detail="That chat is already gone.")
    return {"chats": list_tutor_chats(ctx.user_id)}


@router.post("/session/new")
def new_tutor_chat(body: NewTutorChat, authorization: str = Header(default="")):
    """Start a new chat (about a guide, or general) or resume a saved one; the current chat is saved."""
    user_id = get_user_id(authorization)
    for value, name in ((body.session_id, "session ID"), (body.guide_id, "guide ID"), (body.resume_id, "chat ID")):
        if value:
            require_uuid(value, name)
    # services/saved_chats keeps the saved chat's id, title and class once its migration has run.
    return public_tutor_session(start_chat(user_id, body.session_id, body.guide_id, None, body.resume_id)[1])


DAY = r"^\d{4}-\d{2}-\d{2}$"


class CheckinResult(BaseModel):
    """A finished check-in round in Learn, sent back so the Tutor can say what to do next and when."""
    checkin_id: str = Field(..., pattern=r"^[\w:.-]{1,80}$")
    guide_id: str = Field(..., max_length=36)
    right: int = Field(..., ge=0, le=500)
    total: int = Field(..., ge=1, le=500)
    remaining: int = Field(default=0, ge=0, le=5000)  # ideas not yet mastered after the round
    test_date: Optional[str] = Field(default=None, pattern=DAY)
    local_date: Optional[str] = Field(default=None, pattern=DAY)

    @model_validator(mode="after")
    def right_within_total(self):
        if self.right > self.total:
            raise ValueError("right cannot be more than total")
        return self


def _day(value: Optional[str]) -> Optional[date]:
    try:
        return date.fromisoformat(value) if value else None
    except ValueError:
        raise HTTPException(status_code=400, detail="Use a real date (YYYY-MM-DD).")


@router.post("/session/checkin")
@limiter.limit("20/minute")
def tutor_checkin(body: CheckinResult, request: Request, authorization: str = Header(default="")):
    """Learn's check-in is done: the Tutor posts what to do next and when (from the score and the days
    left) in the student's own conversation, once per check-in, about the student's own guide only."""
    user_id = get_user_id(authorization)
    require_uuid(body.guide_id, "guide ID")
    rows = get_supabase().table("study_guides").select("id,title").eq("id", body.guide_id).eq("user_id", user_id).limit(1).execute().data
    if not rows:
        raise HTTPException(status_code=404, detail="Guide not found")
    title = rows[0].get("title") or "your guide"
    today = _day(body.local_date) or datetime.now(timezone.utc).date()
    text = checkin_reply(title=title, right=body.right, total=body.total, remaining=body.remaining, when=_day(body.test_date), today=today)
    link = {"href": learn_href(body.guide_id, checkin=False), "label": f"Learn for {title}"}
    row = append_tutor_message(user_id, text, extra={"link": link}, once=f"checkin:{body.checkin_id}")
    if not row:
        raise HTTPException(status_code=409, detail="The Tutor was busy. Your check-in is saved in Learn; try again.")
    return public_tutor_session(row)


# ---- What the Tutor shows while it works (services/tutor_status.py) ----

# Per student (the Authorization header), beside the per-address limit: each status call spends model tokens, and a
# student behind a shared address (a campus, a phone network) must not use up everyone else's.
@router.post("/status", dependencies=[Depends(ai_rate_limit(20, 60, shared=False))])
@limiter.limit("30/minute")
def tutor_status_lines(body: TutorStatusRequest, request: Request, authorization: str = Header(default="")):
    """Lines about the question for the web app to show while the Tutor works (one light-tier call, run beside
    /chat by the browser, so the answer never waits for it). Not counted toward any limit: no require() or
    record(). The call is logged to usage_events as `tutor_status` by services.llm_calls. [] when it fails or is slow."""
    get_user_id(authorization)
    # Hotfix C1: a crisis message (services.tutor_crisis, the screen POST /chat runs first) sends nothing to a
    # model; the web app keeps its fallback line while /chat returns the supportive reply. TU2 round 10: a message with a
    # soft-list phrase gets the same, and this route never makes the light check itself: /chat's one screen does (one
    # light call per turn, not two).
    if tutor_crisis.holds_status(body.question):
        return {"lines": []}
    return {"lines": tutor_status.status_lines(body.question, body.title or "", body.class_name or "")}


# ---- The crisis screen's failure count, for the scheduled smoke test only (L1b) ----

def smoke_user_id() -> str:
    """The test account's id (the server's CORDIA_SMOKE_USER_ID, never in code); '' when unset."""
    return os.environ.get("CORDIA_SMOKE_USER_ID", "").strip()


@router.get("/crisis-screen-errors")
@limiter.limit("30/minute")
def crisis_screen_errors(request: Request, authorization: str = Header(default="")):
    """{"crisis_screen_errors_last_65m": N}: how many times the Tutor's crisis screen itself failed (and let the message
    through unscreened) in the last 65 minutes on ANY machine (usage_events rows, services.tutor_crisis). Only the smoke
    account (CORDIA_SMOKE_USER_ID) may read it: anyone else, signed in or not, and every request while the variable is
    unset gets the same 404 a route that does not exist would, so this adds no public surface. The answer is one number:
    no text, no ids. 503 when the count can't be read, so the smoke fails rather than reading a broken count as zero."""
    try:
        user_id = get_user_id(authorization)
    except HTTPException as error:
        raise HTTPException(status_code=404, detail="Not found") if error.status_code in (401, 403) else error
    smoke = smoke_user_id()
    if not smoke or user_id != smoke:
        raise HTTPException(status_code=404, detail="Not found")
    try:
        errors = tutor_crisis.screen_errors_last(tutor_crisis.SCREEN_ERROR_WINDOW_MINUTES)
    except Exception as error:
        logger.error("Crisis screen error count could not be read (%s)", type(error).__name__)
        raise HTTPException(status_code=503, detail="The count could not be read")
    return {"crisis_screen_errors_last_65m": errors}


def status_for_oversized(request: Request, exc: RequestValidationError):
    """main.py's validation-error handler, for POST /tutor/status only: a question over the schema's length that is a
    crisis (or has a soft phrase, see tutor_status_lines) gets no status lines (200) instead of a 422, like a short one;
    otherwise None and the usual 422 stands."""
    if not tutor_crisis.only_question_too_long(exc) or not tutor_crisis.holds_status(exc.body["question"]):
        return None
    try:
        get_user_id(request.headers.get("authorization", ""))
    except HTTPException:
        return None
    return {"lines": []}


# ---- The "unchecked" line under a general answer (services/llm.check_unsupported_claims) ----

class ClaimsCheckRequest(BaseModel):
    session_id: str = Field(..., max_length=36)
    conversation_version: Optional[int] = Field(default=None, ge=0)


# Per student, like /status: one call per general answer, and students sharing an address mustn't block each other.
@router.post("/check-claims", dependencies=[Depends(ai_rate_limit(20, 60))])
@limiter.limit("30/minute")
def tutor_check_claims(body: ClaimsCheckRequest, request: Request, authorization: str = Header(default="")):
    """The specific claims (names, numbers, dates, quotes) in the session's latest reply that the student's material
    doesn't support, when that reply is a general answer (no material selected). The web app asks after the answer
    has landed, so the answer never waits, and shows the line only when there are claims. One light-tier call
    (Haiku, low effort), logged to usage_events as `tutor_claims_check` by services.llm_calls; not counted toward
    any limit (no require() or record()). The reply is read from the stored session, never from the request. Fails
    safe: {"claims": [], "checked": False} when the call fails or the conversation has moved on. "checked" says whether the
    check ran: the web hides the "General knowledge" label only when it ran and found no claim (TU2 round 15)."""
    user_id = get_user_id(authorization)
    require_uuid(body.session_id, "session ID")
    found = general_answer_to_check(user_id, body.session_id, body.conversation_version)
    if not found:
        return {"claims": [], "checked": False}
    if found["checked"] is not None:
        return {"claims": found["checked"], "checked": True}
    try:
        claims = check_unsupported_claims(found["answer"], found["question"])
    except Exception:
        logger.info("Tutor claims check unavailable", exc_info=True)
        return {"claims": [], "checked": False}
    if getattr(claims, "unread", False):  # no clear answer: nothing is saved as checked, and the label stays
        return {"claims": [], "checked": False}
    try:
        save_unchecked(user_id, found["row"], claims)
    except Exception:
        logger.warning("Tutor claims check could not be saved", exc_info=True)
    return {"claims": list(claims), "checked": True}


# Per student: the browser polls about once a second while an answer is pending, and students sharing an address
# must not run each other out of polls. The per-address ceiling is far above that (twenty students polling at once)
# and only stops one address from sending without end, for example with a made-up token on every request.
@router.get("/steps", dependencies=[Depends(ai_rate_limit(240, 60))])
@limiter.limit("1200/minute")
def tutor_steps(request: Request, session_id: str, authorization: str = Header(default="")):
    """What the student's running Tutor request is really doing, step by step, oldest first (read by the web
    app about once a second while /chat is open)."""
    user_id = get_user_id(authorization)
    require_uuid(session_id, "session ID")
    return {"steps": tutor_status.steps_for(user_id, session_id)}


class StopRequest(BaseModel):
    session_id: str = Field(max_length=36)
    length: int = Field(ge=0)  # how many characters of the answer the student had when they pressed Stop
    step: int = Field(default=0, ge=0)  # how many `reset`s its stream had sent
    machine: str = Field(default="", pattern=r"^[0-9a-z]{0,32}$")  # the Fly machine writing it, as its stream said


@router.post("/stop", dependencies=[Depends(ai_rate_limit(60, 60))])
def stop_answer(body: StopRequest, request: Request, response: Response, authorization: str = Header(default="")):
    """Stop on an answer that is being written (services/tutor_stream): what the student had is saved as the answer."""
    user_id = get_user_id(authorization)
    require_uuid(body.session_id, "session ID")
    if body.machine and tutor_stream.machine() and body.machine != tutor_stream.machine() and "fly-replay-src" not in request.headers:
        response.headers["fly-replay"] = f"instance={body.machine}"  # Fly's proxy sends this request there instead
    return {"stopped": tutor_stream.stop(user_id, body.session_id, body.length, body.step)}


# ---- Voice mode's cloud voice (services/tutor_speech.py) ----

VOICE_UNAVAILABLE = {"code": "voice_unavailable", "message": "The Tutor's voice isn't available right now."}


class SpeakRequest(BaseModel):
    """One sentence of the Tutor's latest reply to speak, or the fixed sample for Settings › Tutor."""
    session_id: Optional[str] = Field(default=None, max_length=36)
    text: str = Field(default="", max_length=tutor_speech.MAX_CHARS * 2)
    voice: Optional[str] = Field(default=None, max_length=40)
    sample: bool = False


# Per student, beside a per-address ceiling: each call can spend ElevenLabs characters, and a student behind a shared
# address (a campus, a phone network) must not use up everyone else's. A reply is a sentence a call, about one every
# few seconds, so 60 a minute is well above real talking; the ceiling lets a dozen students talk at once from one address.
@router.post("/speak", dependencies=[Depends(ai_rate_limit(60, 60, shared=False))])
@limiter.limit("600/minute")
def tutor_speak(body: SpeakRequest, request: Request, authorization: str = Header(default="")):
    """Speak one sentence in the student's chosen voice (ElevenLabs, streamed as mp3). Only words from the latest
    replies in the student's own Tutor session, or the fixed sample. Charged to the monthly `voice_characters`
    limit (Free 0: the web app uses the browser's voice) and logged to usage_events as `tutor_voice`.
    503 voice_unavailable when ElevenLabs isn't set up or can't speak, or past the month's AI cap; the web app then uses the browser's voice."""
    user_id = get_user_id(authorization)
    if not tutor_speech.api_key():
        raise HTTPException(status_code=503, detail=VOICE_UNAVAILABLE)
    text = tutor_speech.SAMPLE_TEXT if body.sample else tutor_speech.spoken_text(body.text)
    if not text:
        raise HTTPException(status_code=400, detail="Nothing to say.")
    if not body.sample:
        require_uuid(body.session_id or "", "session ID")
        rows = get_supabase().table("tutor_sessions").select("messages").eq("id", body.session_id) \
            .eq("user_id", user_id).limit(1).execute().data
        if not rows:
            raise HTTPException(status_code=404, detail="Tutor session not found")
        if not tutor_speech.spoken_from_replies(text, rows[0].get("messages") or []):
            raise HTTPException(status_code=403, detail="Only the Tutor's own replies can be spoken.")
    crisis = tutor_speech.spoken_from_replies(text, [{"role": "ai", "text": tutor_crisis.CRISIS_TEXT}])
    if crisis:
        ai_budget.exempt()  # the crisis reply read aloud is never capped by the AI budget
    require(user_id, "voice_characters", amount=len(text))
    if ai_budget.current() == ai_budget.SAVER:  # past the month's AI cap: the browser's voice, which costs nothing
        raise HTTPException(status_code=503, detail=VOICE_UNAVAILABLE)
    try:
        audio = tutor_speech.open_stream(text, body.voice)
    except tutor_speech.SpeechUnavailable:
        raise HTTPException(status_code=503, detail=VOICE_UNAVAILABLE) from None
    try:
        record(user_id, "voice_characters", amount=len(text), model=tutor_speech.MODEL,
               usage_feature="tutor_crisis_voice" if crisis else "")
    except Exception:
        audio.close()
        raise
    return StreamingResponse(iter(audio), media_type="audio/mpeg", headers={"Cache-Control": "no-store"})
