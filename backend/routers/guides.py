"""
Guides router for CordiaClassroom.
Handles CRUD operations for saved study guides.
"""

import logging
import re
from fastapi import APIRouter, Depends, HTTPException, Header
from pydantic import BaseModel, Field, field_validator
from typing import Literal, Optional
from database import get_supabase
from services.llm import guide_title
from services.exam_guard import refuse_exam_url
from services.sharing import on_guide_changed, sync_guide_visibility
from routers.quiz import start_quiz_warmup
from services import guide_sources, guide_versions, ideas, library_index
from auth_utils import get_user_id
from ids import is_uuid, require_uuid
from rate_limit import ai_rate_limit


router = APIRouter(prefix="/guides", tags=["guides"])
logger = logging.getLogger(__name__)


class SaveGuideRequest(BaseModel):
    title: str
    folder_id: Optional[str] = None
    notes: Optional[str] = None
    study_guide: Optional[str] = None
    flashcards: Optional[list] = None
    source_url: Optional[str] = None
    external_source_id: Optional[str] = Field(default=None, max_length=500)
    source_type: Optional[str] = Field(default=None, max_length=50)
    source_title: Optional[str] = Field(default=None, max_length=500)
    source_id: Optional[str] = Field(default=None, max_length=500)
    # The built-in sample's ready-made questions (honoured only for source_type 'sample').
    quiz_questions: Optional[list] = Field(default=None, max_length=60)
    keep_title: bool = False  # The student typed the title: save it as typed.
    client: Optional[Literal["extension"]] = None  # The browser extension says so; older builds are told by their origin.
    # Ignored: new guides always start private and the student shares one with its visibility
    # chip. Still accepted so a page loaded before this change can save.
    share_default: bool = False

    model_config = {"str_max_length": 5_000_000}

    @field_validator("title")
    @classmethod
    def validate_title(cls, v):
        if not v or not v.strip():
            raise ValueError("Title is required")
        if len(v) > 500:
            raise ValueError("Title too long")
        return v.strip()

    @field_validator("folder_id")
    @classmethod
    def validate_folder_id(cls, v):
        if v is not None and not is_uuid(v):
            raise ValueError("Invalid folder ID")
        return v

    @field_validator("source_url")
    @classmethod
    def validate_url(cls, v):
        if v and len(v) > 2048:
            raise ValueError("URL too long")
        if v and not re.match(r"^https?://", v, re.IGNORECASE):
            raise ValueError("Source URL must use HTTP or HTTPS")
        return v


# Columns for list screens: everything except the large text and question sets.
SUMMARY_COLUMNS = "id,folder_id,title,source_url,created_at,is_bookmarked,read_progress,source_type,source_title,flashcards,flashcard_progress"


@router.get("")
def list_guides(folder_id: Optional[str] = None, limit: int = 50, offset: int = 0, fields: str = "", authorization: str = Header(default="")):
    """List guides, optionally filtered by folder. Paginated.
    fields=summary returns list metadata plus flashcard_count and flashcard_progress (for the
    Dashboard's cards-due count), without guide text."""
    user_id = get_user_id(authorization)
    supabase = get_supabase()
    summary = fields == "summary"

    # Enforce pagination bounds (summaries are small, so a whole library fits)
    limit = max(1, min(limit, 500 if summary else 100))
    offset = max(0, offset)

    query = supabase.table("study_guides") \
        .select(SUMMARY_COLUMNS if summary else "*") \
        .eq("user_id", user_id)

    if folder_id:
        require_uuid(folder_id, "folder ID")
        query = query.eq("folder_id", folder_id)

    result = query.order("created_at", desc=True) \
        .range(offset, offset + limit - 1) \
        .execute()

    guides = result.data or []
    if summary:
        for guide in guides:
            cards = guide.pop("flashcards", None)
            guide["flashcard_count"] = len(cards) if isinstance(cards, list) else 0
            progress = guide.get("flashcard_progress")
            schedule = progress.get("schedule") if isinstance(progress, dict) else None
            # Only when an entry carries an idea id: each card's idea id in order ("" for none), so the
            # list counts cards due the way the study queue does (entries follow their card) without
            # sending the cards. With no stamped entry, positions are already right.
            if guide["flashcard_count"] and isinstance(schedule, dict) and any(isinstance(e, dict) and e.get("id") for e in schedule.values()):
                guide["card_ids"] = [c["idea_id"] if isinstance(c, dict) and ideas.valid_id(c.get("idea_id")) else "" for c in cards]
            learned = flashcard_learn_levels(cards, guide.get("flashcard_progress"))
            if learned:
                guide["flashcard_learn"] = learned
    return {"guides": guides}


