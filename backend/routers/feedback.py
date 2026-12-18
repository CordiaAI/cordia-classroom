"""Authenticated beta feedback submission and staff review routes."""

import logging
import os
import re
import threading
import time
from typing import Literal, Optional
from uuid import UUID

import httpx
from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from auth_utils import get_user_id
from database import get_supabase
from ids import require_uuid

router = APIRouter(prefix="/feedback", tags=["feedback"])
log = logging.getLogger(__name__)
ATTACHMENT_BUCKET = "feedback-attachments"
# What /api/feedback-attachment stores: <user id>/<uuid>.<ext>, only the sender's own.
ATTACHMENT_PATH = re.compile(r"^[0-9a-f-]{36}/[0-9a-f-]{36}\.(?:jpg|png|webp|gif)$")
# Feedback from these accounts (the team's own) also gets 3-day screenshot links saved on the row, so
# Claude can read the screenshots through the database without a storage key.
RELAY_LINK_SECONDS = 3 * 24 * 3600
FIELDS = "id,user_id,message,category,status,page_path,app_version,guide_id,question_id,created_at"


FeedbackCategory = Literal[
    "bug",
    "suggestion",
    "incorrect_content",
    "account_payment",
    "other",
]
FeedbackStatus = Literal["new", "reviewing", "planned", "resolved"]


class FeedbackContext(BaseModel):
    guide_id: Optional[str] = Field(default=None, max_length=100)
    question_id: Optional[str] = Field(default=None, max_length=100)

    @field_validator("guide_id", "question_id")
    @classmethod
    def normalize_identifier(cls, value):
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None


class FeedbackRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    category: FeedbackCategory = "other"
    page_path: Optional[str] = Field(default=None, max_length=500)
    app_version: Optional[str] = Field(default=None, max_length=100)
    context: FeedbackContext = Field(default_factory=FeedbackContext)
    client_request_id: UUID
    attachments: list[str] = Field(default_factory=list, max_length=3)

    @field_validator("message")
    @classmethod
    def normalize_message(cls, value):
        normalized = value.strip()
        if not normalized:
            raise ValueError("message cannot be empty")
        return normalized

    @field_validator("page_path")
    @classmethod
    def sanitize_page_path(cls, value):
        if not value:
            return None
        # Context must never persist query parameters, fragments, or absolute URLs.
        path = value.split("?", 1)[0].split("#", 1)[0].strip()
        if not path.startswith("/") or path.startswith("//"):
            return None
        return "".join(character for character in path if character.isprintable())[:500] or None

    @field_validator("app_version")
    @classmethod
    def normalize_version(cls, value):
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None


class FeedbackStatusUpdate(BaseModel):
    status: FeedbackStatus


def _reviewer_user_ids() -> set[str]:
    """Return the explicit server-side reviewer assignment."""
    return {
        value.strip()
        for value in os.getenv("FEEDBACK_REVIEWER_USER_IDS", "").split(",")
        if value.strip()
    }


def _relay_user_ids() -> set[str]:
    """Accounts whose feedback is relayed to Claude: FEEDBACK_RELAY_USER_IDS, else the reviewers."""
    configured = {value.strip().lower() for value in os.getenv("FEEDBACK_RELAY_USER_IDS", "").split(",") if value.strip()}
    return configured or {value.lower() for value in _reviewer_user_ids()}


def _signed_links(paths: list[str], seconds: int) -> list[str]:
    bucket = get_supabase().storage.from_(ATTACHMENT_BUCKET)
    links = []
    for path in paths:
        signed = bucket.create_signed_url(path, seconds) or {}
        url = signed.get("signedURL") or signed.get("signedUrl") or signed.get("signed_url")
        if url:
            links.append(url)
    return links


def _save_relay_links(feedback_id: str, paths: list[str]) -> None:
    """Best effort: the feedback is already saved, so a failure here only costs Claude the pictures."""
    try:
        links = _signed_links(paths, RELAY_LINK_SECONDS)
        if links:
            get_supabase().table("feedback").update({"relay_links": links}).eq("id", feedback_id).execute()
    except Exception as error:
        log.warning("feedback relay links not saved: %s", str(error)[:200])


# A burst of feedback starts at most two runs: one right away, and one when the minute is up for
# anything sent in between (a failed wake is retried once the same way). Each run reads every new
# row; the hourly run is the backstop.
WAKE_GAP_SECONDS = 60
_wake_lock = threading.Lock()
_last_wake = 0.0
_wake_pending = False


def _fire_wake(url: str, token: str, text: str) -> bool:
    try:
        response = httpx.post(
            url,
            headers={
                "Authorization": f"Bearer {token}",
                "anthropic-version": "2023-06-01",
                "anthropic-beta": "experimental-cc-routine-2026-04-01",
            },
            json={"text": text},
            timeout=10,
        )
        if response.status_code < 300:
            return True
        log.warning("feedback relay wake failed: HTTP %s", response.status_code)
    except Exception as error:
        log.warning("feedback relay wake failed: %s", str(error)[:200])
    return False


