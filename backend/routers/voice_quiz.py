"""Voice mode's spoken quiz (web/lib/voiceQuiz.mjs): "quiz me on X" said in voice mode is asked out loud from the student's
own guide, never opened as a page. Three routes, all the student's own guide and own Tutor conversation:

  POST /tutor/voice-quiz/start  picks the questions (the guide's saved Quiz questions, the same source as Quiz and Learn),
                                saves and returns the first question as the Tutor's reply;
  POST /tutor/voice-quiz/turn   one spoken turn: an answer (marked by meaning with the Quiz's own grader), a skip, a
                                repeat, a stop, or the answer to "want a summary?". What the student said and the Tutor's
                                reply are saved together as two messages, so a voice chat keeps both sides.

Every spoken turn is crisis-screened FIRST, with the same screen as POST /chat (services.tutor_crisis.screens: layer 1 and
the soft-phrase layer): a crisis grades nothing, calls no model, and is answered with the supportive reply (988) saved as
a normal Tutor reply. The reply text is saved before it is spoken because POST /tutor/speak only speaks a recent reply's
own words.
"""

import random
import re
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

from auth_utils import get_user_id
from database import get_supabase
from ids import require_uuid
from rate_limit import ai_rate_limit
from routers import quiz
from services import retain, tutor_crisis
from services.entitlements import record, require
from services.llm import grade_written_answer
from services.tutor_sessions import append_tutor_exchange

router = APIRouter(prefix="/tutor/voice-quiz", tags=["tutor"])

DEFAULT_COUNT = 8
SUMMARY_ITEMS = 5
# Questions that only make sense with the choices on screen can't be asked out loud.
NEEDS_CHOICES = re.compile(r"\b(?:which of the following|of the following|all of the above|none of the above|choose|select (?:the|all)|match)\b", re.I)
VERDICT = {1.0: "Right.", 0.5: "Partly right.", 0.0: "Not quite."}


class Result(BaseModel):
    concept: int = Field(..., ge=0, le=100)
    credit: float = Field(..., ge=0, le=1)


class StartRequest(BaseModel):
    guide_id: str = Field(..., max_length=36)
    count: Optional[int] = Field(default=DEFAULT_COUNT, ge=1, le=20)
    heard: str = Field(default="", max_length=500)


class TurnRequest(BaseModel):
    guide_id: str = Field(..., max_length=36)
    kind: Literal["answer", "skip", "repeat", "stop", "summary", "decline"]
    heard: str = Field(..., min_length=1, max_length=4000)
    concept: Optional[int] = Field(default=None, ge=0, le=100)
    next_concept: Optional[int] = Field(default=None, ge=0, le=100)
    number: int = Field(default=1, ge=1, le=100)
    total: int = Field(default=1, ge=1, le=100)
    results: List[Result] = Field(default_factory=list, max_length=100)


def _questions(user_id: str, guide_id: str) -> list:
    """The guide's saved Quiz questions (built on first use, as Quiz does), or the studier's version of a shared guide."""
    supabase = get_supabase()
    try:
        questions, saved = quiz._load_quiz(supabase, guide_id, user_id)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        questions, _ = quiz._viewer_questions(supabase, guide_id, user_id)
        return questions
    if not saved:
        quiz._save_quiz(supabase, guide_id, user_id, questions)
    return questions


def _title(user_id: str, guide_id: str) -> str:
    rows = get_supabase().table("study_guides").select("title").eq("id", guide_id).eq("user_id", user_id).limit(1).execute().data
    return (rows[0].get("title") if rows else "") or "your guide"


def _ask(questions: list, concept: int) -> str:
    if concept >= len(questions):
        raise HTTPException(status_code=400, detail="Unknown question")
    return str(questions[concept].get("question") or "").strip()


def order_for(questions: list, count: Optional[int], rng=random) -> list:
    """The concepts to ask, in random order: questions with an answer that can be asked without the choices in view."""
    pool = retain.askable(questions)
    spoken = [index for index in pool if not NEEDS_CHOICES.search(str(questions[index].get("question") or ""))]
    pool = spoken or pool
    if count and count < len(pool):
        pool = rng.sample(pool, count)
    else:
        pool = list(pool)
    rng.shuffle(pool)
    return pool