@router.get("/ids")
def list_guide_ids(authorization: str = Header(default="")):
    """Ids only of the signed-in student's own guides (the user comes from the token). The web
    app's one-time upload of browser-kept Retain misses uses it to skip guides that aren't theirs,
    since the browser can't read study_guides itself (no grants, by design)."""
    user_id = get_user_id(authorization)
    ids, start = [], 0
    while True:
        rows = get_supabase().table("study_guides").select("id").eq("user_id", user_id) \
            .order("id").range(start, start + 999).execute().data or []
        ids.extend(row["id"] for row in rows)
        if len(rows) < 1000:
            return {"ids": ids}
        start += 1000


def _learn_fingerprint(question) -> str:
    """Learn's question fingerprint (fingerprint() in web/lib/learnEngine.mjs)."""
    return re.sub(r"[^a-z0-9]+", " ", str(question or "").lower()).strip()[:48]


def flashcard_learn_levels(cards, progress) -> dict:
    """{card index: Learn level 1-3} for flashcards Learn has a level for. Learn's ideas are the
    guide's quiz questions, made from the same Q&A pairs as the cards, and both carry the idea's id
    (services/ideas.py): a card takes the level saved under its idea_id, so an edited or differently
    worded card still lines up. Levels saved before ids existed, and cards without an id, fall back
    to Learn's 48-character question fingerprint; a level that has an id is never matched by
    fingerprint to a card with another id, so two ideas with the same opening words stay apart.
    Lets the Progress knowledge map show Learn's progress without sending every card."""
    levels = ((progress or {}).get("learn") or {}).get("levels") if isinstance(progress, dict) else None
    if not isinstance(cards, list) or not isinstance(levels, dict):
        return {}
    by_id, by_question = {}, {}
    for entry in levels.values():
        if not isinstance(entry, dict) or not isinstance(entry.get("l"), int):
            continue
        if ideas.valid_id(entry.get("id")):
            by_id[entry["id"]] = max(by_id.get(entry["id"], 0), entry["l"])
        elif entry.get("q"):
            by_question[entry["q"]] = max(by_question.get(entry["q"], 0), entry["l"])
    matched = {}
    for index, card in enumerate(cards):
        card = card if isinstance(card, dict) else {}
        idea_id = card.get("idea_id")
        level = by_id.get(idea_id) if ideas.valid_id(idea_id) else None
        if level is None:
            level = by_question.get(_learn_fingerprint(card.get("front")))
        if level:
            matched[str(index)] = level
    return matched


def require_own_folder(supabase, user_id: str, folder_id: Optional[str]) -> None:
    """A guide can only be filed in one of the student's own classes."""
    if not folder_id:
        return
    require_uuid(folder_id, "folder ID")
    if not supabase.table("folders").select("id").eq("id", folder_id).eq("user_id", user_id).execute().data:
        raise HTTPException(status_code=404, detail="Folder not found")


def sample_quiz(questions) -> list:
    """The built-in sample's ready-made questions, kept only when each one is well formed (a question,
    two to six text choices and a correct_index that points at one), so the sample's quiz opens at once."""
    kept = []
    for item in questions if isinstance(questions, list) else []:
        options = item.get("options") if isinstance(item, dict) else None
        index = item.get("correct_index") if isinstance(item, dict) else None
        if (isinstance(item, dict) and isinstance(item.get("question"), str) and item["question"].strip() and isinstance(options, list)
                and 2 <= len(options) <= 6 and all(isinstance(o, str) and o.strip() for o in options)
                and isinstance(index, int) and not isinstance(index, bool) and 0 <= index < len(options)):
            kept.append({"question": item["question"].strip()[:500], "options": [o.strip()[:500] for o in options],
                         "correct_index": index, "choices_v": 2})
    return kept


