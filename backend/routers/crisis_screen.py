"""The Tutor's crisis screen for a message the web app can't send to POST /chat (hotfix C2).

A chat that is full (30 questions) never sends another message to POST /chat, and the server must not save a 31st turn.
So the web app asks this endpoint instead: it runs the same screen POST /chat runs first (services.tutor_crisis, which is
Classroom's is_crisis, unchanged) and nothing else. No chat is read or written, no model is called, no limit is counted.
A crisis gets the supportive reply and the one counts-only event; anything else gets {"crisis": false}, and the web
app then says "This chat is full" as before.
"""
from fastapi import APIRouter, Header, Request
from pydantic import BaseModel, Field

from auth_utils import get_user_id
from rate_limit import limiter, user_allowance
from services import tutor_crisis

router = APIRouter(prefix="/tutor", tags=["tutor"])


class CrisisScreenRequest(BaseModel):
    # Looser than POST /chat's 2,000: a long message that ends in a crisis line is still screened (the screen
    # bounds its input, services.tutor_crisis.SCREEN_WINDOW).
    question: str = Field(..., min_length=1, max_length=50_000)


@router.post("/crisis-screen")
@limiter.limit("30/minute")
def crisis_screen(body: CrisisScreenRequest, request: Request, authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    if not tutor_crisis.screens_typed(body.question):
        return {"crisis": False}
    # The event is counted per student too (as POST /chat's oversized path is), on top of the per-IP limit.
    if user_allowance(user_id, "crisis_screen", 30, 60):
        return {"crisis": True, "reply": tutor_crisis.crisis_response(user_id)["reply"]}
    return {"crisis": True, "reply": tutor_crisis.CRISIS_TEXT}