def _saved(user_id: str, heard: str, reply: str, extra: Optional[dict] = None, crisis: bool = False) -> bool:
    return append_tutor_exchange(user_id, heard, reply, extra, crisis) is not None


def _crisis(user_id: str) -> str:
    reply = tutor_crisis.crisis_response(user_id)["reply"]
    return reply


def score_line(results: list, total: int) -> str:
    right = sum(1 for item in results if item["credit"] >= 1)
    partial = sum(1 for item in results if 0 < item["credit"] < 1)
    line = f"You got {right} of {total} right"
    return f"{line}, and {partial} partly right." if partial else f"{line}."


def summary_text(questions: list, results: list) -> str:
    missed = [item for item in results if item["credit"] < 1][:SUMMARY_ITEMS]
    if not missed:
        return "You got everything you were asked right. Nice work."
    parts = ["Here is what to review."]
    for item in missed:
        question = questions[item["concept"]] if item["concept"] < len(questions) else {}
        parts.append(f"{str(question.get('question') or '').strip()} The answer: {retain.concept_answer(question)}.")
    return " ".join(parts)


@router.post("/start", dependencies=[Depends(ai_rate_limit(20, 60))])
def voice_quiz_start(body: StartRequest, authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    require_uuid(body.guide_id, "guide ID")
    questions = _questions(user_id, body.guide_id)
    order = order_for(questions, body.count)
    if not order:
        raise HTTPException(status_code=400, detail="This guide has no questions to quiz yet")
    title = _title(user_id, body.guide_id)
    say = f"Quiz out loud on {title}, {len(order)} questions. Say stop any time. Question 1. {_ask(questions, order[0])}"
    saved = _saved(user_id, body.heard.strip() or f"Quiz me on {title}", say)
    return {"title": title, "order": order, "total": len(order), "say": say, "saved": saved}


@router.post("/turn", dependencies=[Depends(ai_rate_limit(60, 60))])
def voice_quiz_turn(body: TurnRequest, authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    require_uuid(body.guide_id, "guide ID")
    heard = body.heard.strip()
    # The first thing every spoken turn does, before any lookup, grade or model call: the same screen as POST /chat.
    if tutor_crisis.screens(heard):
        reply = _crisis(user_id)
        return {"crisis": True, "say": reply, "saved": _saved(user_id, heard, reply, crisis=True), "credit": None}
    questions = _questions(user_id, body.guide_id)
    results = [{"concept": item.concept, "credit": item.credit} for item in body.results]
    credit = None
    needs_concept = body.kind in {"answer", "skip", "repeat"}
    if needs_concept and body.concept is None:
        raise HTTPException(status_code=400, detail="Which question?")
    if body.kind == "repeat":
        say = f"Again. {_ask(questions, body.concept)}"
    elif body.kind in {"answer", "skip"}:
        question = questions[body.concept] if body.concept < len(questions) else None
        if question is None or not retain.concept_answer(question):
            raise HTTPException(status_code=400, detail="Unknown question")
        correct = retain.concept_answer(question)
        if body.kind == "skip":
            credit, feedback = 0.0, f"Skipped. The answer: {correct}."
        else:
            require(user_id, "light")
            graded = grade_written_answer(str(question.get("question") or ""), correct, heard)
            if not graded:
                raise HTTPException(status_code=502, detail="Cordia could not check this answer right now. Please try again.")
            record(user_id, "light")
            credit = graded["credit"]
            why = graded.get("explanation") or ""
            feedback = " ".join(filter(None, [VERDICT[credit], why, "" if credit >= 1 else f"The answer: {correct}."]))
        results.append({"concept": body.concept, "credit": credit})
        if body.next_concept is not None:
            say = f"{feedback} Question {body.number + 1}. {_ask(questions, body.next_concept)}"
        else:
            say = f"{feedback} That was the last question. {score_line(results, body.total)} Want a quick summary of what to review?"
    elif body.kind == "stop":
        say = (f"Okay, stopping the quiz. {score_line(results, len(results))} Want a quick summary of what to review?"
               if results else "Okay, stopping the quiz. We hadn't started on the questions yet.")
    elif body.kind == "summary":
        say = summary_text(questions, results)
    else:
        say = "Okay. Ask me anything, or say quiz me when you want another round."
    return {"crisis": False, "say": say, "credit": credit, "saved": _saved(user_id, heard, say)}