def create_guide(user_id: str, request: SaveGuideRequest, extra: Optional[dict] = None) -> dict:
    """Saves a new guide for the student and returns its row: POST /guides and the study-set worker
    (services/generation_jobs.py). `extra` sets server-only columns (origin, origin_client).
    Every new guide starts private (the column's default); sharing is the student's choice."""
    refuse_exam_url(request.source_url)
    supabase = get_supabase()

    data = {
        "user_id": user_id,
        "title": guide_title(request.title, request.notes or request.study_guide or "", keep=request.keep_title),
        "notes": request.notes,
        "study_guide": request.study_guide,
        "source_url": request.source_url,
        **(extra or {}),
    }

    if request.folder_id:
        require_own_folder(supabase, user_id, request.folder_id)
        data["folder_id"] = request.folder_id

    if request.flashcards:
        data["flashcards"] = request.flashcards

    if request.external_source_id:
        data["external_source_id"] = request.external_source_id

    if request.source_type == "sample":
        ready = sample_quiz(request.quiz_questions)
        if ready:
            data["quiz_questions"] = ready

    for field in ("source_type", "source_title", "source_id"):
        value = getattr(request, field)
        if value:
            data[field] = value

    table = supabase.table("study_guides")
    result = (
        table.upsert(data, on_conflict="user_id,external_source_id")
        if request.external_source_id
        else table.insert(data)
    ).execute()

    if result.data:
        row = result.data[0]
        library_index.invalidate(user_id)  # the Tutor's library list has a new guide
        start_quiz_warmup(row, user_id)
        return row
    raise HTTPException(status_code=500, detail="Failed to save guide")


@router.post("")
def save_guide(request: SaveGuideRequest, authorization: str = Header(default="")):
    """Save a new study guide. (routers/guide_save.py answers POST /guides first and adds the class and source naming
    for Canvas links and the browser extension; MCP code reaches this module and must not reach that code.)"""
    return {"guide": create_guide(get_user_id(authorization), request)}

# --- Duplicate sets (services/guide_duplicates.py, services/guide_merge.py) -------------------------

def _merge_error(error):
    raise HTTPException(status_code=error.status, detail=error.detail)


@router.get("/duplicates", dependencies=[Depends(ai_rate_limit(20, 60))])
def duplicate_sets(authorization: str = Header(default="")):
    """Pairs of this student's sets that look like the same material (word overlap, then an AI check)."""
    from services import guide_duplicates
    user_id = get_user_id(authorization)
    try:
        return guide_duplicates.suggestions(get_supabase(), user_id)
    except Exception:
        logger.warning("Duplicate suggestions failed", exc_info=True)
        return {"available": False, "pairs": []}


class DuplicatePair(BaseModel):
    a: str = Field(..., max_length=64)
    b: str = Field(..., max_length=64)


@router.post("/duplicates/dismiss", dependencies=[Depends(ai_rate_limit(30, 60))])
def dismiss_duplicate(body: DuplicatePair, authorization: str = Header(default="")):
    """Not now: this pair is never suggested again."""
    from services import guide_duplicates, guide_merge
    require_uuid(body.a, "guide ID")
    require_uuid(body.b, "guide ID")
    user_id = get_user_id(authorization)
    db = get_supabase()
    if not guide_merge.available(db):
        raise HTTPException(status_code=503, detail="Duplicate suggestions aren't available yet.")
    owned = db.table("study_guides").select("id").eq("user_id", user_id).in_("id", [body.a, body.b]).execute().data or []
    if len(owned) != 2:
        raise HTTPException(status_code=404, detail="Set not found")
    guide_duplicates.dismiss(db, user_id, body.a, body.b)
    return {"dismissed": True}


@router.get("/{guide_id}/merge-preview", dependencies=[Depends(ai_rate_limit(30, 60))])
def merge_preview(guide_id: str, other: str = "", authorization: str = Header(default="")):
    """What merging `other` into this set would add and move."""
    from services import guide_merge
    require_uuid(guide_id, "guide ID")
    require_uuid(other, "guide ID")
    try:
        return guide_merge.preview(get_supabase(), get_user_id(authorization), guide_id, other)
    except guide_merge.MergeError as error:
        _merge_error(error)


class MergeRequest(BaseModel):
    other: str = Field(..., max_length=64)