def _wake_claude(feedback_id: str, category: str) -> None:
    """Best effort: start Claude's feedback check now instead of at its next hourly run.

    FEEDBACK_RELAY_FIRE_URL and FEEDBACK_RELAY_FIRE_TOKEN are the API trigger of the scheduled
    task that reads feedback. Only ids and the category are sent; the task reads the rows itself.
    """
    global _last_wake, _wake_pending
    url = os.getenv("FEEDBACK_RELAY_FIRE_URL", "").strip()
    token = os.getenv("FEEDBACK_RELAY_FIRE_TOKEN", "").strip()
    if not url.startswith("https://api.anthropic.com/") or not token:
        return

    def later():
        global _last_wake, _wake_pending
        with _wake_lock:
            _wake_pending = False
            _last_wake = time.monotonic()
        _fire_wake(url, token, "New in-app feedback arrived in the last minute. Run the feedback check now.")

    with _wake_lock:
        now = time.monotonic()
        wait = WAKE_GAP_SECONDS - (now - _last_wake) if _last_wake else 0
        if _wake_pending:
            return  # a follow-up (or retry) is already coming and will read this item too
        if wait <= 0:
            _last_wake = now
        else:
            _wake_pending = True

    def now_or_retry(text):
        global _wake_pending
        if _fire_wake(url, token, text):
            return
        with _wake_lock:
            if _wake_pending:
                return  # the follow-up already coming is the retry
            _wake_pending = True
        try:
            threading.Timer(WAKE_GAP_SECONDS, later).start()
        except Exception:
            with _wake_lock:
                _wake_pending = False

    try:
        if wait <= 0:
            text = f"New in-app feedback just arrived (id {feedback_id}, {category}). Run the feedback check now."
            threading.Thread(target=now_or_retry, args=(text,)).start()
        else:
            threading.Timer(wait, later).start()
    except Exception as error:
        with _wake_lock:
            _wake_pending = False
        log.warning("feedback relay wake not started: %s", str(error)[:200])


def _require_reviewer(authorization: str) -> str:
    user_id = get_user_id(authorization)
    if user_id not in _reviewer_user_ids():
        raise HTTPException(status_code=403, detail="Feedback reviewer access required")
    return user_id


@router.post("")
def submit_feedback(request: FeedbackRequest, authorization: str = Header(default="")):
    """Create one feedback item for the authenticated user."""
    user_id = get_user_id(authorization)
    payload = {
        "user_id": user_id,
        "message": request.message,
        "category": request.category,
        "status": "new",
        "page_path": request.page_path,
        "app_version": request.app_version,
        "guide_id": request.context.guide_id,
        "question_id": request.context.question_id,
        "client_request_id": str(request.client_request_id),
    }
    attachments = [path for path in request.attachments if ATTACHMENT_PATH.match(path) and path.startswith(f"{user_id.lower()}/")]
    supabase = get_supabase()

    def save(row):
        return supabase.table("feedback").upsert(row, on_conflict="user_id,client_request_id", ignore_duplicates=True).execute()

    if attachments:
        try:
            result = save({**payload, "attachments": attachments})
        except Exception as error:
            # The attachments column isn't there until its migration runs: keep the feedback anyway.
            log.warning("feedback saved without attachments: %s", str(error)[:200])
            result = save(payload)
    else:
        result = save(payload)
    row = result.data[0] if result.data else None
    if not row:
        duplicate = (
            supabase
            .table("feedback")
            .select("id")
            .eq("user_id", user_id)
            .eq("client_request_id", str(request.client_request_id))
            .limit(1)
            .execute()
        )
        row = duplicate.data[0] if duplicate.data else None
    elif user_id.lower() in _relay_user_ids():
        if attachments:
            _save_relay_links(row["id"], attachments)
        _wake_claude(row["id"], request.category)
    return {"submitted": True, "feedback_id": row.get("id") if row else None}


@router.get("/reviewer-status")
def reviewer_status(authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    return {"reviewer": user_id in _reviewer_user_ids()}


@router.get("/review")
def list_feedback(
    category: Optional[FeedbackCategory] = Query(default=None),
    status: Optional[FeedbackStatus] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    authorization: str = Header(default=""),
):
    _require_reviewer(authorization)
    def run(fields):
        query = get_supabase().table("feedback").select(fields)
        if category:
            query = query.eq("category", category)
        if status:
            query = query.eq("status", status)
        return query.order("created_at", desc=True).range(offset, offset + limit - 1).execute()

    try:
        result = run(FIELDS + ",attachments")
    except Exception:
        result = run(FIELDS)  # before the attachments migration
    return {"items": [_with_links(item) for item in result.data or []], "limit": limit, "offset": offset}


def _with_links(item: dict) -> dict:
    """Short-lived links (1 hour) to a feedback item's screenshots, for the review page."""
    paths = [path for path in item.get("attachments") or [] if isinstance(path, str) and ATTACHMENT_PATH.match(path)]
    links = []
    if paths:
        try:
            links = _signed_links(paths, 3600)
        except Exception as error:
            log.warning("feedback attachment links failed: %s", str(error)[:200])
    return {**item, "attachment_urls": links}


@router.get("/review/{feedback_id}")
def get_feedback_item(feedback_id: str, authorization: str = Header(default="")):
    _require_reviewer(authorization)
    require_uuid(feedback_id, "feedback ID")
    def run(fields):
        return get_supabase().table("feedback").select(fields).eq("id", feedback_id).limit(1).execute()

    try:
        result = run(FIELDS + ",attachments")
    except Exception:
        result = run(FIELDS)
    if not result.data:
        raise HTTPException(status_code=404, detail="Feedback item not found")
    return {"item": _with_links(result.data[0])}


@router.patch("/review/{feedback_id}")
def update_feedback_status(
    feedback_id: str,
    request: FeedbackStatusUpdate,
    authorization: str = Header(default=""),
):
    reviewer_id = _require_reviewer(authorization)
    require_uuid(feedback_id, "feedback ID")
    result = (
        get_supabase()
        .table("feedback")
        .update({"status": request.status, "reviewed_by": reviewer_id})
        .eq("id", feedback_id)
        .execute()
    )
    if not result.data:
        raise HTTPException(status_code=404, detail="Feedback item not found")
    return {"item": result.data[0]}
