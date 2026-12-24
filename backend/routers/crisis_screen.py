"""The Tutor's crisis screen for a message the web app can't send to POST /chat (hotfix C2).

A chat that is full (30 questions) never sends another message to POST /chat, and the server must not save a 31st turn.
So the web app asks this endpoint instead: it runs the same screen POST /chat runs first (services.tutor_crisis, which is
Classroom's is_crisis, unchanged) and nothing else. No chat is read or written, no model is called, no limit is counted.
A crisis gets the supportive reply and the one counts-only event; anything else gets {"crisis": false}, and the web
app then says "This chat is full" as before.
"""
from typing import Annotated, List

from fastapi import APIRouter, Header, Request
from pydantic import BaseModel, Field, StringConstraints, field_validator

from services.tutor_limits import MAX_PASTED_CHARS, MAX_PASTED_CHIPS

from auth_utils import get_user_id
from rate_limit import chip_allowance, paid_check, route_limit, user_allowance
from services import tutor_crisis

router = APIRouter(prefix="/tutor", tags=["tutor"])


class CrisisScreenRequest(BaseModel):
    # Twice POST /chat's limit (L1: 20,000, which the web app's composer also enforces), so a message that is refused
    # as too long is still screened WHOLE: the screen reads its first SCREEN_WINDOW and last SCREEN_TAIL characters,
    # which together cover all of it up to this size (services.tutor_crisis).
    question: str = Field(..., min_length=1, max_length=tutor_crisis.SCREEN_WINDOW + tutor_crisis.SCREEN_TAIL)
    # The student's own "Pasted text" chips, as on ChatRequest.pasted_text (L1b), with its limits: each is screened whole
    # by layer 1 alone. Uploaded files and readings are never sent here.
    pasted_text: List[Annotated[str, StringConstraints(max_length=MAX_PASTED_CHARS)]] = Field(
        default_factory=list, max_length=MAX_PASTED_CHIPS)

    # True for the layered screen /chat runs on typed text (the soft list and its one light check), used by the web app's
    # own routes for free text. Default is layer 1 alone, as before.
    light: bool = False

    @field_validator("pasted_text")
    @classmethod
    def validate_pasted_total(cls, chips):
        if sum(len(chip) for chip in chips) > MAX_PASTED_CHARS:
            raise ValueError(f"pasted text may total at most {MAX_PASTED_CHARS:,} characters")
        return chips


@router.post("/crisis-screen")
def crisis_screen(body: CrisisScreenRequest, request: Request, authorization: str = Header(default="")):
    user_id = get_user_id(authorization)  # no per-address count of failed sign-ins: the web server calls from shared addresses
    # The screen first, with no limit in front of it; the paid light check is bounded per student only (paid_check with no
    # address: every student's call comes from the web server's few addresses, so a per-address count would misfire). Only an
    # answer of "not a crisis" is counted, per signed-in student (caller_key: the web app's own server calls this for
    # everyone from a few shared addresses).
    typed = tutor_crisis.screens(body.question, light=paid_check(user_id)) if body.light else tutor_crisis.screens_typed(body.question)
    whole = not body.pasted_text or chip_allowance(user_id)
    if not (typed or tutor_crisis.screens_chips(body.pasted_text, whole=whole)):
        route_limit(request, 30)
        return {"crisis": False}
    # The event is counted per student (as POST /chat's oversized path is): over it, the reply with no event.
    if user_allowance(user_id, "crisis_screen", 30, 60):
        return {"crisis": True, "reply": tutor_crisis.crisis_response(user_id, counted=True)["reply"]}
    return {"crisis": True, "reply": tutor_crisis.CRISIS_TEXT}