def _after_merge(db, user_id: str, keep_id: str, before: dict, keep: dict) -> None:
    """The follow-ups of any edit of the cards or Q/A: a shared set keeps the version before the edit
    for students on it, saved copies hear about the update, and the version goes up."""
    if guide_versions.enabled() and (keep.get("visibility") or "private") != "private":
        guide_versions.snapshot(db, keep_id, before)
    on_guide_changed(db, user_id, keep_id)
    _new_version(db, user_id, keep_id)


@router.post("/{guide_id}/merge", dependencies=[Depends(ai_rate_limit(10, 60))])
def merge_into(guide_id: str, body: MergeRequest, authorization: str = Header(default="")):
    """Merge `other` into this set: its new cards, questions and notes are added, its history moves
    here, and it's kept as a backup for 30 days (restore from this set's menu)."""
    from services import guide_merge
    require_uuid(guide_id, "guide ID")
    require_uuid(body.other, "guide ID")
    try:
        return guide_merge.merge(get_supabase(), get_user_id(authorization), guide_id, body.other, after_write=_after_merge)
    except guide_merge.MergeError as error:
        _merge_error(error)


@router.get("/{guide_id}/merged")
def merged_into(guide_id: str, authorization: str = Header(default="")):
    """Sets merged into this one in the last 30 days, which can still be restored."""
    from services import guide_merge
    require_uuid(guide_id, "guide ID")
    try:
        return {"merged": guide_merge.backups_for(get_supabase(), get_user_id(authorization), guide_id)}
    except Exception:
        logger.warning("Listing merged sets failed", exc_info=True)
        return {"merged": []}


@router.post("/merges/{backup_id}/restore", dependencies=[Depends(ai_rate_limit(10, 60))])
def restore_merged(backup_id: str, authorization: str = Header(default="")):
    """Put a merged-away set back as it was, with its history; the kept set keeps what it got."""
    from services import guide_merge
    require_uuid(backup_id, "merge ID")
    try:
        return guide_merge.restore(get_supabase(), get_user_id(authorization), backup_id)
    except guide_merge.MergeError as error:
        _merge_error(error)


@router.patch("/{guide_id}")
def update_guide(guide_id: str, request: SaveGuideRequest, authorization: str = Header(default="")):
    """Update an existing study guide's content (notes, title, flashcards, etc.)."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()

    # 1. Prepare only the fields that were provided in the request
    # This converts the Pydantic model to a dict, excluding unset values
    update_data = request.model_dump(exclude_unset=True)
    update_data.pop("keep_title", None)
    update_data.pop("share_default", None)
    update_data.pop("client", None)
    require_own_folder(supabase, user_id, update_data.get("folder_id"))
    if {"study_guide", "flashcards"} & set(update_data):
        update_data.update(_follow_ideas(supabase, user_id, guide_id, update_data))

    # 2. Perform the update in Supabase
    result = supabase.table("study_guides") \
        .update(update_data) \
        .eq("id", guide_id) \
        .eq("user_id", user_id) \
        .execute()

    if not result.data:
        raise HTTPException(status_code=404, detail="Guide not found or no changes made")

    if {"title", "study_guide", "flashcards"} & set(update_data):
        on_guide_changed(supabase, user_id, guide_id)
    guide = result.data[0]
    if {"title", "notes", "study_guide", "flashcards"} & set(update_data):
        guide = {**guide, **(_new_version(supabase, user_id, guide_id) or {})}
    return {"guide": guide}


def _follow_ideas(db, user_id: str, guide_id: str, update: dict) -> dict:
    """An edit of the cards or Q/A pairs: every item keeps its idea id (services/ideas.py), the saved
    quiz drops questions whose idea changed (services/guide_versions.refresh_quiz), the owner's
    progress follows each idea to its new position (changed ideas step back, removed ones are
    archived), and a shared guide keeps the version before the edit for students on it."""
    try:
        old = (db.table("study_guides").select("id,title,study_guide,flashcards,quiz_questions,flashcard_progress,version,visibility")
               .eq("id", guide_id).eq("user_id", user_id).limit(1).execute().data or [None])[0]
    except Exception:  # before the Stage 3 migration (no version/visibility)
        old = (db.table("study_guides").select("id,title,study_guide,flashcards,quiz_questions,flashcard_progress")
               .eq("id", guide_id).eq("user_id", user_id).limit(1).execute().data or [None])[0]
    if not old:
        return {}
    try:
        before = guide_versions.live_content(old)
        new_guide = {**old, **{k: v for k, v in update.items() if k in ("study_guide", "flashcards")}}
        after = guide_versions.live_content({**new_guide, "quiz_questions": None})
        after["cards"], after["qa"] = ideas.assign_lists([before["cards"], before["quiz"], before["qa"]], [after["cards"], after["qa"]])
        if "study_guide" in update:
            after["quiz"] = guide_versions.refresh_quiz(before["quiz"], after["qa"], guide_id, before["version"] + 1)
        else:
            after["quiz"] = before["quiz"]
        out = {"flashcards": after["cards"]}
        if "study_guide" in update and before["quiz"]:
            out["quiz_questions"] = after["quiz"]
        progress = old.get("flashcard_progress")
        if isinstance(progress, dict) and progress:
            out["flashcard_progress"] = guide_versions.remap_owner(
                progress, before, after,
                guide_versions.owner_questions(before, guide_id), guide_versions.owner_questions(after, guide_id))
        if guide_versions.enabled() and (old.get("visibility") or "private") != "private":
            guide_versions.snapshot(db, guide_id, before)
        return out
    except Exception:
        # The edit itself still saves; progress just stays where it was, as before Stage 4.
        logger.warning("Following ideas through an edit failed for guide %s", guide_id, exc_info=True)
        return {}


def _new_version(db, user_id: str, guide_id: str) -> Optional[dict]:
    """An edit makes a new version (saves pin the one they saw) and re-runs the leak check on a
    shared guide. Returns the columns that changed."""
    try:
        from services.guide_review import rescreen
        guide = (db.table("study_guides").select("id,title,study_guide,flashcards,visibility,version,review_status,hold_reason")
                 .eq("id", guide_id).eq("user_id", user_id).limit(1).execute().data or [None])[0]
        if not guide:
            return None
        version = int(guide.get("version") or 1) + 1
        db.table("study_guides").update({"version": version}).eq("id", guide_id).eq("user_id", user_id).execute()
        checked = rescreen(db, {**guide, "version": version})
        if guide_versions.enabled():
            guide_versions.prune(db, guide_id, version)
        return {key: checked.get(key) for key in ("version", "review_status", "hold_reason")}
    except Exception as exc:  # before the Stage 3 migration
        logger.warning(f"Guide version bump skipped: {type(exc).__name__}")
        return None


# Smaller column sets for screens that don't show the guide text (default: every column).
GUIDE_FIELDS = {
    "meta": "id,title,folder_id,flashcard_progress,source_type,created_at",
    "cards": "id,title,flashcards,flashcard_progress,is_bookmarked",
}


@router.get("/{guide_id}")
def get_guide(guide_id: str, fields: str = "", authorization: str = Header(default="")):
    """Get a single study guide. fields=meta or fields=cards returns only those columns."""
    require_uuid(guide_id, "guide ID")
    if fields and fields not in GUIDE_FIELDS:
        raise HTTPException(status_code=400, detail="fields must be meta or cards")
    user_id = get_user_id(authorization)
    supabase = get_supabase()

    result = supabase.table("study_guides") \
        .select(GUIDE_FIELDS.get(fields, "*")) \
        .eq("id", guide_id) \
        .eq("user_id", user_id) \
        .execute()

    if not result.data:
        raise HTTPException(status_code=404, detail="Guide not found")

    guide = result.data[0]
    # Whether the page offers the Source view; its text is fetched only when the student opens it.
    return {"guide": guide if fields else {**guide, "has_source": guide_sources.exists(supabase, user_id, guide_id)}}


@router.get("/{guide_id}/source")
def get_guide_source(guide_id: str, authorization: str = Header(default="")):
    """The text of each page or slide the guide was made from, for its owner only: {"source": null} when there is none."""
    require_uuid(guide_id, "guide ID")
    return {"source": guide_sources.load(get_supabase(), get_user_id(authorization), guide_id)}


@router.delete("/{guide_id}")
def delete_guide(guide_id: str, authorization: str = Header(default="")):
    """Delete a study guide."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()

    result = supabase.table("study_guides") \
        .delete() \
        .eq("id", guide_id) \
        .eq("user_id", user_id) \
        .execute()

    # A guide that is not the student's, or is already gone, deleted nothing: say so, never "deleted".
    if not result.data:
        raise HTTPException(status_code=404, detail="Guide not found")

    from services import guide_merge
    guide_merge.forget_pages(supabase, user_id, guide_id)
    library_index.invalidate(user_id)
    return {"deleted": True}


class RenameGuideRequest(BaseModel):
    title: str

    @field_validator("title")
    @classmethod
    def validate_title(cls, v):
        if not v or not v.strip():
            raise ValueError("Title is required")
        if len(v) > 500:
            raise ValueError("Title too long")
        return v.strip()


@router.patch("/{guide_id}/rename")
def rename_guide(guide_id: str, request: RenameGuideRequest, authorization: str = Header(default="")):
    """Rename a study guide."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()

    current = supabase.table("study_guides") \
        .select("id") \
        .eq("id", guide_id) \
        .eq("user_id", user_id) \
        .execute()

    if not current.data:
        raise HTTPException(status_code=404, detail="Guide not found")

    supabase.table("study_guides") \
        .update({"title": request.title}) \
        .eq("id", guide_id) \
        .eq("user_id", user_id) \
        .execute()

    library_index.invalidate(user_id)
    on_guide_changed(supabase, user_id, guide_id)
    _new_version(supabase, user_id, guide_id)
    return {"title": request.title}


@router.patch("/{guide_id}/bookmark")
def toggle_bookmark(guide_id: str, authorization: str = Header(default="")):
    """Toggle bookmark status on a guide."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()

    current = supabase.table("study_guides") \
        .select("is_bookmarked") \
        .eq("id", guide_id) \
        .eq("user_id", user_id) \
        .execute()

    if not current.data:
        raise HTTPException(status_code=404, detail="Guide not found")

    new_val = not current.data[0].get("is_bookmarked", False)
    supabase.table("study_guides") \
        .update({"is_bookmarked": new_val}) \
        .eq("id", guide_id) \
        .eq("user_id", user_id) \
        .execute()

    return {"is_bookmarked": new_val}


_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MAX_SCHEDULED_CARDS = 2000


class FlashcardProgressRequest(BaseModel):
    known: list = []
    unknown: list = []
    last_studied: Optional[str] = None
    # Spaced review (web/lib/spacedReview.mjs): {card index: {"box": 0-5, "due": "YYYY-MM-DD", "id"?: the card's idea id}}.
    schedule: Optional[dict] = None

    @field_validator("schedule")
    @classmethod
    def valid_schedule(cls, value):
        if value is None:
            return None
        if len(value) > MAX_SCHEDULED_CARDS:
            raise ValueError("Too many cards")
        clean = {}
        for index, entry in value.items():
            box = entry.get("box") if isinstance(entry, dict) else None
            due = entry.get("due") if isinstance(entry, dict) else None
            if not str(index).isdigit() or not isinstance(box, int) or not 0 <= box <= 5 or not isinstance(due, str) or not _DAY.match(due):
                raise ValueError("Invalid schedule entry")
            clean[str(index)] = {"box": box, "due": due, **({"id": entry["id"]} if ideas.valid_id(entry.get("id")) else {})}
        return clean


@router.patch("/{guide_id}/flashcard-progress")
def update_flashcard_progress(guide_id: str, request: FlashcardProgressRequest, authorization: str = Header(default="")):
    """Update flashcard study progress."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()

    current = supabase.table("study_guides").select("flashcard_progress").eq("id", guide_id).eq("user_id", user_id).execute()
    saved = (current.data or [{}])[0].get("flashcard_progress") or {}
    # A client that doesn't schedule cards keeps the schedule already saved; Learn's progress is kept too.
    schedule = request.schedule if request.schedule is not None else saved.get("schedule") or {}

    supabase.table("study_guides") \
        .update({"flashcard_progress": {
            "known": request.known,
            "unknown": request.unknown,
            "last_studied": request.last_studied,
            "schedule": schedule,
            **({"learn": saved["learn"]} if saved.get("learn") else {}),
        }}) \
        .eq("id", guide_id) \
        .eq("user_id", user_id) \
        .execute()

    return {"updated": True}


MAX_LEARN_LEVEL = 3


class LearnProgressRequest(BaseModel):
    # Learn (web/lib/learnEngine.mjs): {question index: {"l": 0-3, "at": "YYYY-MM-DD", "q": fingerprint, "id"?: idea id, "sure"?: true}}.
    levels: dict = {}
    test_date: Optional[str] = None
    # LEARN_LADDER_V2: what the test is like, saved next to the date. None keeps the saved one.
    test_format: Optional[Literal["mc", "short", "essay", "mix", "unsure"]] = None

    @field_validator("levels")
    @classmethod
    def valid_levels(cls, value):
        if len(value) > MAX_SCHEDULED_CARDS:
            raise ValueError("Too many questions")
        clean = {}
        for index, entry in value.items():
            if not str(index).isdigit() or not isinstance(entry, dict):
                raise ValueError("Invalid level entry")
            level, day, mark = entry.get("l"), entry.get("at"), entry.get("q")
            if not isinstance(level, int) or not 0 <= level <= MAX_LEARN_LEVEL or not isinstance(mark, str) or len(mark) > 64:
                raise ValueError("Invalid level entry")
            if day is not None and not (isinstance(day, str) and _DAY.match(day)):
                raise ValueError("Invalid level entry")
            clean[str(index)] = {"l": level, "at": day, "q": mark, **({"id": entry["id"]} if ideas.valid_id(entry.get("id")) else {}),
                                 **({"sure": True} if entry.get("sure") is True else {})}
        return clean

    @field_validator("test_date")
    @classmethod
    def valid_test_date(cls, value):
        if value in (None, ""):
            return None
        if not _DAY.match(value):
            raise ValueError("Invalid test date")
        return value


@router.patch("/{guide_id}/learn-progress")
def update_learn_progress(guide_id: str, request: LearnProgressRequest, authorization: str = Header(default="")):
    """Save Learn's mastery levels and test date beside the flashcard progress."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()
    current = supabase.table("study_guides").select("flashcard_progress").eq("id", guide_id).eq("user_id", user_id).execute()
    if not current.data:
        raise HTTPException(status_code=404, detail="Study guide not found")
    progress = current.data[0].get("flashcard_progress") or {}
    test_format = request.test_format or (progress.get("learn") or {}).get("test_format")
    progress["learn"] = {"levels": request.levels, "test_date": request.test_date, **({"test_format": test_format} if test_format else {})}
    supabase.table("study_guides").update({"flashcard_progress": progress}).eq("id", guide_id).eq("user_id", user_id).execute()
    return {"updated": True}


class TestFormatRequest(BaseModel):
    test_format: Literal["mc", "short", "essay", "mix", "unsure"]


@router.patch("/{guide_id}/test-format")
def update_test_format(guide_id: str, request: TestFormatRequest, authorization: str = Header(default="")):
    """LEARN_LADDER_V2: what the test is like (flashcard_progress.learn.test_format), changed on its own
    so no level is touched. Learn also re-saves it if a progress merge dropped it (the database merge
    keeps it once migration 20261111130000 runs)."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()
    current = supabase.table("study_guides").select("flashcard_progress").eq("id", guide_id).eq("user_id", user_id).execute()
    if not current.data:
        raise HTTPException(status_code=404, detail="Study guide not found")
    progress = current.data[0].get("flashcard_progress") or {}
    learn = progress.get("learn") if isinstance(progress.get("learn"), dict) else {}
    progress["learn"] = {**learn, "test_format": request.test_format}
    supabase.table("study_guides").update({"flashcard_progress": progress}).eq("id", guide_id).eq("user_id", user_id).execute()
    return {"test_format": request.test_format}


class MoveGuideRequest(BaseModel):
    folder_id: Optional[str] = None
    # Undo of a move that made a shared guide private: folder_id is the class it came from, and its sharing
    # with that class comes back too (only if the student is still in the class). Handled by
    # routers/guide_moves.py, which owns the route; the Tutor's move never sets it.
    restore_share: bool = False

    @field_validator("folder_id")
    @classmethod
    def validate_folder_id(cls, v):
        if v is not None and not is_uuid(v):
            raise ValueError("Invalid folder ID")
        return v


def _stop_sharing_with_old_class(supabase, user_id: str, guide_id: str, folder_id: Optional[str]) -> Optional[str]:
    """A guide shared with one class must not stay in that class once it is filed in another (or in none):
    its share goes private, the same as taking it out of the class does (POST /classes/unfile).
    Returns the label of the class it stopped being shared with (so the student is told), or None when
    nothing changed. Policy to confirm with the owner: the new class's share default is NOT applied."""
    shared = (supabase.table("shared_sets").select("id,class_id,visibility").eq("guide_id", guide_id).eq("owner_id", user_id).limit(1).execute().data or [None])[0]
    if not shared or shared.get("visibility") != "class":
        return None
    new_class = None
    if folder_id:
        folder = (supabase.table("folders").select("class_id").eq("id", folder_id).eq("user_id", user_id).limit(1).execute().data or [None])[0]
        new_class = folder.get("class_id") if folder else None
    if new_class == shared.get("class_id"):
        return None
    supabase.table("shared_sets").update({"visibility": "private"}).eq("id", shared["id"]).execute()
    sync_guide_visibility(supabase, user_id, guide_id, "private")
    return _old_class_label(supabase, user_id, shared.get("class_id"))


def _old_class_label(supabase, user_id: str, class_id: Optional[str]) -> str:
    """What the student calls the class a guide stopped being shared with: its course code, else their own
    class name for it. Never raises: the share is already private, a missing name only shortens the toast."""
    try:
        row = (supabase.table("classes").select("course_code_normalized").eq("id", class_id).limit(1).execute().data or [None])[0]
        if row and row.get("course_code_normalized"):
            return row["course_code_normalized"]
        folder = (supabase.table("folders").select("name").eq("user_id", user_id).eq("class_id", class_id).limit(1).execute().data or [None])[0]
        return (folder or {}).get("name") or "its old class"
    except Exception:
        logger.warning("Naming the class a guide stopped being shared with failed", exc_info=True)
        return "its old class"


def start_move(guide_id: str, folder_id: Optional[str], authorization: str):
    """The checks before any move: the guide is the caller's (404 otherwise, also for one that is gone) and so
    is the folder it goes to. Returns (user_id, supabase)."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()
    current = supabase.table("study_guides").select("id").eq("id", guide_id).eq("user_id", user_id).execute()
    if not current.data:
        raise HTTPException(status_code=404, detail="Guide not found")
    require_own_folder(supabase, user_id, folder_id)
    return user_id, supabase


def set_folder(supabase, user_id: str, guide_id: str, folder_id: Optional[str]) -> dict:
    """File the caller's guide in folder_id (None: no class). 404 when no row changed (deleted in another tab
    between the check and the update): nothing moved."""
    result = supabase.table("study_guides").update({"folder_id": folder_id}).eq("id", guide_id).eq("user_id", user_id).execute()
    if not result.data:
        raise HTTPException(status_code=404, detail="Guide not found")
    library_index.invalidate(user_id)
    return {"updated": True, "folder_id": folder_id}


# The route is PATCH /guides/{guide_id}/move in routers/guide_moves.py (it also takes the Undo, restore_share);
# this is the move itself, which the Tutor calls too.
def move_guide(guide_id: str, request: MoveGuideRequest, authorization: str):
    """Move a guide to a different folder (or remove from folder if folder_id is None)."""
    user_id, supabase = start_move(guide_id, request.folder_id, authorization)
    answer = set_folder(supabase, user_id, guide_id, request.folder_id)
    # The move is done; a sharing hiccup must not turn it into an error (the guide stays shared, as before).
    unshared_from = None
    try:
        unshared_from = _stop_sharing_with_old_class(supabase, user_id, guide_id, request.folder_id)
    except Exception:
        logger.warning("Stopping a share after a move failed for guide %s", guide_id, exc_info=True)
    if unshared_from:
        answer["unshared_from"] = unshared_from
    return answer


class ReadProgressRequest(BaseModel):
    read_progress: float

    @field_validator("read_progress")
    @classmethod
    def validate_progress(cls, v):
        if not isinstance(v, (int, float)) or v < 0.0 or v > 1.0:
            raise ValueError("Progress must be between 0.0 and 1.0")
        return float(v)


@router.patch("/{guide_id}/read-progress")
def update_read_progress(guide_id: str, request: ReadProgressRequest, authorization: str = Header(default="")):
    """Update read progress (0.0 to 1.0)."""
    require_uuid(guide_id, "guide ID")
    user_id = get_user_id(authorization)
    supabase = get_supabase()

    supabase.table("study_guides") \
        .update({"read_progress": min(1.0, max(0.0, request.read_progress))}) \
        .eq("id", guide_id) \
        .eq("user_id", user_id) \
        .execute()

    return {"updated": True}
